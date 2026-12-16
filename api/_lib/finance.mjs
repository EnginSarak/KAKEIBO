import { getDocument, listDocuments, runQuery } from './ai-access.mjs';

// Read-only views of the owner's budget for MCP clients. Nothing in here writes.

export const TIME_ZONE = 'Europe/Berlin';
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TRANSACTIONS = 20000;
const PAGE_SIZE = 1000;
const TYPES = ['expense', 'income', 'transfer'];
const GROUPS = ['budget', 'month', 'account', 'name'];

export const SERVER_INSTRUCTIONS = [
  'Read-only view of a personal budget kept in the Kakeibo app, which follows the Japanese kakeibo method:',
  'money is split into budgets before it is spent.',
  'Amounts are in the currency named in each result. Days are calendar days in Europe/Berlin.',
  'Expense budgets start over every period; accumulating budgets build up over time, like savings.',
  "Transfers move money between the owner's own accounts and are neither income nor spending.",
  'from_bank marks entries imported by bank sync; needs_review means the owner has not named or assigned them yet.',
  'Nothing can be changed through this server.',
].join(' ');

const round = (value) => Math.round((Number(value) || 0) * 100) / 100;
const clean = (object) =>
  Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== null && value !== ''));

const inputError = (message) => Object.assign(new Error(message), { userFacing: true });

const zonedParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});
const zoned = (date) => Object.fromEntries(zonedParts.formatToParts(date).map((part) => [part.type, part.value]));

export const localDay = (value) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = zoned(date);
  return `${parts.year}-${parts.month}-${parts.day}`;
};

const offsetAt = (time) => {
  const p = zoned(new Date(time));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return asUtc - Math.floor(time / 1000) * 1000;
};

// Midnight of a calendar day in the owner's time zone, as an ISO instant comparable with stored dates.
export const dayStartIso = (day) => {
  const [y, m, d] = day.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d);
  let time = guess - offsetAt(guess);
  time = guess - offsetAt(time);
  return new Date(time).toISOString();
};

const addDays = (day, days) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};
const monthStart = (day) => `${day.slice(0, 7)}-01`;
const addMonths = (day, months) => {
  const [y, m] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + months, 1)).toISOString().slice(0, 10);
};
const today = () => localDay(new Date());

const readDay = (value, label) => {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !DAY_PATTERN.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw inputError(`${label} must be a date like 2026-01-31`);
  }
  return value;
};

const byOrder = (a, b) =>
  (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.name || '').localeCompare(String(b.name || ''));

const loadBasics = async (uid) => {
  const [profile, accounts, budgets, connections] = await Promise.all([
    getDocument(`users/${uid}`),
    listDocuments(`users/${uid}/accounts`),
    listDocuments(`users/${uid}/budgets`),
    listDocuments(`users/${uid}/bankConnections`).catch(() => []),
  ]);
  return {
    currency: (profile && profile.currency) || 'EUR',
    accounts: accounts.sort(byOrder),
    budgets: budgets.sort(byOrder),
    connections,
  };
};

const dateFilter = (op, iso) => ({ fieldFilter: { field: { fieldPath: 'date' }, op, value: { stringValue: iso } } });

// Newest first, paged with a (date, document) cursor so entries sharing a timestamp are not skipped.
const loadTransactions = async (uid, { from = null, to = null, cap = MAX_TRANSACTIONS } = {}) => {
  const filters = [];
  if (from) filters.push(dateFilter('GREATER_THAN_OR_EQUAL', dayStartIso(from)));
  if (to) filters.push(dateFilter('LESS_THAN', dayStartIso(addDays(to, 1))));
  const base = {
    from: [{ collectionId: 'transactions' }],
    orderBy: [
      { field: { fieldPath: 'date' }, direction: 'DESCENDING' },
      { field: { fieldPath: '__name__' }, direction: 'DESCENDING' },
    ],
  };
  if (filters.length === 1) base.where = filters[0];
  if (filters.length > 1) base.where = { compositeFilter: { op: 'AND', filters } };

  const rows = [];
  let cursor = null;
  while (rows.length < cap) {
    const limit = Math.min(PAGE_SIZE, cap - rows.length);
    const page = await runQuery(`users/${uid}`, {
      ...base,
      limit,
      ...(cursor ? { startAt: { values: cursor, before: false } } : {}),
    });
    rows.push(...page);
    if (page.length < limit) return { rows, truncated: false };
    const last = page[page.length - 1];
    cursor = [{ stringValue: String(last.date) }, { referenceValue: last.__name }];
  }
  return { rows, truncated: true };
};

