// Read-only access for AI assistants and agents. Keys are made here in the browser;
// only their SHA-256 is stored, so the key itself is shown exactly once.

const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
const base64url = (bytes) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export const newGrantId = () => hex(crypto.getRandomValues(new Uint8Array(8)));

export const createAccessKey = async () => {
  const id = newGrantId();
  const token = `kkb_${id}_${base64url(crypto.getRandomValues(new Uint8Array(32)))}`;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return { id, token, tokenHash: hex(new Uint8Array(digest)) };
};

export const mcpUrl = () => `${window.location.origin}/api/mcp`;

const readJson = async (response) => {
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const error = new Error(payload?.error_description || payload?.error || `Request failed with ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return payload;
};

export const describeClient = async (clientId, redirectUri) => {
  const params = new URLSearchParams({ action: 'describe', client_id: clientId, redirect_uri: redirectUri });
  return readJson(await fetch(`/api/oauth?${params.toString()}`, { cache: 'no-store' }));
};

export const approveClient = async (idToken, body) =>
  readJson(await fetch('/api/oauth?action=approve', {
    method: 'POST',
    cache: 'no-store',
    headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));
