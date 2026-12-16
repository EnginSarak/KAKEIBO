import { authorizeBearer, publicOrigin } from './_lib/ai-access.mjs';
import { SERVER_INSTRUCTIONS, TOOLS, callTool } from './_lib/finance.mjs';
import { WRITE_TOOLS, callWriteTool } from './_lib/finance-write.mjs';

// MCP server (Streamable HTTP, stateless, plain JSON replies) with read-only tools for the owner's budget.
// Every request needs a bearer token: an OAuth access token or a personal access key.

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';
const SERVER_INFO = { name: 'kakeibo', title: 'Kakeibo', version: '1.0.0' };

const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const protocolError = (code, message) => Object.assign(new Error(message), { rpcCode: code });

const parseBody = (body) => {
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') {
    try {
      return JSON.parse(body);
    } catch {
      return undefined;
    }
  }
  return body && typeof body === 'object' ? body : undefined;
};

const runTool = async (params, access) => {
  const name = params && params.name;
  const isWrite = WRITE_TOOLS.some((tool) => tool.name === name);
  if (!isWrite && !TOOLS.some((tool) => tool.name === name)) throw protocolError(-32602, `Unknown tool: ${name}`);
  const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
  if (isWrite && !access.write) {
    return { content: [{ type: 'text', text: 'This access may only read. The owner can allow changes in Settings → AI access.' }], isError: true };
  }
  try {
    const data = isWrite ? await callWriteTool(name, args, access.uid) : await callTool(name, args, access.uid);
    return { content: [{ type: 'text', text: JSON.stringify(data) }] };
  } catch (error) {
    if (error.userFacing) return { content: [{ type: 'text', text: error.message }], isError: true };
    console.error('mcp tool failed', name, error.status, error.message, JSON.stringify(error.details || ''));
    return { content: [{ type: 'text', text: 'The data could not be loaded right now. Try again in a moment.' }], isError: true };
  }
};

const dispatch = async (method, params, access) => {
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: PROTOCOL_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : DEFAULT_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: SERVER_INSTRUCTIONS,
      };
    case 'ping':
      return {};
    case 'tools/list':
      return { tools: access.write ? [...TOOLS, ...WRITE_TOOLS] : TOOLS };
    case 'tools/call':
      return runTool(params, access);
    case 'resources/list':
      return { resources: [] };
    case 'resources/templates/list':
      return { resourceTemplates: [] };
    case 'prompts/list':
      return { prompts: [] };
    default:
      throw protocolError(-32601, `Method not found: ${method}`);
  }
};

const respond = async (message, access) => {
  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') {
    return rpcError(message && message.id, -32600, 'Invalid Request');
  }
  // Replies from the client to requests the server never sends.
  if (typeof message.method !== 'string') return null;
  const isNotification = !('id' in message);
  if (isNotification) return null;
  try {
    const result = await dispatch(message.method, message.params || {}, access);
    return { jsonrpc: '2.0', id: message.id, result };
  } catch (error) {
    if (error.rpcCode) return rpcError(message.id, error.rpcCode, error.message);
    console.error('mcp request failed', message.method, error.message);
    return rpcError(message.id, -32603, 'Internal error');
  }
};

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const origin = publicOrigin(req);
  let access;
  try {
    access = await authorizeBearer(req);
    if (access.audience) {
      let audienceHost = null;
      try {
        audienceHost = new URL(access.audience).host;
      } catch {
        audienceHost = null;
      }
      if (audienceHost !== new URL(origin).host) {
        throw Object.assign(new Error('Token was issued for another server'), { status: 401, oauthError: 'invalid_token' });
      }
    }
  } catch (error) {
    if (error.status === 401) {
      // Points straight at the function, so discovery does not depend on the /.well-known rewrite.
      const challenge = [`Bearer resource_metadata="${origin}/api/oauth?action=protected-resource"`];
      if (error.oauthError) challenge.push(`error="${error.oauthError}"`);
      res.setHeader('WWW-Authenticate', challenge.join(', '));
      return res.status(401).json({ error: error.message });
    }
    console.error('mcp authorization failed', error.status, error.message, JSON.stringify(error.details || ''));
    return res.status(error.status === 503 ? 503 : 500).json({ error: 'Not available' });
  }

  const body = parseBody(req.body);
  if (body === undefined) return res.status(400).json(rpcError(null, -32700, 'Parse error'));
  const batch = Array.isArray(body);
  const messages = batch ? body : [body];
  if (!messages.length) return res.status(400).json(rpcError(null, -32600, 'Invalid Request'));

  const replies = [];
  for (const message of messages) {
    const reply = await respond(message, access);
    if (reply) replies.push(reply);
  }
  if (!replies.length) return res.status(202).end();
  return res.status(200).json(batch ? replies : replies[0]);
}
