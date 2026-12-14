import {
  commitWrites,
  documentName,
  encodeFields,
  getDocument,
  listDocuments,
  newDocumentId,
  runQuery,
} from './ai-access.mjs';
import { getBalances, getTransactions } from './enablebanking.mjs';
import { dayStartIso, localDay } from './finance.mjs';

// Bank sync on the server, for the "fetch" button, for syncing when the app opens and for the daily schedule.
// Entries the bank books later, pending ones that get booked or dropped and the balance all catch up on every run.

const LOOKBACK_DAYS = 90;
const MAX_PAGES = 25;
export const RATE_LIMIT_PAUSE_MS = 6 * 60 * 60 * 1000;
const BOOKING_WINDOW_DAYS = 6;
const BALANCE_PRIORITY = ['CLBD', 'XPCD', 'ITAV', 'PRCD', 'OTHR'];
const KEPT_STATUS = new Set(['BOOK', 'PDNG']);

// ---------- days, in the owner's time zone like the app ----------

export const dayOf = (value) => {
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return localDay(value) || '';
};

export const shiftDay = (day, days) => {
  const [y, m, d] = String(day).split('-').map(Number);
  const shifted = new Date(Date.UTC(y, m - 1, d + days));
  return Number.isNaN(shifted.getTime()) ? day : shifted.toISOString().slice(0, 10);
};

// A bare booking day becomes noon of that day, as the app has always stored it.
const toIsoDate = (value) => {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const start = Date.parse(dayStartIso(value));
    return Number.isNaN(start) ? null : new Date(start + 12 * 3600000).toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
};

// ---------- reading what the bank sends ----------

const balanceValue = (entry) => {
  const amount = Number(entry?.balance_amount?.amount);
  if (!Number.isFinite(amount)) return null;
  const sign = (entry?.credit_debit_indicator || '').toUpperCase() === 'DBIT' ? -1 : 1;
  return sign * Math.abs(amount);
};

export const pickBalance = (balances) => {
  if (!Array.isArray(balances) || balances.length === 0) return null;
  for (const type of BALANCE_PRIORITY) {
    const hit = balances.find((entry) => (entry?.balance_type || '').toUpperCase() === type);
    const value = hit ? balanceValue(hit) : null;
    if (value !== null) return value;
  }
  for (const entry of balances) {
    const value = balanceValue(entry);
    if (value !== null) return value;
  }
  return null;
};

const firstText = (value) => {
  if (Array.isArray(value)) return value.map((part) => String(part || '').trim()).filter(Boolean).join(' ');
  if (typeof value === 'string') return value.trim();
  return '';
};

const counterpartyName = (entry, isIncome) => {
  const primary = isIncome ? entry?.debtor : entry?.creditor;
  const secondary = isIncome ? entry?.creditor : entry?.debtor;
  return firstText(primary?.name) || firstText(secondary?.name);
};

const label = (entry, isIncome) => {
  const name = counterpartyName(entry, isIncome);
  if (name) return name;
  const remittance = firstText(entry?.remittance_information);
  if (remittance) return remittance.slice(0, 80);
  return firstText(entry?.bank_transaction_code?.description) || '';
};

const fingerprint = (parts) => {
  const input = parts.join('|');
  let hash = 5381;
  for (let i = 0; i < input.length; i += 1) {
    hash = ((hash << 5) + hash + input.charCodeAt(i)) >>> 0;
  }
  return `fp_${hash.toString(36)}_${input.length.toString(36)}`;
};

export const normaliseTransaction = (entry) => {
  const status = (entry?.status || 'BOOK').toUpperCase();
  if (!KEPT_STATUS.has(status)) return null;

  const amount = Math.abs(Number(entry?.transaction_amount?.amount));
  if (!Number.isFinite(amount) || amount === 0) return null;

  const isIncome = (entry?.credit_debit_indicator || '').toUpperCase() === 'CRDT';
  const raw = entry?.booking_date || entry?.value_date || entry?.transaction_date;
  const date = (raw && toIsoDate(raw)) || new Date().toISOString();
  const day = dayOf(date);
  const name = label(entry, isIncome);
  const reference = firstText(entry?.entry_reference) || firstText(entry?.transaction_id);

  return {
    amount,
    transaction_type: isIncome ? 'income' : 'expense',
    name,
    date,
    day,
    status,
    undated: !raw,
    bankRef:
      reference ||
      fingerprint([status, raw ? day : 'undated', amount.toFixed(2), isIncome ? 'CRDT' : 'DBIT', name]),
    hasReference: Boolean(reference),
  };
};

