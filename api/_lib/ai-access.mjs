import crypto from 'node:crypto';
import { projectId } from './auth.mjs';

// Read-only access to the owner's data for AI assistants and agents (MCP clients).
// Two ways in, both checked against the grants the owner keeps in users/{uid}/settings/aiAccess:
//  - OAuth with dynamic client registration, approved by the owner on /oauth/authorize
//  - personal access keys created in the settings (kkb_<id>_<secret>, only their SHA-256 is stored)

export const SCOPE = 'kakeibo:read';
export const ACCESS_TTL_SECONDS = 3600;
export const REFRESH_TTL_SECONDS = 180 * 86400;
export const CODE_TTL_SECONDS = 300;
const CLIENT_TTL_SECONDS = 10 * 365 * 86400;

const KEY_PATTERN = /^kkb_([a-f0-9]{16})_([A-Za-z0-9_-]{32,})$/;
export const GRANT_ID_PATTERN = /^[a-f0-9]{16}$/;
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

export const ownerUid = () => {
  const uid = (process.env.ALLOWED_FIREBASE_UID || '').trim();
  if (!uid) {
    const error = new Error('AI access is not configured');
    error.status = 503;
    throw error;
  }
  return uid;
};

const firstHeader = (value) => String(Array.isArray(value) ? value[0] : value || '').split(',')[0].trim();

export const publicOrigin = (req) => {
  const host = firstHeader(req.headers?.['x-forwarded-host']) || firstHeader(req.headers?.host);
  if (!host) return (process.env.BANK_APP_URL || 'https://kakeibo.enginsarak.com').replace(/\/+$/, '');
  const proto = firstHeader(req.headers?.['x-forwarded-proto']) || 'https';
  return `${proto}://${host}`;
};

export const safeEqual = (a, b) => {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};

const rootSecret = () => {
  const value = process.env.BANK_STATE_SECRET;
  if (!value || value.length < 32) throw new Error('BANK_STATE_SECRET is not set or too short');
  return value;
};

// Every kind of token gets its own key, derived from the existing secret, so none can stand in for another.
const keyFor = (purpose) => crypto.createHmac('sha256', rootSecret()).update(`kakeibo-ai-access:${purpose}`).digest();
const mac = (purpose, payload) => crypto.createHmac('sha256', keyFor(purpose)).update(payload).digest('base64url');

export const seal = (data, purpose, ttlSeconds) => {
  const body = { ...data, exp: Math.floor(Date.now() / 1000) + ttlSeconds };
  const payload = Buffer.from(JSON.stringify(body)).toString('base64url');
  return `${payload}.${mac(purpose, payload)}`;
};

export const unseal = (value, purpose) => {
  if (typeof value !== 'string' || value.length > 4096) throw new Error('Missing token');
  const index = value.lastIndexOf('.');
  if (index <= 0) throw new Error('Malformed token');
  const payload = value.slice(0, index);
  if (!safeEqual(value.slice(index + 1), mac(purpose, payload))) throw new Error('Bad signature');
  let body;
  try {
    body = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw new Error('Malformed token');
  }
  if (typeof body.exp !== 'number' || body.exp < Math.floor(Date.now() / 1000)) throw new Error('Token expired');
  return body;
};

// A short, stable reference to a client inside codes and tokens.
export const clientRef = (clientId) => crypto.createHash('sha256').update(String(clientId)).digest('base64url').slice(0, 22);

// Approvals can only go back to these hosts (or to a program on the owner's own computer), so a link
// someone else prepared cannot carry the owner's approval to their server. AI_REDIRECT_HOSTS extends the list.
const DEFAULT_REDIRECT_HOSTS = ['claude.ai', 'claude.com'];
const redirectHosts = () => [
  ...DEFAULT_REDIRECT_HOSTS,
  ...String(process.env.AI_REDIRECT_HOSTS || '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean),
];

export const isAllowedRedirect = (uri) => {
  if (typeof uri !== 'string' || uri.length > 2000) return false;
  let url;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.hash || url.username || url.password) return false;
  if (url.protocol === 'https:') return redirectHosts().includes(url.hostname.toLowerCase());
  return url.protocol === 'http:' && LOOPBACK_HOSTS.includes(url.hostname);
};