const nameOf = (list, id) => (id && (list.find((item) => item.id === id) || {}).name) || null;
const remainingOf = (budget) => round((Number(budget.amount) || 0) + (Number(budget.carriedOver) || 0) - (Number(budget.spent) || 0));
const labelOf = (tx) => {
  const name = String(tx.name || '').trim();
  return name && name !== '...' ? name : null;
};
const typeOf = (tx) => (TYPES.includes(tx.transactionType) ? tx.transactionType : 'expense');

const describeTransaction = (tx, basics, full = false) => {
  const type = typeOf(tx);
  return clean({
    id: tx.id,
    ...(full ? { date: tx.date } : {}),
    day: localDay(tx.date),
    type,
    amount: round(tx.amount),
    name: labelOf(tx),
    account: nameOf(basics.accounts, tx.accountId),
    to_account: type === 'transfer' ? nameOf(basics.accounts, tx.toAccountId) : undefined,
    budget: type === 'transfer' ? undefined : nameOf(basics.budgets, tx.budgetId),
    salary: tx.isSalary === true || undefined,
    pending: tx.bankStatus === 'PDNG' || undefined,
    from_bank: tx.source === 'bank' || undefined,
    needs_review: tx.needsReview === true || undefined,
  });
};

const totalsOf = (rows) => {
  let income = 0;
  let expense = 0;
  let transfers = 0;
  for (const tx of rows) {
    const type = typeOf(tx);
    if (type === 'income') income += Number(tx.amount) || 0;
    else if (type === 'expense') expense += Number(tx.amount) || 0;
    else transfers += 1;
  }
  return { income: round(income), expense: round(expense), net: round(income - expense), transfers };
};

const connectionOf = (account, connections) => {
  const connection = connections.find((item) => item.accountId === account.id);
  if (!connection) return undefined;
  return clean({
    bank: connection.bankName,
    last_sync: connection.lastSyncAt,
    access_until: connection.validUntil,
    auto_sync: connection.autoSync !== false,
  });
};

const budgetView = (budget, full = false) => clean({
  ...(full ? { id: budget.id } : {}),
  name: budget.name,
  ...(full ? { type: budget.budgetType || 'expense' } : {}),
  interval: budget.interval,
  amount: round(budget.amount),
  spent: round(budget.spent),
  ...(full ? { carried_over: round(budget.carriedOver) } : {}),
  remaining: remainingOf(budget),
  leftover_to_redistribute: round(budget.pending_remainder) || undefined,
  ...(full ? { start_date: budget.startDate, last_reset: budget.lastReset } : {}),
});

export const getOverview = async (uid) => {
  const now = today();
  const firstMonth = addMonths(monthStart(now), -2);
  const [basics, loaded] = await Promise.all([loadBasics(uid), loadTransactions(uid, { from: firstMonth })]);
  const expenseBudgets = basics.budgets.filter((budget) => (budget.budgetType || 'expense') === 'expense');
  const accumulating = basics.budgets.filter((budget) => budget.budgetType === 'accumulating');
  const sumRemaining = (list) => round(list.reduce((sum, budget) => sum + remainingOf(budget), 0));

  const months = [0, -1, -2].map((shift) => {
    const month = addMonths(monthStart(now), shift).slice(0, 7);
    const rows = loaded.rows.filter((tx) => (localDay(tx.date) || '').startsWith(month));
    return {
      month,
      ...totalsOf(rows),
      expenses_without_budget: rows.filter((tx) => typeOf(tx) === 'expense' && !tx.budgetId).length,
    };
  });

  return {
    currency: basics.currency,
    time_zone: TIME_ZONE,
    today: now,
    total_balance: round(basics.accounts.reduce((sum, account) => sum + (Number(account.balance) || 0), 0)),
    accounts: basics.accounts.map((account) => clean({
      name: account.name,
      balance: round(account.balance),
      bank_sync: connectionOf(account, basics.connections),
    })),
    budgets: {
      expense: expenseBudgets.map((budget) => budgetView(budget)),
      accumulating: accumulating.map((budget) => budgetView(budget)),
      expense_remaining_total: sumRemaining(expenseBudgets),
      accumulating_total: sumRemaining(accumulating),
    },
    months,
    waiting_for_review: loaded.rows.filter((tx) => tx.needsReview === true).length,
  };
};

