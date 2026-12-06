import { requireOwner } from '../_lib/auth.mjs';
import { getSession } from '../_lib/enablebanking.mjs';
import { clearedSessionCookie, readSessionCookie, unpackSessionToken } from '../_lib/state.mjs';

const readAccount = (entry) => {
  if (typeof entry === 'string') return { id: entry, iban: null, name: null, currency: null };
  if (!entry || typeof entry !== 'object') return { id: null };

  const identifier = entry.account_id;
  const iban = typeof identifier === 'string' ? identifier : identifier?.iban || entry.iban || null;

  return {
    id: entry.uid || entry.resource_id || entry.id || (typeof identifier === 'string' ? identifier : null),
    iban,
    name: entry.name || entry.product || entry.details || null,
    currency: entry.currency || null,
  };
};

const readAccounts = (session) => {
  const source = Array.isArray(session.accounts_data) && session.accounts_data.length
    ? session.accounts_data
    : session.accounts || [];
  return source.map(readAccount).filter((account) => account.id);
};

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  let owner;
  try {
    owner = await requireOwner(req);
  } catch (error) {
    return res.status(error.status || 401).json({ error: error.message });
  }

  const token = new URL(req.url || '/', 'https://example.invalid').searchParams.get('token');
  let sessionId;
  try {
    if (token) {
      const claims = unpackSessionToken(token);
      if (claims.uid !== owner.sub) return res.status(403).json({ error: 'Bank session belongs to someone else' });
      sessionId = claims.sessionId;
    } else {
      sessionId = readSessionCookie(req);
    }
  } catch (error) {
    return res.status(404).json({ error: 'No pending bank session', upstream: error.message });
  }

  try {
    const session = await getSession(sessionId);
    res.setHeader('Set-Cookie', clearedSessionCookie());
    const accounts = readAccounts(session);
    // What the bank actually handed over, so an empty session can be told apart from a misread one.
    const diagnostic = [
      `status ${session.status || '?'}`,
      `accounts ${Array.isArray(session.accounts) ? session.accounts.length : '-'}`,
      `accounts_data ${Array.isArray(session.accounts_data) ? session.accounts_data.length : '-'}`,
      `valid_until ${session.access?.valid_until || '-'}`,
    ].join(', ');
    if (!accounts.length) console.error('bank session without accounts', diagnostic, JSON.stringify(Object.keys(session)));
    return res.status(200).json({
      sessionId,
      bank: session.aspsp?.name || null,
      accounts,
      validUntil: session.access?.valid_until || null,
      diagnostic,
    });
  } catch (error) {
    console.error('bank session read failed', error.status, JSON.stringify(error.details || error.message));
    return res.status(502).json({
      error: 'Session could not be read',
      upstream: error.details?.message || error.message,
    });
  }
}
