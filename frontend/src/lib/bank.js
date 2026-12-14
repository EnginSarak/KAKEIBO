import { auth } from './firebase';

const clean = (value) => (value || '').replace(/^(['"])(.*)\1$/, '$2').trim();

const BANK_SYNC_UID = clean(process.env.REACT_APP_BANK_SYNC_UID);

export const AUTO_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;

export const isBankSyncUser = (user) => Boolean(BANK_SYNC_UID && user && user.uid === BANK_SYNC_UID);

const request = async (path, options = {}) => {
  const current = auth.currentUser;
  if (!current) {
    const error = new Error('No signed in user');
    error.status = 401;
    throw error;
  }

  const token = await current.getIdToken();
  const response = await fetch(path, {
    ...options,
    cache: 'no-store',
    headers: {
      ...(options.headers || {}),
      Authorization: `Bearer ${token}`,
      'Cache-Control': 'no-cache',
    },
  });

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const error = new Error(payload?.error || `Request failed with ${response.status}`);
    error.status = response.status;
    error.payload = payload;
    throw error;
  }

  return payload;
};

export const startBankConnect = (bank) =>
  request('/api/bank/connect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(bank || {}),
  });

export const searchBanks = (query, country = 'DE') => {
  const params = new URLSearchParams({ country });
  if (query) params.set('query', query);
  return request(`/api/bank/banks?${params.toString()}`);
};

export const readBankSession = (token) =>
  request(`/api/bank/session${token ? `?token=${encodeURIComponent(token)}` : ''}`);

export const syncBankConnection = (connectionId) =>
  request('/api/bank/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ connectionId }),
  });

export const transactionLabel = (transaction, t) => {
  const name = (transaction.name || '').trim();
  if (name && name !== '...') return name;
  return transaction.source === 'bank' ? t.bankSyncUnnamed : '...';
};

export const maskIban = (iban) => {
  const value = (iban || '').replace(/\s+/g, '');
  if (value.length < 8) return value;
  return `${value.slice(0, 4)} •••• ${value.slice(-4)}`;
};