const findAll = (list, value, label) => {
  const wanted = String(value).trim().toLowerCase();
  const exact = list.filter((item) => item.id === value || String(item.name || '').trim().toLowerCase() === wanted);
  const found = exact.length ? exact : list.filter((item) => String(item.name || '').toLowerCase().includes(wanted));
  if (!found.length) {
    const names = list.map((item) => item.name).filter(Boolean).join(', ') || 'none';
    throw inputError(`No ${label} matches "${value}". Available: ${names}`);
  }
  return new Set(found.map((item) => item.id));
};

export const listTransactions = async (uid, args = {}) => {
  const from = readDay(args.from, 'from');
  const to = readDay(args.to, 'to');
  if (from && to && from > to) throw inputError('from must not be after to');
  if (args.type !== undefined && !TYPES.includes(args.type)) throw inputError(`type must be one of ${TYPES.join(', ')}`);
  const limit = Math.min(1000, Math.max(1, Math.floor(Number(args.limit) || 100)));

  const basics = await loadBasics(uid);
  const accountIds = args.account ? findAll(basics.accounts, args.account, 'account') : null;
  const untagged = typeof args.budget === 'string' && args.budget.trim().toLowerCase() === 'none';
  const budgetIds = args.budget && !untagged ? findAll(basics.budgets, args.budget, 'budget') : null;
  const search = typeof args.search === 'string' ? args.search.trim().toLowerCase() : '';

  const loaded = await loadTransactions(uid, { from, to });
  const matching = loaded.rows.filter((tx) => {
    const type = typeOf(tx);
    if (args.type && type !== args.type) return false;
    if (accountIds && !accountIds.has(tx.accountId) && !accountIds.has(tx.toAccountId)) return false;
    if (untagged && (type === 'transfer' || tx.budgetId)) return false;
    if (budgetIds && !budgetIds.has(tx.budgetId)) return false;
    if (search && !String(tx.name || '').toLowerCase().includes(search)) return false;
    return true;
  });

  return clean({
    currency: basics.currency,
    from,
    to,
    matching: matching.length,
    returned: Math.min(limit, matching.length),
    more_available: matching.length > limit || loaded.truncated || undefined,
    totals: totalsOf(matching),
    transactions: matching.slice(0, limit).map((tx) => describeTransaction(tx, basics)),
  });
};

export const spendingSummary = async (uid, args = {}) => {
  const now = today();
  const from = readDay(args.from, 'from') || monthStart(now);
  const to = readDay(args.to, 'to') || now;
  if (from > to) throw inputError('from must not be after to');
  const groupBy = args.group_by || 'budget';
  if (!GROUPS.includes(groupBy)) throw inputError(`group_by must be one of ${GROUPS.join(', ')}`);

  const [basics, loaded] = await Promise.all([loadBasics(uid), loadTransactions(uid, { from, to })]);
  const keyOf = (tx) => {
    if (groupBy === 'budget') return nameOf(basics.budgets, tx.budgetId) || '(no budget)';
    if (groupBy === 'month') return (localDay(tx.date) || '').slice(0, 7);
    if (groupBy === 'account') return nameOf(basics.accounts, tx.accountId) || '(unknown account)';
    return labelOf(tx) || '(no description)';
  };

  const groups = new Map();
  for (const tx of loaded.rows) {
    const type = typeOf(tx);
    if (type === 'transfer') continue;
    const key = keyOf(tx);
    const group = groups.get(key) || { key, expense: 0, income: 0, count: 0 };
    group[type] += Number(tx.amount) || 0;
    group.count += 1;
    groups.set(key, group);
  }
  const list = [...groups.values()]
    .map((group) => ({ ...group, expense: round(group.expense), income: round(group.income) }))
    .sort((a, b) => (groupBy === 'month' ? a.key.localeCompare(b.key) : b.expense - a.expense || b.income - a.income));

  return clean({
    currency: basics.currency,
    from,
    to,
    group_by: groupBy,
    totals: totalsOf(loaded.rows),
    groups: list.slice(0, 200),
    more_groups: list.length > 200 || undefined,
    incomplete: loaded.truncated || undefined,
  });
};

