import { requireOwner } from '../_lib/auth.mjs';
import { ownerUid, safeEqual } from '../_lib/ai-access.mjs';
import { RATE_LIMIT_PAUSE_MS, loadConnections, syncConnection } from '../_lib/bank-sync.mjs';

// POST: the owner's app asks for one connection (the fetch button, or syncing when the app opens).
// GET: the daily schedule in vercel.json. It only touches connections whose last run is a while ago,
// so calling it from anywhere else can do no more than the schedule itself would.

const SCHEDULED_FLOOR_MS = 4 * 60 * 60 * 1000;

const parseBody = (body) => {
  if (!body) return {};
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') {
    try {
      return JSON.parse(body);
    } catch {
      return {};
    }
  }
  return typeof body === 'object' ? body : {};
};

const failure = (res, error, connectionId) => {
  console.error('bank sync failed', connectionId, error.status, error.message, JSON.stringify(error.details || ''));
  const status = error.status === 429 ? 429 : error.status === 404 ? 404 : 502;
  return res.status(status).json({
    error: 'Sync failed',
    upstream: error.details?.message || error.details?.error?.message || error.message,
  });
};

const syncOne = async (req, res) => {
  let owner;
  try {
    owner = await requireOwner(req);
  } catch (error) {
    return res.status(error.status || 401).json({ error: error.message });
  }
  const { connectionId } = parseBody(req.body);
  if (typeof connectionId !== 'string' || !connectionId) return res.status(400).json({ error: 'connectionId is required' });

  const connection = (await loadConnections(owner.sub)).find((item) => item.id === connectionId);
  if (!connection) return res.status(404).json({ error: 'Unknown connection' });
  try {
    const result = await syncConnection(owner.sub, connection);
    return res.status(200).json(result || { skipped: 0, imported: 0, booked: 0, removed: 0, truncated: false, unreadable: 0, balance: null });
  } catch (error) {
    return failure(res, error, connectionId);
  }
};

const isDue = (connection, nowMs) => {
  if (!connection.accountId || !connection.bankAccountUid) return false;
  const pausedUntil = (Date.parse(connection.rateLimitedAt || '') || 0) + RATE_LIMIT_PAUSE_MS;
  if (nowMs < pausedUntil) return false;
  const last = Date.parse(connection.lastSyncAt || '') || 0;
  return connection.accountId !== connection.lastSyncAccountId || nowMs - last >= SCHEDULED_FLOOR_MS;
};

const syncScheduled = async (req, res) => {
  const secret = (process.env.CRON_SECRET || '').trim();
  if (secret && !safeEqual(String(req.headers?.authorization || ''), `Bearer ${secret}`)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const uid = ownerUid();
  const nowMs = Date.now();
  const connections = await loadConnections(uid);
  const report = [];
  for (const connection of connections) {
    const label = connection.bankName || connection.id;
    if (!isDue(connection, nowMs)) {
      report.push({ bank: label, status: 'not due' });
      continue;
    }
    try {
      const result = await syncConnection(uid, connection);
      report.push({ bank: label, status: 'synced', imported: result?.imported || 0, booked: result?.booked || 0, removed: result?.removed || 0 });
    } catch (error) {
      console.error('scheduled bank sync failed', label, error.status, error.message, JSON.stringify(error.details || ''));
      report.push({ bank: label, status: error.status === 429 ? 'rate limited' : 'failed' });
    }
  }
  console.log('scheduled bank sync', JSON.stringify(report));
  return res.status(200).json({ ran: report });
};

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  try {
    if (req.method === 'POST') return await syncOne(req, res);
    if (req.method === 'GET') return await syncScheduled(req, res);
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (error) {
    console.error('bank sync crashed', error.status, error.message, JSON.stringify(error.details || ''));
    return res.status(error.status === 503 ? 503 : 500).json({ error: 'Sync failed' });
  }
}