const sameAmount = (a, b) => Math.abs(a - b) < 0.005;

const daysApart = (a, b) => {
  const first = Date.parse(`${a}T12:00:00Z`);
  const second = Date.parse(`${b}T12:00:00Z`);
  if (Number.isNaN(first) || Number.isNaN(second)) return Number.POSITIVE_INFINITY;
  return Math.abs(first - second) / 86400000;
};

// The direction the bank sees: a transfer counts as income on the account it arrives on.
const bankDirection = (tx) => {
  const type = tx.transactionType || tx.transaction_type;
  if (type !== 'transfer') return type;
  const bankAccount = tx.bankAccountId || tx.accountId || tx.account_id;
  return (tx.toAccountId || tx.to_account_id) === bankAccount ? 'income' : 'expense';
};

export const selectBankChanges = (entries, existing, fromDay, dismissedRefs) => {
  const dismissed = new Set(dismissedRefs || []);
  const fromBank = (existing || []).filter((tx) => tx.source === 'bank' && tx.bankRef);
  const byRef = new Map(fromBank.map((tx) => [tx.bankRef, tx]));

  const seen = new Map();
  const readable = (entries || []).map(normaliseTransaction);
  const unreadable = readable.filter((entry) => !entry).length;

  const incoming = readable
    .filter(Boolean)
    .filter((entry) => entry.undated || !fromDay || entry.day >= fromDay)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .map((entry) => {
      if (entry.hasReference) return entry;
      const count = (seen.get(entry.bankRef) || 0) + 1;
      seen.set(entry.bankRef, count);
      return count > 1 ? { ...entry, bankRef: `${entry.bankRef}_${count}` } : entry;
    });

  const reported = new Set(incoming.map((entry) => entry.bankRef));
  const stillPending = fromBank.filter((tx) => tx.bankStatus === 'PDNG' && !reported.has(tx.bankRef));

  const create = [];
  const update = [];
  let skipped = 0;

  for (const entry of incoming) {
    if (dismissed.has(entry.bankRef)) {
      skipped += 1;
      continue;
    }

    const known = byRef.get(entry.bankRef);
    if (known) {
      if ((known.bankStatus || 'BOOK') !== entry.status) update.push({ existing: known, entry });
      else skipped += 1;
      continue;
    }

    if (entry.status === 'BOOK') {
      const index = stillPending.findIndex(
        (tx) =>
          sameAmount(Number(tx.amount) || 0, entry.amount) &&
          bankDirection(tx) === entry.transaction_type &&
          daysApart(dayOf(tx.date), entry.day) <= BOOKING_WINDOW_DAYS
      );
      if (index >= 0) {
        const [matched] = stillPending.splice(index, 1);
        update.push({ existing: matched, entry });
        continue;
      }
    }

    create.push(entry);
  }

  return { create, update, remove: incoming.length ? stillPending : [], skipped, unreadable };
};

// ---------- Enable Banking ----------

const fetchBankData = async (bankAccountUid, dateFrom) => {
  const collected = [];
  let continuationKey;
  let pages = 0;
  do {
    const page = await getTransactions(bankAccountUid, { dateFrom, continuationKey });
    collected.push(...((page && page.transactions) || []));
    continuationKey = page && page.continuation_key;
    pages += 1;
  } while (continuationKey && pages < MAX_PAGES);

  let balances = null;
  try {
    const result = await getBalances(bankAccountUid);
    balances = (result && result.balances) || null;
  } catch {
    balances = null;
  }
  return { transactions: collected, balances, truncated: Boolean(continuationKey) };
};

// ---------- Firestore ----------

