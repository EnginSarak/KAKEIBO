import { requireOwner } from './_lib/auth.mjs';
import {
  ACCESS_TTL_SECONDS,
  CODE_TTL_SECONDS,
  GRANT_ID_PATTERN,
  REFRESH_TTL_SECONDS,
  SCOPE,
  clientRef,
  clientSecretFor,
  isAllowedRedirect,
  loadGrants,
  ownerUid,
  pkceMatches,
  publicOrigin,
  readClient,
  redirectMatches,
  registerClient,
  safeEqual,
  seal,
  unseal,
} from './_lib/ai-access.mjs';

// One function for every OAuth step, so the deployment stays inside the plan's function limit.
// Called as /api/oauth?action=<step>; /.well-known/oauth-* and /api/oauth/<step> are rewritten here in vercel.json.

const AUTH_METHODS = ['none', 'client_secret_post', 'client_secret_basic'];

const actionOf = (req) => {
  const fromQuery = req.query?.action;
  if (typeof fromQuery === 'string' && fromQuery) return fromQuery;
  const url = new URL(req.url || '/', 'https://example.invalid');
  if (url.searchParams.get('action')) return url.searchParams.get('action');
  const path = url.pathname;
  if (path.includes('oauth-protected-resource')) return 'protected-resource';
  if (path.includes('oauth-authorization-server')) return 'authorization-server';
  return path.split('/').filter(Boolean).pop() || '';
};

const parseBody = (body) => {
  if (!body) return {};
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') {
    try {
      return JSON.parse(body);
    } catch {
      return Object.fromEntries(new URLSearchParams(body));
    }
  }
  return typeof body === 'object' ? body : {};
};

const oauthError = (res, status, error, description) =>
  res.status(status).json({ error, ...(description ? { error_description: description } : {}) });

const allowMethods = (req, res, methods) => {
  if (methods.includes(req.method)) return true;
  res.setHeader('Allow', [...methods, 'OPTIONS'].join(', '));
  res.status(405).json({ error: 'Method not allowed' });
  return false;
};

const protectedResource = (origin) => ({
  resource: `${origin}/api/mcp`,
  authorization_servers: [origin],
  scopes_supported: [SCOPE],
  bearer_methods_supported: ['header'],
  resource_name: 'Kakeibo',
});

