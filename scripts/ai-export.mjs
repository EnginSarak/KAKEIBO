#!/usr/bin/env node
// Saves a read-only copy of the Kakeibo data into a folder, for assistants and agents that work with files.
//
//   KAKEIBO_KEY=kkb_... node scripts/ai-export.mjs ~/Finanzen/Kakeibo
//
// The key comes from Settings → AI access → Access keys (owner only). Needs Node 18 or newer.
// Writes three files into the folder, replacing the previous copy:
//   kakeibo.json       everything: accounts, budgets, bank connections and every transaction
//   transaktionen.csv  one line per transaction
//   uebersicht.md      balances, budgets and the last three months at a glance
// Run it on a schedule (cron, launchd, Task Scheduler) to keep the folder current.

import { mkdir, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const endpoint = process.env.KAKEIBO_MCP_URL || 'https://kakeibo.enginsarak.com/api/mcp';
const key = (process.env.KAKEIBO_KEY || '').trim();
const target = path.resolve((process.argv[2] || './kakeibo').replace(/^~(?=$|[/\\])/, os.homedir()));

let nextId = 1;
const callTool = async (name, args = {}) => {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } }),
  });
  if (response.status === 401) throw new Error('The key was refused. It may have been revoked or mistyped.');
  if (!response.ok) throw new Error(`Kakeibo answered with ${response.status}`);
  const message = await response.json();
  if (message.error) throw new Error(message.error.message);
  const text = (message.result && message.result.content && message.result.content[0] && message.result.content[0].text) || '';
  if (message.result && message.result.isError) throw new Error(text || 'The tool failed');
  return JSON.parse(text);
};

const money = (value, currency) => `${(Number(value) || 0).toFixed(2)} ${currency}`;
const cell = (value) => {
  const text = value === undefined || value === null ? '' : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
const pipe = (value) => String(value === undefined || value === null ? '' : value).replace(/\|/g, '\\|');

const COLUMNS = ['day', 'date', 'type', 'amount', 'name', 'account', 'to_account', 'budget', 'salary', 'pending', 'from_bank', 'needs_review', 'id'];
const toCsv = (transactions) =>
  [COLUMNS.join(','), ...transactions.map((tx) => COLUMNS.map((column) => cell(tx[column])).join(','))].join('\n') + '\n';

const toMarkdown = (overview, exported) => {
  const c = overview.currency;
  const lines = [
    `# Kakeibo – Stand ${overview.today}`,
    '',
    `Gesamtguthaben: **${money(overview.total_balance, c)}**`,
    '',
    '## Konten',
    '',
    '| Konto | Kontostand | Bank-Sync |',
    '|---|---:|---|',
    ...overview.accounts.map((account) => `| ${pipe(account.name)} | ${money(account.balance, c)} | ${
      account.bank_sync ? `${pipe(account.bank_sync.bank || 'ja')}, zuletzt ${pipe(account.bank_sync.last_sync || '–')}` : '–'
    } |`),
  ];
  const budgetTable = (title, budgets) => {
    if (!budgets.length) return;
    lines.push('', `## ${title}`, '', '| Budget | Intervall | Betrag | Ausgegeben | Übrig |', '|---|---|---:|---:|---:|');
    for (const budget of budgets) {
      lines.push(`| ${pipe(budget.name)} | ${pipe(budget.interval || '–')} | ${money(budget.amount, c)} | ${money(budget.spent, c)} | ${money(budget.remaining, c)} |`);
    }
  };
  budgetTable('Ausgabe-Budgets', overview.budgets.expense);
  budgetTable('Aufbauende Budgets', overview.budgets.accumulating);
  lines.push('', '## Letzte Monate', '', '| Monat | Einnahmen | Ausgaben | Saldo | Ohne Budget |', '|---|---:|---:|---:|---:|');
  for (const month of overview.months) {
    lines.push(`| ${month.month} | ${money(month.income, c)} | ${money(month.expense, c)} | ${money(month.net, c)} | ${month.expenses_without_budget} |`);
  }
  lines.push(
    '',
    `Transaktionen insgesamt: ${exported.transactions.length}${exported.transactions_truncated ? ' (gekürzt)' : ''}.`,
    `Noch nicht zugeordnet: ${overview.waiting_for_review}.`,
    '',
    'Umbuchungen zwischen eigenen Konten zählen weder als Einnahme noch als Ausgabe.',
    `Exportiert am ${exported.exported_at}.`,
    ''
  );
  return lines.join('\n');
};

const writeAtomically = async (file, content) => {
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, content, 'utf8');
  await rename(temporary, file);
};

const main = async () => {
  if (!key) {
    console.error('KAKEIBO_KEY is not set. Create a key in Settings → AI access → Access keys.');
    process.exitCode = 1;
    return;
  }
  const [exported, overview] = await Promise.all([callTool('export_all'), callTool('get_overview')]);
  await mkdir(target, { recursive: true });
  await writeAtomically(path.join(target, 'kakeibo.json'), `${JSON.stringify(exported, null, 2)}\n`);
  await writeAtomically(path.join(target, 'transaktionen.csv'), toCsv(exported.transactions));
  await writeAtomically(path.join(target, 'uebersicht.md'), toMarkdown(overview, exported));
  console.log(`Saved ${exported.transactions.length} transactions to ${target}`);
};

main().catch((error) => {
  console.error(`Export failed: ${error.message}`);
  process.exitCode = 1;
});
