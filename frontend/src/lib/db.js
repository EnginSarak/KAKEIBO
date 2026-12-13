import {
  collection,
  doc,
  addDoc,
  setDoc,
  getDoc,
  getDocs,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  serverTimestamp,
  writeBatch,
  onSnapshot,
  limit,
  startAfter,
  getCountFromServer,
  arrayUnion,
  deleteField,
} from 'firebase/firestore';
import { db } from './firebase';

export async function createAccount(userId, data) {
  const accountsRef = collection(db, 'users', userId, 'accounts');
  const accountData = {
    name: data.name,
    balance: data.balance || 0,
    color: data.color || '#0f392b',
    order: data.order || 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  const docRef = await addDoc(accountsRef, accountData);
  return { id: docRef.id, ...accountData };
}

export function subscribeToAccounts(userId, callback) {
  const accountsRef = collection(db, 'users', userId, 'accounts');
  const q = query(accountsRef, orderBy('order', 'asc'));
  return onSnapshot(q, (snapshot) => {
    const accounts = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    callback(accounts);
  });
}

export async function updateAccount(userId, accountId, data) {
  const accountRef = doc(db, 'users', userId, 'accounts', accountId);
  await updateDoc(accountRef, { ...data, updatedAt: serverTimestamp() });
}

export async function deleteAccount(userId, accountId) {
  const batch = writeBatch(db);
  const accountRef = doc(db, 'users', userId, 'accounts', accountId);
  batch.delete(accountRef);

  const budgetsSnapshot = await getDocs(query(collection(db, 'users', userId, 'budgets'), where('accountId', '==', accountId)));
  budgetsSnapshot.docs.forEach(d => batch.delete(d.ref));

  const transactionsRef = collection(db, 'users', userId, 'transactions');
  const [transactionsSnapshot, transfersInSnapshot] = await Promise.all([
    getDocs(query(transactionsRef, where('accountId', '==', accountId))),
    getDocs(query(transactionsRef, where('toAccountId', '==', accountId))),
  ]);
  transactionsSnapshot.docs.forEach(d => batch.delete(d.ref));
  transfersInSnapshot.docs.forEach(d => batch.delete(d.ref));

  await batch.commit();
}

export async function reorderAccounts(userId, accountIds) {
  const batch = writeBatch(db);
  accountIds.forEach((accountId, index) => {
    batch.update(doc(db, 'users', userId, 'accounts', accountId), { order: index, updatedAt: serverTimestamp() });
  });
  await batch.commit();
}

export async function createBudget(userId, data) {
  const budgetsRef = collection(db, 'users', userId, 'budgets');
  const budgetData = {
    name: data.name,
    amount: data.amount,
    color: data.color || null,
    budgetType: data.budgetType || 'expense',
    interval: data.interval || 'monthly',
    startDate: data.startDate,
    accountId: data.accountId,
    spent: 0,
    carriedOver: 0,
    pending_remainder: 0,
    order: data.order || 0,
    lastReset: serverTimestamp(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  const docRef = await addDoc(budgetsRef, budgetData);
  return { id: docRef.id, ...budgetData };
}

export function subscribeToBudgets(userId, callback) {
  const budgetsRef = collection(db, 'users', userId, 'budgets');
  const q = query(budgetsRef, orderBy('order', 'asc'));
  return onSnapshot(q, (snapshot) => {
    const budgets = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    callback(budgets);
  });
}

export async function updateBudget(userId, budgetId, data) {
  const budgetRef = doc(db, 'users', userId, 'budgets', budgetId);
  await updateDoc(budgetRef, { ...data, updatedAt: serverTimestamp() });
}

export async function deleteBudget(userId, budgetId) {
  const batch = writeBatch(db);
  batch.delete(doc(db, 'users', userId, 'budgets', budgetId));

  const transactionsSnapshot = await getDocs(query(collection(db, 'users', userId, 'transactions'), where('budgetId', '==', budgetId)));
  transactionsSnapshot.docs.forEach(d => {
    batch.update(d.ref, { budgetId: null, updatedAt: serverTimestamp() });
  });

  await batch.commit();
}

export async function reorderBudgets(userId, budgetIds) {
  const batch = writeBatch(db);
  budgetIds.forEach((budgetId, index) => {
    batch.update(doc(db, 'users', userId, 'budgets', budgetId), { order: index, updatedAt: serverTimestamp() });
  });
  await batch.commit();
}

export async function resetBudget(userId, budgetId, budget) {
  const budgetRef = doc(db, 'users', userId, 'budgets', budgetId);
  if (budget.budgetType === 'accumulating' || budget.budget_type === 'accumulating') {
    const remaining = budget.amount - (budget.spent || 0) + (budget.carriedOver || budget.carried_over || 0);
    await updateDoc(budgetRef, { spent: 0, carriedOver: remaining, lastReset: serverTimestamp(), updatedAt: serverTimestamp() });
  } else {
    await updateDoc(budgetRef, { spent: 0, carriedOver: 0, lastReset: serverTimestamp(), updatedAt: serverTimestamp() });
  }
}

export async function persistBudgetReset(userId, budgetId, resetData) {
  const budgetRef = doc(db, 'users', userId, 'budgets', budgetId);
  await updateDoc(budgetRef, {
    spent: resetData.spent,
    carriedOver: resetData.carriedOver,
    pending_remainder: resetData.pending_remainder,
    lastReset: resetData.lastReset,
    ...(resetData.salaryRef ? { salaryRef: resetData.salaryRef } : {}),
    updatedAt: serverTimestamp(),
  });
}

export async function redistributeRemainder(userId, sourceBudgetId, distributions) {
  const sourceBudgetRef = doc(db, 'users', userId, 'budgets', sourceBudgetId);
  const sourceBudgetDoc = await getDoc(sourceBudgetRef);
  if (!sourceBudgetDoc.exists()) return;

  const sourceData = sourceBudgetDoc.data();
  const totalDistributed = distributions.reduce((sum, d) => sum + d.amount, 0);
  const currentPending = sourceData.pending_remainder || 0;
  const currentSourceCarriedOver = sourceData.carriedOver || 0;

  const budgetAmounts = {};
  for (const dist of distributions) {
    budgetAmounts[dist.budgetId] = (budgetAmounts[dist.budgetId] || 0) + dist.amount;
  }

  const targetRefs = {};
  const targetDatas = {};
  for (const bid of Object.keys(budgetAmounts)) {
    if (bid !== sourceBudgetId) {
      const ref = doc(db, 'users', userId, 'budgets', bid);
      const snap = await getDoc(ref);
      if (snap.exists()) {
        targetRefs[bid] = ref;
        targetDatas[bid] = snap.data();
      }
    }
  }

  const batch = writeBatch(db);
  const selfAmount = budgetAmounts[sourceBudgetId] || 0;

  batch.update(sourceBudgetRef, {
    pending_remainder: Math.max(0, currentPending - totalDistributed),
    carriedOver: currentSourceCarriedOver + selfAmount,
    updatedAt: serverTimestamp(),
  });

  for (const [bid, amount] of Object.entries(budgetAmounts)) {
    if (bid === sourceBudgetId) continue;
    if (!targetRefs[bid]) continue;
    batch.update(targetRefs[bid], {
      carriedOver: (targetDatas[bid].carriedOver || 0) + amount,
      updatedAt: serverTimestamp(),
    });
  }

  await batch.commit();
}

export async function createTransaction(userId, data) {
  const batch = writeBatch(db);
  const transactionsRef = collection(db, 'users', userId, 'transactions');
  const transactionType = data.transactionType || 'expense';

  const transactionData = {
    amount: data.amount,
    transactionType,
    name: data.name || '...',
    // A transfer has no budgetId field at all, so the "without budget" query (budgetId == null) leaves it out.
    ...(transactionType === 'transfer'
      ? { toAccountId: data.toAccountId }
      : { budgetId: data.budgetId || null }),
    accountId: data.accountId,
    date: data.date || new Date().toISOString(),
    ...(data.isSalary ? { isSalary: true } : {}),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  const docRef = doc(transactionsRef);
  batch.set(docRef, transactionData);
  await stageLedgerDeltas(batch, userId, transactionCreateDeltas(transactionData));

  await batch.commit();
  return { id: docRef.id, ...transactionData };
}

export function subscribeToTransactions(userId, callback) {
  const transactionsRef = collection(db, 'users', userId, 'transactions');
  const q = query(transactionsRef, orderBy('date', 'desc'), limit(20));
  return onSnapshot(q, (snapshot) => {
    const transactions = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    callback(transactions);
  });
}

export function subscribeToSalaries(userId, callback) {
  const transactionsRef = collection(db, 'users', userId, 'transactions');
  const q = query(transactionsRef, where('isSalary', '==', true));
  return onSnapshot(q, (snapshot) => {
    callback(snapshot.docs.map(d => ({ id: d.id, ...d.data() })));
  });
}

export function transactionUpdateDeltas(oldData, newData) {
  const accounts = new Map();
  const budgets = new Map();
  const add = (map, id, delta) => {
    if (!id) return;
    const next = (map.get(id) || 0) + delta;
    if (next === 0) map.delete(id);
    else map.set(id, next);
  };
  // sign is -1 to take a transaction off the books and +1 to put it on.
  const book = (tx, sign) => {
    const amount = Number(tx.amount) || 0;
    if (tx.transactionType === 'transfer') {
      add(accounts, tx.accountId, -sign * amount);
      add(accounts, tx.toAccountId, sign * amount);
      return;
    }
    const isExpense = tx.transactionType === 'expense';
    add(accounts, tx.accountId, sign * (isExpense ? -amount : amount));
    add(budgets, tx.budgetId, sign * (isExpense ? amount : -amount));
  };
  book(oldData, -1);
  book(newData, 1);
  return { accounts, budgets };
}

export const transactionCreateDeltas = (tx) => transactionUpdateDeltas({ ...tx, amount: 0 }, tx);
export const transactionDeleteDeltas = (tx) => transactionUpdateDeltas(tx, { ...tx, amount: 0 });

async function stageLedgerDeltas(batch, userId, { accounts, budgets }) {
  const accountEntries = [...accounts];
  const budgetEntries = [...budgets];

  const [accountDocs, budgetDocs] = await Promise.all([
    Promise.all(accountEntries.map(([id]) => getDoc(doc(db, 'users', userId, 'accounts', id)))),
    Promise.all(budgetEntries.map(([id]) => getDoc(doc(db, 'users', userId, 'budgets', id)))),
  ]);

  accountEntries.forEach(([id, delta], i) => {
    const snap = accountDocs[i];
    if (!snap.exists()) return;
    batch.update(doc(db, 'users', userId, 'accounts', id), {
      balance: (snap.data().balance || 0) + delta,
      updatedAt: serverTimestamp(),
    });
  });
  budgetEntries.forEach(([id, delta], i) => {
    const snap = budgetDocs[i];
    if (!snap.exists()) return;
    batch.update(doc(db, 'users', userId, 'budgets', id), {
      spent: (snap.data().spent || 0) + delta,
      updatedAt: serverTimestamp(),
    });
  });
}

export async function updateTransaction(userId, transactionId, oldData, newData) {
  const batch = writeBatch(db);
  await stageLedgerDeltas(batch, userId, transactionUpdateDeltas(oldData, newData));

  const changes = { ...newData, updatedAt: serverTimestamp() };
  const wasTransfer = oldData.transactionType === 'transfer';
  const isTransfer = newData.transactionType === 'transfer';
  if (isTransfer && !wasTransfer) changes.budgetId = deleteField();
  if (wasTransfer && !isTransfer) changes.toAccountId = deleteField();
  batch.update(doc(db, 'users', userId, 'transactions', transactionId), changes);
  await batch.commit();
}

export async function deleteTransaction(userId, transactionId, transaction) {
  const batch = writeBatch(db);
  await stageLedgerDeltas(batch, userId, transactionDeleteDeltas(transaction));
  batch.delete(doc(db, 'users', userId, 'transactions', transactionId));
  await batch.commit();
}

export async function submitContactForm(data) {
  const contactRef = collection(db, 'contact-submissions');
  await addDoc(contactRef, { ...data, createdAt: serverTimestamp(), status: 'new' });
}

const FALLBACK_CAP = 500;
async function paginateClientSide(transactionsRef, options) {
  const { budgetId, showUntagged, filterDate, pageSize = 20, page = 1, searchQuery } = options;
  const constraints = [];
  if (budgetId) constraints.push(where('budgetId', '==', budgetId));
  else if (showUntagged) constraints.push(where('budgetId', '==', null));
  constraints.push(limit(FALLBACK_CAP));

  const snapshot = await getDocs(query(transactionsRef, ...constraints));
  let all = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));

  if (filterDate) {
    const startOfDay = new Date(filterDate);
    startOfDay.setHours(0, 0, 0, 0);
    const startOfNextDay = new Date(startOfDay);
    startOfNextDay.setDate(startOfNextDay.getDate() + 1);
    all = all.filter(tx => {
      const d = tx.date || '';
      return d >= startOfDay.toISOString() && d < startOfNextDay.toISOString();
    });
  }
  const term = (searchQuery || '').trim().toLowerCase();
  if (term) all = all.filter(tx => (tx.name || '').toLowerCase().includes(term));

  all.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

  const start = Math.max(0, (page - 1) * pageSize);
  const pageData = all.slice(start, start + pageSize);
  return {
    transactions: pageData,
    lastCursor: null,
    hasMore: all.length > start + pageSize,
    totalForSearch: all.length,
  };
}

const isMissingIndexError = (error) =>
  error?.code === 'failed-precondition' ||
  /index/i.test(error?.message || '');

export async function getTransactionsPaginated(userId, options = {}) {
  const { budgetId, showUntagged, filterDate, pageSize = 20, cursor, searchQuery } = options;
  const transactionsRef = collection(db, 'users', userId, 'transactions');
  try {
    if (searchQuery && searchQuery.trim()) {
      const constraints = [orderBy('date', 'desc')];
      if (budgetId) constraints.push(where('budgetId', '==', budgetId));
      else if (showUntagged) constraints.push(where('budgetId', '==', null));
      if (filterDate) {
        const startOfDay = new Date(filterDate);
        startOfDay.setHours(0, 0, 0, 0);
        const startOfNextDay = new Date(startOfDay);
        startOfNextDay.setDate(startOfNextDay.getDate() + 1);
        constraints.push(where('date', '>=', startOfDay.toISOString()));
        constraints.push(where('date', '<', startOfNextDay.toISOString()));
      }
      constraints.push(limit(200));

      const snapshot = await getDocs(query(transactionsRef, ...constraints));
      const filtered = snapshot.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .filter(tx => (tx.name || '').toLowerCase().includes(searchQuery.trim().toLowerCase()));

      const pageData = filtered.slice(0, pageSize);
      return {
        transactions: pageData,
        lastCursor: null,
        hasMore: filtered.length > pageSize,
        totalForSearch: filtered.length,
      };
    }

    const constraints = [orderBy('date', 'desc')];
    if (budgetId) constraints.push(where('budgetId', '==', budgetId));
    else if (showUntagged) constraints.push(where('budgetId', '==', null));
    if (filterDate) {
      const startOfDay = new Date(filterDate);
      startOfDay.setHours(0, 0, 0, 0);
      const startOfNextDay = new Date(startOfDay);
      startOfNextDay.setDate(startOfNextDay.getDate() + 1);
      constraints.push(where('date', '>=', startOfDay.toISOString()));
      constraints.push(where('date', '<', startOfNextDay.toISOString()));
    }
    if (cursor) constraints.push(startAfter(cursor));
    constraints.push(limit(pageSize + 1));

    const snapshot = await getDocs(query(transactionsRef, ...constraints));
    const hasMore = snapshot.docs.length > pageSize;
    const docs = snapshot.docs.slice(0, pageSize);

    return {
      transactions: docs.map(d => ({ id: d.id, ...d.data() })),
      lastCursor: docs.length > 0 ? docs[docs.length - 1] : null,
      hasMore,
      totalForSearch: null,
    };
  } catch (error) {
    if ((budgetId || showUntagged) && isMissingIndexError(error)) {
      console.warn('Transactions index missing — using client-side fallback. Deploy firestore.indexes.json for better performance.', error.message);
      return paginateClientSide(transactionsRef, options);
    }
    throw error;
  }
}

export async function getTransactionsCount(userId, options = {}) {
  const { budgetId, showUntagged, filterDate } = options;
  try {
    const transactionsRef = collection(db, 'users', userId, 'transactions');
    const constraints = [];
    if (budgetId) constraints.push(where('budgetId', '==', budgetId));
    else if (showUntagged) constraints.push(where('budgetId', '==', null));
    if (filterDate) {
      const startOfDay = new Date(filterDate);
      startOfDay.setHours(0, 0, 0, 0);
      const startOfNextDay = new Date(startOfDay);
      startOfNextDay.setDate(startOfNextDay.getDate() + 1);
      constraints.push(where('date', '>=', startOfDay.toISOString()));
      constraints.push(where('date', '<', startOfNextDay.toISOString()));
    }

    const countSnapshot = await getCountFromServer(query(transactionsRef, ...constraints));
    return countSnapshot.data().count;
  } catch (error) {
    console.warn('getTransactionsCount failed:', error.message);
    return -1;
  }
}

const connectionsRef = (userId) => collection(db, 'users', userId, 'bankConnections');
const connectionRef = (userId, connectionId) => doc(db, 'users', userId, 'bankConnections', connectionId);
const legacyConnectionRef = (userId) => doc(db, 'users', userId, 'settings', 'bankSync');

export function subscribeToBankConnections(userId, callback) {
  return onSnapshot(connectionsRef(userId), (snapshot) => {
    callback(snapshot.docs.map((d) => ({ id: d.id, ...d.data() })));
  });
}

export async function addBankConnection(userId, data) {
  const created = await addDoc(connectionsRef(userId), {
    ...data,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return created.id;
}

export async function saveBankConnection(userId, connectionId, data) {
  await setDoc(connectionRef(userId, connectionId), { ...data, updatedAt: serverTimestamp() }, { merge: true });
}

export async function removeBankConnection(userId, connectionId) {
  await deleteDoc(connectionRef(userId, connectionId));
}

export async function dismissBankRef(userId, connectionId, bankRef) {
  await setDoc(
    connectionRef(userId, connectionId),
    { dismissedRefs: arrayUnion(bankRef), updatedAt: serverTimestamp() },
    { merge: true }
  );
}

// Grants for read-only AI access (connectors and access keys). The server only ever reads the owner's document.
const aiAccessRef = (userId) => doc(db, 'users', userId, 'settings', 'aiAccess');

export function subscribeToAiAccess(userId, callback) {
  return onSnapshot(
    aiAccessRef(userId),
    (snapshot) => callback((snapshot.exists() && snapshot.data().grants) || {}),
    () => callback({})
  );
}

export async function saveAiGrant(userId, grantId, grant) {
  await setDoc(aiAccessRef(userId), { grants: { [grantId]: grant }, updatedAt: serverTimestamp() }, { merge: true });
}

export async function removeAiGrant(userId, grantId) {
  await updateDoc(aiAccessRef(userId), { [`grants.${grantId}`]: deleteField(), updatedAt: serverTimestamp() });
}

export async function readLegacyBankConnection(userId) {
  const snapshot = await getDoc(legacyConnectionRef(userId));
  return snapshot.exists() ? snapshot.data() : null;
}

export async function dropLegacyBankConnection(userId) {
  await deleteDoc(legacyConnectionRef(userId));
}

async function getOnAccountSince(transactionsRef, accountId, isoDate) {
  try {
    const snapshot = await getDocs(
      query(transactionsRef, where('accountId', '==', accountId), where('date', '>=', isoDate), orderBy('date', 'asc'))
    );
    return snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (error) {
    if (!isMissingIndexError(error)) throw error;
    const snapshot = await getDocs(
      query(transactionsRef, where('date', '>=', isoDate), orderBy('date', 'asc'), limit(FALLBACK_CAP))
    );
    return snapshot.docs.map(d => ({ id: d.id, ...d.data() })).filter(tx => tx.accountId === accountId);
  }
}

export async function getTransactionsSince(userId, accountId, isoDate) {
  const transactionsRef = collection(db, 'users', userId, 'transactions');
  // A bank entry turned into an incoming transfer is booked from another account,
  // but still belongs to this one for the sync, so it is looked up by bankAccountId as well.
  const [onAccount, movedSnapshot] = await Promise.all([
    getOnAccountSince(transactionsRef, accountId, isoDate),
    getDocs(query(transactionsRef, where('bankAccountId', '==', accountId))),
  ]);
  const known = new Set(onAccount.map(tx => tx.id));
  const moved = movedSnapshot.docs
    .map(d => ({ id: d.id, ...d.data() }))
    .filter(tx => !known.has(tx.id) && (tx.date || '') >= isoDate);
  return [...onAccount, ...moved].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

const budgetEffectOf = (type, amount) => (type === 'expense' ? amount : -amount);

export async function applyBankChanges(userId, { accountId, create, update, remove, balance }) {
  const transactionsRef = collection(db, 'users', userId, 'transactions');
  const addDelta = (map, id, delta) => {
    if (!id || !delta) return;
    const next = (map.get(id) || 0) + delta;
    if (next === 0) map.delete(id);
    else map.set(id, next);
  };
  const budgetDeltas = new Map();
  const addBudgetDelta = (budgetId, delta) => addDelta(budgetDeltas, budgetId, delta);
  // The synced account follows the bank balance; for a transfer only the other side needs moving.
  const accountDeltas = new Map();
  const otherSideOf = (transfer) => (
    transfer.toAccountId === accountId
      ? { id: transfer.accountId, sign: -1 }
      : { id: transfer.toAccountId, sign: 1 }
  );
  const isTransfer = (tx) => (tx.transactionType || tx.transaction_type) === 'transfer';

  const batch = writeBatch(db);

  for (const entry of create) {
    batch.set(doc(transactionsRef), {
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
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  for (const { existing, entry } of update) {
    if (isTransfer(existing)) {
      const other = otherSideOf(existing);
      addDelta(accountDeltas, other.id, other.sign * (entry.amount - (Number(existing.amount) || 0)));
      batch.update(doc(db, 'users', userId, 'transactions', existing.id), {
        amount: entry.amount,
        date: entry.date,
        bankRef: entry.bankRef,
        bankStatus: entry.status,
        updatedAt: serverTimestamp(),
      });
      continue;
    }
    const oldType = existing.transactionType || existing.transaction_type || 'expense';
    const oldAmount = Number(existing.amount) || 0;
    addBudgetDelta(
      existing.budgetId !== undefined ? existing.budgetId : existing.budget_id,
      budgetEffectOf(entry.transaction_type, entry.amount) - budgetEffectOf(oldType, oldAmount)
    );
    batch.update(doc(db, 'users', userId, 'transactions', existing.id), {
      amount: entry.amount,
      transactionType: entry.transaction_type,
      date: entry.date,
      bankRef: entry.bankRef,
      bankStatus: entry.status,
      updatedAt: serverTimestamp(),
    });
  }

  for (const existing of remove) {
    if (isTransfer(existing)) {
      const other = otherSideOf(existing);
      addDelta(accountDeltas, other.id, -other.sign * (Number(existing.amount) || 0));
      batch.delete(doc(db, 'users', userId, 'transactions', existing.id));
      continue;
    }
    addBudgetDelta(
      existing.budgetId !== undefined ? existing.budgetId : existing.budget_id,
      -budgetEffectOf(existing.transactionType || existing.transaction_type || 'expense', Number(existing.amount) || 0)
    );
    batch.delete(doc(db, 'users', userId, 'transactions', existing.id));
  }

  if (typeof balance === 'number' && Number.isFinite(balance)) {
    batch.update(doc(db, 'users', userId, 'accounts', accountId), {
      balance,
      updatedAt: serverTimestamp(),
    });
  }

  await batch.commit();

  for (const [otherAccountId, delta] of accountDeltas) {
    const otherRef = doc(db, 'users', userId, 'accounts', otherAccountId);
    const snapshot = await getDoc(otherRef);
    if (!snapshot.exists()) continue;
    await updateDoc(otherRef, {
      balance: (snapshot.data().balance || 0) + delta,
      updatedAt: serverTimestamp(),
    });
  }

  for (const [budgetId, delta] of budgetDeltas) {
    const budgetRef = doc(db, 'users', userId, 'budgets', budgetId);
    const snapshot = await getDoc(budgetRef);
    if (!snapshot.exists()) continue;
    await updateDoc(budgetRef, {
      spent: (snapshot.data().spent || 0) + delta,
      updatedAt: serverTimestamp(),
    });
  }

  return { balance: typeof balance === 'number' && Number.isFinite(balance) ? balance : null };
}