const sameRedirect = (registered, given) => {
  if (registered === given) return true;
  try {
    const a = new URL(registered);
    const b = new URL(given);
    // Apps on the owner's own computer listen on a port they pick each time (RFC 8252).
    return a.protocol === 'http:' && b.protocol === 'http:' && LOOPBACK_HOSTS.includes(a.hostname)
      && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search;
  } catch {
    return false;
  }
};

// Clients are not stored anywhere: the client id carries its own registration, signed.
export const registerClient = ({ name, redirectUris, authMethod }) =>
  seal({ n: name, r: redirectUris, m: authMethod }, 'client', CLIENT_TTL_SECONDS);

export const readClient = (clientId) => {
  const body = unseal(clientId, 'client');
  if (!Array.isArray(body.r) || !body.r.length) throw new Error('Client has no redirect');
  return { name: String(body.n || 'MCP client'), redirectUris: body.r, authMethod: body.m || 'none' };
};

export const clientSecretFor = (clientId) => mac('client-secret', String(clientId));

export const redirectMatches = (client, uri) =>
  typeof uri === 'string' && client.redirectUris.some((registered) => sameRedirect(registered, uri));

export const pkceMatches = (verifier, challenge) =>
  typeof verifier === 'string'
  && /^[A-Za-z0-9._~-]{43,128}$/.test(verifier)
  && safeEqual(crypto.createHash('sha256').update(verifier).digest('base64url'), challenge);

// Firestore through the service account the server already has for its mails.

const serviceAccount = () => {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT is not set');
  const parsed = JSON.parse(raw);
  parsed.private_key = String(parsed.private_key || '').replace(/\\n/g, '\n');
  return parsed;
};

let googleToken = { value: null, expiresAt: 0 };

const firestoreToken = async () => {
  if (googleToken.value && googleToken.expiresAt > Date.now() + 60000) return googleToken.value;
  const sa = serviceAccount();
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const tokenUri = sa.token_uri || 'https://oauth2.googleapis.com/token';
  const input = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/datastore',
    aud: tokenUri,
    exp: now + 3600,
    iat: now,
  })}`;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(input), crypto.createPrivateKey(sa.private_key)).toString('base64url');
  const response = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${input}.${signature}` }),
  });
  const data = await response.json().catch(() => ({}));
  if (!data.access_token) throw new Error(`Service account token request failed (${response.status})`);
  googleToken = { value: data.access_token, expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000 };
  return googleToken.value;
};

const firestoreProject = () => {
  try {
    return projectId();
  } catch {
    return serviceAccount().project_id;
  }
};

const documentsBase = () => `https://firestore.googleapis.com/v1/projects/${firestoreProject()}/databases/(default)/documents`;
const encodePath = (path) => path.split('/').map(encodeURIComponent).join('/');

const firestoreFetch = async (url, init = {}) => {
  const token = await firestoreToken();
  const response = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  if (response.status === 404) return null;
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!response.ok) {
    const error = new Error(`Firestore request failed with ${response.status}`);
    error.status = 502;
    error.details = data;
    throw error;
  }
  return data;
};

const decodeValue = (value) => {
  if (!value || typeof value !== 'object') return null;
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('booleanValue' in value) return Boolean(value.booleanValue);
  if ('timestampValue' in value) return value.timestampValue;
  if ('nullValue' in value) return null;
  if ('mapValue' in value) return decodeFields(value.mapValue.fields);
  if ('arrayValue' in value) return (value.arrayValue.values || []).map(decodeValue);
  if ('referenceValue' in value) return value.referenceValue;
  return null;
};

const decodeFields = (fields) =>
  Object.fromEntries(Object.entries(fields || {}).map(([key, value]) => [key, decodeValue(value)]));