const isMissingIndex = (error) => /FAILED_PRECONDITION|index/i.test(JSON.stringify(error?.details || error?.message || ''));
const fieldFilter = (field, op, value) => ({ fieldFilter: { field: { fieldPath: field }, op, value } });

// The entries a sync compares against: everything on the account since a day, plus bank entries
// that became an incoming transfer and so are booked from another account.
const loadExisting = async (uid, accountId, isoFrom) => {
  let onAccount;
  try {
    onAccount = await runQuery(`users/${uid}`, {
      from: [{ collectionId: 'transactions' }],
      where: { compositeFilter: { op: 'AND', filters: [
        fieldFilter('accountId', 'EQUAL', { stringValue: accountId }),
        fieldFilter('date', 'GREATER_THAN_OR_EQUAL', { stringValue: isoFrom }),
      ] } },
      orderBy: [{ field: { fieldPath: 'date' }, direction: 'ASCENDING' }],
    });
  } catch (error) {
    if (!isMissingIndex(error)) throw error;
    const recent = await runQuery(`users/${uid}`, {
      from: [{ collectionId: 'transactions' }],
      where: fieldFilter('date', 'GREATER_THAN_OR_EQUAL', { stringValue: isoFrom }),
      orderBy: [{ field: { fieldPath: 'date' }, direction: 'ASCENDING' }],
      limit: 2000,
    });
    onAccount = recent.filter((tx) => tx.accountId === accountId);
  }
  const moved = await runQuery(`users/${uid}`, {
    from: [{ collectionId: 'transactions' }],
    where: fieldFilter('bankAccountId', 'EQUAL', { stringValue: accountId }),
  });
  const known = new Set(onAccount.map((tx) => tx.id));
  return [...onAccount, ...moved.filter((tx) => !known.has(tx.id) && String(tx.date || '') >= isoFrom)];
};

const now = () => ({ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' });
const patch = (path, fields) => ({
  update: { name: documentName(path), fields: encodeFields(fields) },
  updateMask: { fieldPaths: Object.keys(fields) },
  currentDocument: { exists: true },
  updateTransforms: [now()],
});
const increment = (path, field, delta) => ({
  transform: {
    document: documentName(path),
    fieldTransforms: [{ fieldPath: field, increment: { doubleValue: delta } }, now()],
  },
});

const budgetEffectOf = (type, amount) => (type === 'expense' ? amount : -amount);
const isTransfer = (tx) => (tx.transactionType || tx.transaction_type) === 'transfer';

export const applyBankChanges = async (uid, { accountId, create, update, remove, balance }) => {
  const writes = [];
  const budgetDeltas = new Map();
  const accountDeltas = new Map();
  const addDelta = (map, id, delta) => {
    if (!id || !delta) return;
    const next = (map.get(id) || 0) + delta;
    if (Math.abs(next) < 0.000001) map.delete(id);
    else map.set(id, next);
  };
  // The synced account follows the bank balance; for a transfer only the other side moves.
  const otherSideOf = (transfer) => (
    transfer.toAccountId === accountId
      ? { id: transfer.accountId, sign: -1 }
      : { id: transfer.toAccountId, sign: 1 }
  );

  for (const entry of create) {
    writes.push({
      update: {
        name: documentName(`users/${uid}/transactions/${newDocumentId()}`),
        fields: encodeFields({
          amount: entry.amount,
          transactionType: entry.transaction_type,
          name: entry.name || '',
          budgetId: null,
          accountId,
          date: entry.date,
          source: 'bank',
          bankRef: entry.bankRef,
          bankStatus: entry.status,
          needsReview: true,
        }),
      },
      currentDocument: { exists: false },
      updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }, now()],
    });
  }

  for (const { existing, entry } of update) {
    const path = `users/${uid}/transactions/${existing.id}`;
    const oldAmount = Number(existing.amount) || 0;
    if (isTransfer(existing)) {
      const other = otherSideOf(existing);
      addDelta(accountDeltas, other.id, other.sign * (entry.amount - oldAmount));
      writes.push(patch(path, { amount: entry.amount, date: entry.date, bankRef: entry.bankRef, bankStatus: entry.status }));
      continue;
    }
    const oldType = existing.transactionType || existing.transaction_type || 'expense';
    addDelta(budgetDeltas, existing.budgetId, budgetEffectOf(entry.transaction_type, entry.amount) - budgetEffectOf(oldType, oldAmount));
    writes.push(patch(path, {
      amount: entry.amount,
      transactionType: entry.transaction_type,
      date: entry.date,
      bankRef: entry.bankRef,
      bankStatus: entry.status,
    }));
  }

  for (const existing of remove) {
    const amount = Number(existing.amount) || 0;
    if (isTransfer(existing)) {
      const other = otherSideOf(existing);
      addDelta(accountDeltas, other.id, -other.sign * amount);
    } else {
      addDelta(budgetDeltas, existing.budgetId, -budgetEffectOf(existing.transactionType || 'expense', amount));
    }
    writes.push({ delete: documentName(`users/${uid}/transactions/${existing.id}`) });
  }

  const hasBalance = typeof balance === 'number' && Number.isFinite(balance);
  if (hasBalance) writes.push(patch(`users/${uid}/accounts/${accountId}`, { balance }));

  // Only move budgets and accounts that still exist; an increment would otherwise create them.
  const targets = [
    ...[...budgetDeltas].map(([id, delta]) => ({ path: `users/${uid}/budgets/${id}`, field: 'spent', delta })),
    ...[...accountDeltas].map(([id, delta]) => ({ path: `users/${uid}/accounts/${id}`, field: 'balance', delta })),
  ];
  const present = await Promise.all(targets.map((target) => getDocument(target.path)));
  targets.forEach((target, index) => {
    if (present[index]) writes.push(increment(target.path, target.field, target.delta));
  });

  if (writes.length) await commitWrites(writes);
  return { balance: hasBalance ? balance : null };
};