export const exportAll = async (uid) => {
  const [basics, loaded] = await Promise.all([loadBasics(uid), loadTransactions(uid)]);
  return clean({
    exported_at: new Date().toISOString(),
    currency: basics.currency,
    time_zone: TIME_ZONE,
    accounts: basics.accounts.map((account) => ({ id: account.id, name: account.name, balance: round(account.balance) })),
    budgets: basics.budgets.map((budget) => clean({ ...budgetView(budget, true), account: nameOf(basics.accounts, budget.accountId) })),
    bank_connections: basics.connections.map((connection) => clean({
      bank: connection.bankName,
      account: nameOf(basics.accounts, connection.accountId),
      last_sync: connection.lastSyncAt,
      access_until: connection.validUntil,
      auto_sync: connection.autoSync !== false,
    })),
    transactions: loaded.rows.map((tx) => describeTransaction(tx, basics, true)),
    transactions_truncated: loaded.truncated || undefined,
  });
};

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const dayField = (description) => ({ type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description });

export const TOOLS = [
  {
    name: 'get_overview',
    title: 'Kakeibo overview',
    description:
      "Balances of all accounts, every budget with what is left, income and spending for this month and the two before, and when each bank last synced. Start here for any question about the owner's money.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'Kakeibo overview', ...readOnly },
  },
  {
    name: 'list_transactions',
    title: 'Kakeibo transactions',
    description:
      'Transactions, newest first, with optional filters. Each entry has day, type (expense, income, transfer), amount, name, account and budget; budget is left out when the entry has none.',
    inputSchema: {
      type: 'object',
      properties: {
        from: dayField('First day to include, YYYY-MM-DD'),
        to: dayField('Last day to include, YYYY-MM-DD'),
        account: { type: 'string', description: 'Account name (or part of it) or id' },
        budget: { type: 'string', description: 'Budget name (or part of it) or id, or "none" for entries without a budget' },
        type: { type: 'string', enum: TYPES },
        search: { type: 'string', description: 'Text to look for in the name' },
        limit: { type: 'integer', minimum: 1, maximum: 1000, default: 100 },
      },
      additionalProperties: false,
    },
    annotations: { title: 'Kakeibo transactions', ...readOnly },
  },
  {
    name: 'spending_summary',
    title: 'Kakeibo spending summary',
    description:
      'Income and spending added up per budget, month, account or name for a period (default: this month). Transfers are left out of the sums.',
    inputSchema: {
      type: 'object',
      properties: {
        from: dayField('First day, YYYY-MM-DD (default: first day of this month)'),
        to: dayField('Last day, YYYY-MM-DD (default: today)'),
        group_by: { type: 'string', enum: GROUPS, default: 'budget' },
      },
      additionalProperties: false,
    },
    annotations: { title: 'Kakeibo spending summary', ...readOnly },
  },
  {
    name: 'export_all',
    title: 'Kakeibo full export',
    description:
      'Everything in one JSON document: accounts, budgets, bank connections and every transaction with ids and timestamps. Use it to keep a copy in a folder or to look at long periods.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'Kakeibo full export', ...readOnly },
  },
];

export const callTool = (name, args, uid) => {
  switch (name) {
    case 'get_overview':
      return getOverview(uid);
    case 'list_transactions':
      return listTransactions(uid, args);
    case 'spending_summary':
      return spendingSummary(uid, args);
    case 'export_all':
      return exportAll(uid);
    default:
      throw inputError(`Unknown tool ${name}`);
  }
};