const fromDocument = (document) => ({
  id: document.name.split('/').pop(),
  ...decodeFields(document.fields),
  __name: document.name,
});

export const getDocument = async (path) => {
  const document = await firestoreFetch(`${documentsBase()}/${encodePath(path)}`);
  return document ? fromDocument(document) : null;
};

export const listDocuments = async (path) => {
  const documents = [];
  let pageToken = '';
  for (let page = 0; page < 50; page += 1) {
    const query = new URLSearchParams({ pageSize: '300', ...(pageToken ? { pageToken } : {}) });
    const data = await firestoreFetch(`${documentsBase()}/${encodePath(path)}?${query.toString()}`);
    documents.push(...((data && data.documents) || []).map(fromDocument));
    pageToken = data && data.nextPageToken;
    if (!pageToken) break;
  }
  return documents;
};

export const runQuery = async (parentPath, structuredQuery) => {
  const rows = await firestoreFetch(`${documentsBase()}/${encodePath(parentPath)}:runQuery`, {
    method: 'POST',
    body: JSON.stringify({ structuredQuery }),
  });
  return (Array.isArray(rows) ? rows : []).filter((row) => row && row.document).map((row) => fromDocument(row.document));
};

// Writes, used by the server-side bank sync. Each write is a Firestore REST Write object.
export const documentName = (path) =>
  `projects/${firestoreProject()}/databases/(default)/documents/${path}`;

const encodeValue = (value) => {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  if (typeof value === 'string') return { stringValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeValue) } };
  return { mapValue: { fields: encodeFields(value) } };
};

export const encodeFields = (data) =>
  Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined).map(([key, value]) => [key, encodeValue(value)]));

export const newDocumentId = () => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(crypto.randomBytes(20), (byte) => alphabet[byte % alphabet.length]).join('');
};

const MAX_WRITES_PER_COMMIT = 400;

export const commitWrites = async (writes) => {
  for (let start = 0; start < writes.length; start += MAX_WRITES_PER_COMMIT) {
    await firestoreFetch(`${documentsBase()}:commit`, {
      method: 'POST',
      body: JSON.stringify({ writes: writes.slice(start, start + MAX_WRITES_PER_COMMIT) }),
    });
  }
};

export const loadGrants = async (uid) => {
  const document = await getDocument(`users/${uid}/settings/aiAccess`);
  const grants = document && document.grants;
  return grants && typeof grants === 'object' ? grants : {};
};

const unauthorized = (message, oauthError = 'invalid_token') => {
  const error = new Error(message);
  error.status = 401;
  error.oauthError = oauthError;
  return error;
};

// Who is calling: a personal key or an OAuth access token, and only while its grant still exists.
export const authorizeBearer = async (req) => {
  const uid = ownerUid();
  const header = req.headers?.authorization || req.headers?.Authorization || '';
  const match = /^Bearer\s+(\S+)\s*$/i.exec(Array.isArray(header) ? header[0] : header);
  if (!match) throw unauthorized('Missing bearer token', null);
  const token = match[1];

  const key = KEY_PATTERN.exec(token);
  let claims = null;
  if (!key) {
    try {
      claims = unseal(token, 'access');
    } catch {
      throw unauthorized('Invalid or expired token');
    }
    if (claims.sub !== uid || !GRANT_ID_PATTERN.test(String(claims.g))) throw unauthorized('Invalid token');
  }

  const grants = await loadGrants(uid);

  if (key) {
    const grant = grants[key[1]];
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    if (!grant || grant.kind !== 'key' || typeof grant.tokenHash !== 'string' || !safeEqual(hash, grant.tokenHash)) {
      throw unauthorized('Unknown or revoked key');
    }
    return { uid, grantId: key[1], name: grant.name || 'key', kind: 'key', write: grant.write === true };
  }

  const grant = grants[claims.g];
  if (!grant || grant.kind !== 'oauth') throw unauthorized('Access was revoked');
  return { uid, grantId: claims.g, name: grant.name || 'connector', kind: 'oauth', audience: claims.aud || null, write: grant.write === true };
};