const saveConnection = (uid, connectionId, fields) =>
  commitWrites([patch(`users/${uid}/bankConnections/${connectionId}`, fields)]);

export const loadConnections = (uid) => listDocuments(`users/${uid}/bankConnections`);

export const syncConnection = async (uid, connection) => {
  if (!connection?.bankAccountUid || !connection?.accountId) return null;

  try {
    const lookbackFrom = shiftDay(dayOf(new Date().toISOString()), -LOOKBACK_DAYS);
    const fetchFrom = connection.importFrom && connection.importFrom < lookbackFrom ? connection.importFrom : lookbackFrom;
    const existing = await loadExisting(uid, connection.accountId, `${fetchFrom}T00:00:00.000Z`);

    const newestDay = (list) => list.map((tx) => dayOf(tx.date)).filter(Boolean).sort().pop();
    const fromDay = connection.importFrom
      || newestDay(existing.filter((tx) => tx.source === 'bank'))
      || newestDay(existing)
      || fetchFrom;

    const payload = await fetchBankData(connection.bankAccountUid, fetchFrom);
    const { create, update, remove, skipped, unreadable } = selectBankChanges(
      payload.transactions,
      existing,
      fromDay,
      connection.dismissedRefs
    );
    const balance = pickBalance(payload.balances);

    let applied = null;
    if (create.length || update.length || remove.length || balance !== null) {
      applied = await applyBankChanges(uid, { accountId: connection.accountId, create, update, remove, balance });
    }

    await saveConnection(uid, connection.id, {
      lastSyncAt: new Date().toISOString(),
      lastSyncCount: create.length,
      lastSyncTruncated: Boolean(payload.truncated),
      lastSyncUnreadable: unreadable,
      lastSyncAccountId: connection.accountId,
      rateLimitedAt: null,
      ...(connection.importFrom ? {} : { importFrom: fromDay }),
    });

    return {
      imported: create.length,
      booked: update.length,
      removed: remove.length,
      skipped,
      truncated: Boolean(payload.truncated),
      unreadable,
      balance: applied ? applied.balance : null,
    };
  } catch (error) {
    if (error.status === 429) {
      await saveConnection(uid, connection.id, { rateLimitedAt: new Date().toISOString() }).catch(() => {});
    }
    throw error;
  }
};