const authorizationServer = (origin) => ({
  issuer: origin,
  authorization_endpoint: `${origin}/oauth/authorize`,
  token_endpoint: `${origin}/api/oauth/token`,
  registration_endpoint: `${origin}/api/oauth/register`,
  scopes_supported: [SCOPE],
  response_types_supported: ['code'],
  response_modes_supported: ['query'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  token_endpoint_auth_methods_supported: AUTH_METHODS,
  code_challenge_methods_supported: ['S256'],
});

const register = (req, res) => {
  const body = parseBody(req.body);
  const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
  if (!redirectUris.length || redirectUris.length > 10 || !redirectUris.every(isAllowedRedirect)) {
    return oauthError(res, 400, 'invalid_redirect_uri', 'redirect_uris must be https URLs or loopback addresses');
  }
  const authMethod = body.token_endpoint_auth_method || 'client_secret_basic';
  if (!AUTH_METHODS.includes(authMethod)) {
    return oauthError(res, 400, 'invalid_client_metadata', 'Unsupported token_endpoint_auth_method');
  }
  if (Array.isArray(body.grant_types) && !body.grant_types.includes('authorization_code')) {
    return oauthError(res, 400, 'invalid_client_metadata', 'authorization_code is required');
  }
  const name = String(body.client_name || 'MCP client').replace(/\s+/g, ' ').trim().slice(0, 80) || 'MCP client';
  const clientId = registerClient({ name, redirectUris, authMethod });

  return res.status(201).json({
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    ...(authMethod === 'none' ? {} : { client_secret: clientSecretFor(clientId), client_secret_expires_at: 0 }),
    client_name: name,
    redirect_uris: redirectUris,
    token_endpoint_auth_method: authMethod,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    scope: SCOPE,
  });
};

// Checked by the consent page before it shows anything, so it never sends the owner to an unknown address.
const describe = (req, res) => {
  const url = new URL(req.url || '/', 'https://example.invalid');
  const clientId = req.query?.client_id || url.searchParams.get('client_id');
  const redirectUri = req.query?.redirect_uri || url.searchParams.get('redirect_uri');
  let client;
  try {
    client = readClient(clientId);
  } catch {
    return oauthError(res, 400, 'invalid_client');
  }
  if (!redirectMatches(client, redirectUri)) return oauthError(res, 400, 'invalid_redirect_uri');
  return res.status(200).json({ client_name: client.name, redirect_host: new URL(redirectUri).host });
};

const approve = async (req, res) => {
  let owner;
  try {
    owner = await requireOwner(req);
  } catch (error) {
    return res.status(error.status || 401).json({ error: error.message });
  }

  const body = parseBody(req.body);
  let client;
  try {
    client = readClient(body.client_id);
  } catch {
    return oauthError(res, 400, 'invalid_client');
  }
  if (!redirectMatches(client, body.redirect_uri)) return oauthError(res, 400, 'invalid_redirect_uri');
  if (body.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(String(body.code_challenge || ''))) {
    return oauthError(res, 400, 'invalid_request', 'PKCE with S256 is required');
  }
  const grantId = String(body.grant_id || '');
  if (!GRANT_ID_PATTERN.test(grantId)) return oauthError(res, 400, 'invalid_request', 'grant_id is missing');

  const grants = await loadGrants(owner.sub);
  if (!grants[grantId] || grants[grantId].kind !== 'oauth') {
    return oauthError(res, 400, 'invalid_request', 'The approval was not saved');
  }

  const code = seal({
    sub: owner.sub,
    c: clientRef(body.client_id),
    r: body.redirect_uri,
    ch: body.code_challenge,
    g: grantId,
    aud: typeof body.resource === 'string' ? body.resource.slice(0, 500) : null,
  }, 'code', CODE_TTL_SECONDS);

  const target = new URL(body.redirect_uri);
  target.searchParams.set('code', code);
  if (typeof body.state === 'string' && body.state) target.searchParams.set('state', body.state);
  return res.status(200).json({ redirect_to: target.toString() });
};

const clientCredentials = (req, body) => {
  let clientId = body.client_id;
  let clientSecret = body.client_secret;
  const basic = /^Basic\s+(\S+)$/i.exec(String(req.headers?.authorization || ''));
  if (basic) {
    const decoded = Buffer.from(basic[1], 'base64').toString('utf8');
    const split = decoded.indexOf(':');
    if (split > 0) {
      clientId = clientId || decodeURIComponent(decoded.slice(0, split));
      clientSecret = decodeURIComponent(decoded.slice(split + 1));
    }
  }
  return { clientId, clientSecret };
};

const issueTokens = (res, claims) => {
  res.setHeader('Pragma', 'no-cache');
  const data = { sub: claims.sub, g: claims.g, c: claims.c, aud: claims.aud || null };
  return res.status(200).json({
    access_token: seal(data, 'access', ACCESS_TTL_SECONDS),
    token_type: 'Bearer',
    expires_in: ACCESS_TTL_SECONDS,
    refresh_token: seal(data, 'refresh', REFRESH_TTL_SECONDS),
    scope: SCOPE,
  });
};

const token = async (req, res) => {
  const body = parseBody(req.body);
  const { clientId, clientSecret } = clientCredentials(req, body);
  let client;
  try {
    client = readClient(clientId);
  } catch {
    return oauthError(res, 401, 'invalid_client');
  }
  if (client.authMethod !== 'none' && !(clientSecret && safeEqual(clientSecret, clientSecretFor(clientId)))) {
    return oauthError(res, 401, 'invalid_client');
  }

  const uid = ownerUid();
  let claims;
  if (body.grant_type === 'authorization_code') {
    try {
      claims = unseal(body.code, 'code');
    } catch {
      return oauthError(res, 400, 'invalid_grant', 'The code is invalid or expired');
    }
    if (claims.c !== clientRef(clientId)) return oauthError(res, 400, 'invalid_grant', 'The code belongs to another client');
    if (body.redirect_uri && body.redirect_uri !== claims.r) return oauthError(res, 400, 'invalid_grant', 'redirect_uri does not match');
    if (!pkceMatches(body.code_verifier, claims.ch)) return oauthError(res, 400, 'invalid_grant', 'code_verifier does not match');
  } else if (body.grant_type === 'refresh_token') {
    try {
      claims = unseal(body.refresh_token, 'refresh');
    } catch {
      return oauthError(res, 400, 'invalid_grant', 'The refresh token is invalid or expired');
    }
    if (claims.c !== clientRef(clientId)) return oauthError(res, 400, 'invalid_grant', 'The token belongs to another client');
  } else {
    return oauthError(res, 400, 'unsupported_grant_type');
  }

  if (claims.sub !== uid) return oauthError(res, 400, 'invalid_grant');
  const grants = await loadGrants(uid);
  if (!grants[claims.g] || grants[claims.g].kind !== 'oauth') {
    return oauthError(res, 400, 'invalid_grant', 'Access was revoked');
  }
  return issueTokens(res, claims);
};

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, MCP-Protocol-Version');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const origin = publicOrigin(req);
  try {
    switch (actionOf(req)) {
      case 'protected-resource':
        return allowMethods(req, res, ['GET']) && res.status(200).json(protectedResource(origin));
      case 'authorization-server':
        return allowMethods(req, res, ['GET']) && res.status(200).json(authorizationServer(origin));
      case 'register':
        return allowMethods(req, res, ['POST']) && register(req, res);
      case 'describe':
        return allowMethods(req, res, ['GET']) && describe(req, res);
      case 'approve':
        return allowMethods(req, res, ['POST']) && (await approve(req, res));
      case 'token':
        return allowMethods(req, res, ['POST']) && (await token(req, res));
      default:
        return res.status(404).json({ error: 'Not found' });
    }
  } catch (error) {
    console.error('oauth failed', actionOf(req), error.status, error.message, JSON.stringify(error.details || ''));
    return res.status(error.status === 503 ? 503 : 500).json({ error: 'server_error' });
  }
}
