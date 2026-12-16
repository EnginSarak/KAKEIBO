import { commitWrites, documentName, encodeFields, getDocument, listDocuments } from './ai-access.mjs';

// The few changes an assistant may make, only through a grant the owner allowed to write:
// set or clear a transaction's budget, rename a transaction, delete a wrong bank entry.
// Account balances, budgets themselves and bank connections stay out of reach.

const inputError = (message) => Object.assign(new Error(message), { userFacing: true });
const now = () => ({ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' });
const patch = (path, fields) => ({
  update: { name: documentName(path), fields: encodeFields(fields) },
  updateMask: { fieldPaths: Object.keys(fields) },
  currentDocument: { exists: true },
  updateTransforms: [now()],
});
const increment = (path, field, delta) => ({
  transform: { document: documentName(path), fieldTransforms: [{ fieldPath: field, increment: { doubleValue: delta } }, now()] },
});
const round = (value) => Math.round((Number(value) || 0) * 100) / 100;
const budgetEffect = (tx) => (tx.transactionType === 'expense' ? 1 : -1) * (Number(tx.amount) || 0);

const loadTransaction = async (uid, id) => {
  if (typeof id !== 'string' || !/^[A-Za-z0-9]{1,64}$/.test(id)) throw inputError('transaction_id is missing or malformed');
  const tx = await getDocument(`users/${uid}/transactions/${id}`);
  if (!tx) throw inputError(`No transaction with id ${id}`);
  return tx;
};

const findBudget = (budgets, value) => {
  const wanted = String(value).trim().toLowerCase();
  const exact = budgets.filter((b) => b.id === value || String(b.name || '').trim().toLowerCase() === wanted);
  if (exact.length === 1) return exact[0];
  const names = budgets.map((b) => b.name).filter(Boolean).join(', ');
  if (exact.length > 1) throw inputError(`More than one budget is called "${value}". Use its id.`);
  throw inputError(`No budget called "${value}". Budgets: ${names}`);
};

export const setTransactionBudget = async (uid, args) => {
  const tx = await loadTransaction(uid, args.transaction_id);
  if (tx.transactionType === 'transfer') throw inputError('Transfers have no budget.');
  const budgets = await listDocuments(`users/${uid}/budgets`);
  const clear = String(args.budget || '').trim().toLowerCase() === 'none';
  const target = clear ? null : findBudget(budgets, args.budget || '');
  const oldId = tx.budgetId || null;
  const newId = target ? target.id : null;
  const writes = [patch(`users/${uid}/transactions/${tx.id}`, { budgetId: newId, needsReview: false })];
  if (oldId !== newId) {
    const effect = budgetEffect(tx);
    if (oldId && budgets.some((b) => b.id === oldId)) writes.push(increment(`users/${uid}/budgets/${oldId}`, 'spent', -effect));
    if (newId) writes.push(increment(`users/${uid}/budgets/${newId}`, 'spent', effect));
  }
  await commitWrites(writes);
  return {
    done: true,
    transaction: { id: tx.id, name: tx.name || null, amount: round(tx.amount), type: tx.transactionType },
    budget_before: (budgets.find((b) => b.id === oldId) || {}).name || null,
    budget_now: target ? target.name : null,
  };
};

export const renameTransaction = async (uid, args) => {
  const tx = await loadTransaction(uid, args.transaction_id);
  const name = String(args.name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!name) throw inputError('name must not be empty');
  await commitWrites([patch(`users/${uid}/transactions/${tx.id}`, { name, needsReview: false })]);
  return { done: true, transaction: { id: tx.id, name_before: tx.name || null, name_now: name } };
};

export const deleteBankTransaction = async (uid, args) => {
  const tx = await loadTransaction(uid, args.transaction_id);
  if (tx.source !== 'bank') throw inputError('Only entries that came from the bank can be deleted this way.');
  const connections = await listDocuments(`users/${uid}/bankConnections`);
  const synced = new Set(connections.map((c) => c.accountId).filter(Boolean));
  const bankAccount = tx.bankAccountId || tx.accountId;
  const writes = [{ delete: documentName(`users/${uid}/transactions/${tx.id}`) }];

  if (tx.transactionType === 'transfer') {
    // The bank's own account keeps the bank balance; the other side gives the money back.
    const other = tx.toAccountId === bankAccount ? { id: tx.accountId, sign: 1 } : { id: tx.toAccountId, sign: -1 };
    if (other.id && !synced.has(other.id) && (await getDocument(`users/${uid}/accounts/${other.id}`))) {
      writes.push(increment(`users/${uid}/accounts/${other.id}`, 'balance', other.sign * (Number(tx.amount) || 0)));
    }
  } else if (tx.budgetId && (await getDocument(`users/${uid}/budgets/${tx.budgetId}`))) {
    writes.push(increment(`users/${uid}/budgets/${tx.budgetId}`, 'spent', -budgetEffect(tx)));
  }

  // Remember it, so the next sync does not bring it back.
  const owner = connections.find((c) => c.accountId === bankAccount);
  if (owner && tx.bankRef) {
    writes.push({
      transform: {
        document: documentName(`users/${uid}/bankConnections/${owner.id}`),
        fieldTransforms: [{ fieldPath: 'dismissedRefs', appendMissingElements: { values: [{ stringValue: tx.bankRef }] } }, now()],
      },
    });
  }
  await commitWrites(writes);
  return { done: true, deleted: { id: tx.id, name: tx.name || null, amount: round(tx.amount), type: tx.transactionType } };
};

const idField = { type: 'string', description: 'The id from list_transactions' };

export const WRITE_TOOLS = [
  {
    name: 'set_transaction_budget',
    title: 'Assign a budget',
    description: 'Assigns a transaction to a budget (by name or id), or removes its budget with "none". The budget\'s remaining amount follows. Account balances do not change.',
    inputSchema: { type: 'object', properties: { transaction_id: idField, budget: { type: 'string', description: 'Budget name or id, or "none"' } }, required: ['transaction_id', 'budget'], additionalProperties: false },
    annotations: { title: 'Assign a budget', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'rename_transaction',
    title: 'Rename a transaction',
    description: 'Gives a transaction a new name.',
    inputSchema: { type: 'object', properties: { transaction_id: idField, name: { type: 'string', maxLength: 80 } }, required: ['transaction_id', 'name'], additionalProperties: false },
    annotations: { title: 'Rename a transaction', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'delete_bank_transaction',
    title: 'Delete a wrong bank entry',
    description: 'Deletes an entry that came from bank sync and does not exist at the bank, and keeps the next sync from bringing it back. The synced account keeps the balance the bank reports. Ask the owner before using it.',
    inputSchema: { type: 'object', properties: { transaction_id: idField }, required: ['transaction_id'], additionalProperties: false },
    annotations: { title: 'Delete a wrong bank entry', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
];

export const callWriteTool = (name, args, uid) => {
  switch (name) {
    case 'set_transaction_budget':
      return setTransactionBudget(uid, args);
    case 'rename_transaction':
      return renameTransaction(uid, args);
    case 'delete_bank_transaction':
      return deleteBankTransaction(uid, args);
    default:
      throw inputError(`Unknown tool ${name}`);
  }
};
