import { createSession } from '../_lib/enablebanking.mjs';
import { packSessionToken, sessionCookie, unpackState } from '../_lib/state.mjs';

const APP_URL = process.env.BANK_APP_URL || 'https://kakeibo.enginsarak.com';

const back = (res, status, extra = {}) => {
  console.log(`bank callback outcome: ${status}`);
  const params = new URLSearchParams({ bank: status, ...extra });
  res.setHeader('Location', `${APP_URL}/app?${params.toString()}`);
  return res.status(302).end();
};

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const url = new URL(req.url, APP_URL);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');

  if (url.searchParams.get('error')) return back(res, 'denied');
  if (!code || !state) return back(res, 'incomplete');

  const allowed = (process.env.ALLOWED_FIREBASE_UID || '').trim();
  if (!allowed) return back(res, 'unconfigured');

  let claims;
  try {
    claims = unpackState(state);
    if (claims.uid !== allowed) return back(res, 'forbidden');
  } catch {
    return back(res, 'invalid');
  }

  try {
    const session = await createSession(code);
    if (!session?.session_id) return back(res, 'failed');
    res.setHeader('Set-Cookie', sessionCookie(session.session_id));
    return back(res, 'connected', { bank_session: packSessionToken(session.session_id, claims.uid) });
  } catch (error) {
    // A second return with the same code (the phone opening it twice) lands here as well.
    console.error('bank callback createSession failed', error.status, JSON.stringify(error.details || error.message));
    return back(res, 'failed');
  }
}
