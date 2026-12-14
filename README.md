<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="frontend/public/kakeibo-logo-dark.svg"/>
  <source media="(prefers-color-scheme: light)" srcset="frontend/public/kakeibo-logo-light.svg"/>
  <img src="frontend/public/kakeibo-logo-light.svg" alt="KAKEIBO" height="48"/>
</picture>

# KAKEIBO

**Version 1.4.0**

*A personal budgeting app inspired by the Japanese Kakeibo method,<br/>for dividing your money up before you spend it*

*Built by [Engin Sarak](https://github.com/EnginSarak)*

![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white)
![Firebase](https://img.shields.io/badge/Firebase-Auth%20%2B%20Firestore-FFCA28?logo=firebase&logoColor=black)
![Tailwind](https://img.shields.io/badge/Tailwind-3-06B6D4?logo=tailwindcss&logoColor=white)
![Vercel](https://img.shields.io/badge/Deployed%20on-Vercel-000000?logo=vercel&logoColor=white)
![Version](https://img.shields.io/badge/version-1.4.0-4C8EDA)
![Status](https://img.shields.io/badge/status-Active-brightgreen)

**[kakeibo.enginsarak.com](https://kakeibo.enginsarak.com)**

</div>

---

## Table of Contents

- [Overview](#overview)
- [Features](#features)
  - [Dashboard](#dashboard)
  - [Accounts](#accounts)
  - [Budgets](#budgets)
  - [Intervals and Resets](#intervals-and-resets)
  - [Payday](#payday)
  - [Transactions](#transactions)
  - [Transfers](#transfers)
  - [Untagged Transactions](#untagged-transactions)
  - [Transaction History](#transaction-history)
  - [Adjusting a Budget Directly](#adjusting-a-budget-directly)
  - [Languages and Currencies](#languages-and-currencies)
  - [Demo Mode](#demo-mode)
  - [Theming](#theming)
  - [Built for Phones](#built-for-phones)
- [Account and Data](#account-and-data)
- [Setup](#setup)
- [Changelog](#changelog)

---

## Overview

KAKEIBO is a personal budgeting app. Your bank balance tells you how much money is there. It does not tell you how much of that is already spoken for. KAKEIBO splits the money into budgets first, so the number you look at is the one you can actually spend.

It is built for daily use on a phone and covers:

- Keeping track of several accounts and their combined balance
- Splitting that money into budgets for the things you spend on
- Separating costs that come round every month from savings that build up over time
- Recording income and expenses and assigning them to a budget
- Seeing what is left in each budget before you spend, not after
- Searching and filtering the full history of what you spent and when
- Working in five languages and five currencies

---

## Features

### Dashboard

The dashboard is the first screen after login and holds everything on one page.

**Total Balance**
A card at the top showing the combined balance of all your accounts, with the number counting up as it loads. Below it sits the number of accounts and the total currently tied up in budgets, so you can see at a glance how much of your money is already assigned. Tapping the card opens your transactions.

**Budget Lists**
Two sections, one for each budget type, each with its own running total. Every budget is a card showing its name, a colored avatar with its initials, the amount still left, and a progress bar. The bar shifts color as an expense budget empties, and the remaining amount turns red once a budget goes negative.

**Recent Transactions**
The last five entries, newest first. Tapping one opens it for editing, and the arrow next to the heading opens the full history.

**Edit Mode**
The pencil icon in the header switches the dashboard into edit mode. Budget cards can then be dragged into a different order, and tapping one opens it for editing instead of opening its transactions.

**Add Button**
The floating button in the bottom right opens a new transaction. If you have not created an account yet, it opens the account form first.

---

### Accounts

An account has a name, a starting balance and a color. You can create as many as you like, for example one for a current account and one for savings. The total balance on the dashboard is the sum of all of them, and every transaction is booked against one specific account.

Deleting an account also deletes the budgets and transactions belonging to it, including transfers to or from it, so the app asks for confirmation first.

---

### Budgets

A budget is a pot of money set aside for one purpose. It has a name, an amount, a color and an interval. There are two kinds, and they behave differently on purpose:

| Type | What it is for | What happens each interval |
|---|---|---|
| **Expense budget** | Costs that come round again, such as rent, groceries or your phone bill | Starts over at the full amount |
| **Accumulating budget** | Things you save up for, such as a holiday, a car or a reserve | The amount is added on top of what is already there |

Each budget card shows what is left rather than what has been spent, since that is the number you need before deciding whether you can afford something. For expense budgets the progress bar shows how much of the budget is still available and changes color as it runs down. For accumulating budgets it shows how the pot is filling up.

Budgets can be reordered by dragging them in edit mode, so the ones you check most often sit at the top.

---

### Intervals and Resets

Every budget runs on an interval, set when you create it along with a start date: daily, weekly, monthly, on payday, quarterly, yearly, or none for a one-time budget that never resets.

When an interval passes, the app handles it by itself the next time you open it, including several intervals at once if you have not opened the app for a while. An expense budget starts over at its full amount. An accumulating budget adds its amount again, so a monthly saving of 100 stands at 300 after three months, minus whatever you took out of it.

Picking "None" or "On payday" turns off the start date field, since neither of them follows the calendar.

Changing the interval of an existing budget only affects what comes next. The new interval counts from the moment you save, so time that passed under the old one is not filled in again and earlier periods stay as they were.

---

### Payday

A budget set to "On payday" ignores the calendar and starts its next period when your salary comes in, whether that is on the 30th, the 31st or a day early because the 31st falls on a weekend. Weekly, monthly and all other budgets keep running on their own dates and are not touched by a salary.

An income becomes your salary with the "Salary" switch in the transaction form, which only shows up for income. As soon as it is saved, every payday budget is filled once:

- An expense budget starts over at its full amount, and what was left goes to the remainder you can redistribute.
- An accumulating budget adds its amount once.

A salary only counts if it came in after the budget was last filled. Marking an older income as salary later on changes nothing, and a salary the bank first only sets aside and books a few days later fills the budgets once, not twice. A salary that arrived before you switched a budget to "On payday" still counts as long as the budget has not been filled since, so it makes no difference whether you mark the salary or switch the budget first.

---

### Transactions

A transaction is a single expense or income entry. It carries:

- **Type**: expense, income or [transfer](#transfers), chosen with a toggle at the top
- **Amount**, typed in naturally with the currency formatting applied as you type
- **Name**, a short description
- **Account**, which account the money moves through
- **Budget**, optional, which budget it counts against
- **Salary**, a switch shown for income, which marks it as your pay for budgets that start over on [payday](#payday)
- **Date**

Assigning a transaction to a budget is what makes it count. An expense reduces what is left in that budget, and an income adds to it. Because income is not capped, a budget can end up holding more than its own amount, which is what you want when money comes back in.

---

### Transfers

Moving money from one of your accounts to another, say from the current account to savings, is a transfer. Pick "Transfer" in the transaction form, enter the amount and choose which account it comes from and which it goes to. One entry takes the amount off the first account and puts it on the second, so there is no need for an expense on one side and a matching income on the other.

A transfer does not touch any budget and leaves the total balance as it is, since the money stays yours. In the history it shows both accounts with an arrow between them and the amount without a sign. It does not appear under "Without budget", because there is nothing to assign.

Editing a transfer moves the money back and books it again with the new amount or accounts, and deleting it reverses it on both sides. An existing entry can be switched between expense, income and transfer at any time.

This also works for entries that came in through Bank Sync, such as money you sent from your current account to your own savings. The account the bank reported the entry for stays fixed on its side of the transfer, and you only pick the other account. That account keeps following the bank balance, the other one is moved by the amount, and later syncs still recognise the entry, including when the bank books a pending payment.

---

### Untagged Transactions

A transaction does not need a budget. If you leave it unassigned, it still shows up in the history and can be filtered out on its own with the "Without budget" filter, so it stays visible until you decide where it belongs. Nothing disappears just because you were in a hurry when you entered it.

---

### Transaction History

The full list, newest first, grouped by day with a heading giving the weekday and date. It loads in pages rather than all at once, with controls at the bottom to move through them.

Three ways to narrow it down, which can be combined:

- **Search** by name, filtering as you type
- **Filter by date** with a calendar picker
- **Without budget** to see only the entries you have not assigned yet

A button clears all active filters at once. Tapping a budget on the dashboard opens the same list already filtered to that budget, so you can see exactly what went through it.

---

### Adjusting a Budget Directly

Opening a budget for editing shows a "Current standing" field alongside the budget amount. Typing a new number there sets what is left in that budget straight away, without creating a transaction and without touching any account balance. It is there for correcting a budget that has drifted out of line with reality, rather than booking a fake expense to make the numbers match.

---

### Languages and Currencies

The app is fully translated into five languages: German, English, Spanish, French and Italian. On first visit it picks the one matching your browser, and it can be changed at any time in the settings.

Five currencies are supported, each formatted the way it is actually written rather than just swapping the symbol:

| Currency | Example |
|---|---|
| Euro | `1.234,56 €` |
| US Dollar | `$1,234.56` |
| Swiss Franc | `1'234.56 CHF` |
| British Pound | `£1,234.56` |
| Japanese Yen | `¥1,235` |

Thousand separators, decimal separators and the position of the symbol follow the currency, and the yen is handled without decimals.

---

### Demo Mode

The app can be tried without signing up. Demo data lives only in your own browser and is never sent anywhere, so nothing needs to be deleted afterwards. It is limited to ten transactions, which is enough to see how budgets and tagging work. Leaving demo mode clears the local data.

---

### Theming

The app follows your device setting by default and switches to dark mode when your phone does. A switch in the settings overrides it and keeps light or dark permanently. The choice is remembered.

---

### Built for Phones

The interface is built for one hand on a phone screen, with the add button in reach of your thumb and everything on a single scrolling page. Opening it on a desktop browser shows a short notice pointing you to your phone instead of a stretched layout.

---

## Account and Data

Signing up takes an email address and a password. The address has to be confirmed before the account can be used: the app sends a link, and the page updates on its own once you have clicked it. A forgotten password can be reset by email.

The settings let you change your display name, email address and password, with the current password required for the last two. An account can be deleted permanently, which needs the word "delete" typed out in your language as confirmation.

Data belonging to an account is stored per user and is only readable by that user. Demo data never leaves the browser it was entered in.


---

## Changelog

### 1.4.0 (2026-12-14)

#### Changed
- Bank Sync runs on the server and once a day by itself, early in the morning, even when the
  app is closed. Payments the bank books a day late, pending entries that get booked or
  dropped and the balance all catch up without opening the app or tapping anything.

---

### 1.3.3 (2026-12-06)

#### Fixed
- Connecting a bank that hands over to its own app, such as Trade Republic, ended with
  "The connection has expired". The approval travelled back in a cookie, and the phone
  opened the return in a different window than the one that started it, so the cookie
  was missing. The approval now comes back in the return address itself.
- Bank errors now say which step failed and the reason the bank gave, instead of the
  same general message for everything.

---

### 1.3.2 (2026-12-06)

#### Fixed
- After approving a new bank in its own app, you came back to the settings but the bank
  never showed up. The step that saves the connection on the way back had gone missing
  when more than one bank became possible, and is back.

---

### 1.3.1 (2026-12-06)

#### Fixed
- Connecting a second bank such as Trade Republic failed straight away. The app asked
  every bank for 179 days of access and the sign-in method set up for the first bank,
  which a bank with shorter limits refuses. Each bank is now asked within its own limits,
  and a failed connection shows the reason the bank gave.

---

### 1.3.0 (2026-12-04)

#### Added
- Transfers between your own accounts. One entry takes the amount off one account and puts
  it on the other, instead of booking an expense and a matching income by hand.
- Entries from Bank Sync can be turned into a transfer, so a payment to your own account
  that the bank picked up lands on the right account.

---

### 1.2.0 (2026-10-30)

#### Added
- Budgets can start over when your salary comes in instead of on a fixed date. Mark an
  income as salary and every budget set to "On payday" is filled once for it, while weekly,
  monthly and other budgets keep their own dates.

#### Fixed
- Changing a budget's interval counted the time already passed under the old interval and
  could fill the budget several times at once. The new interval now starts when it is saved.

---

### 1.1.1 (2026-10-03)

#### Fixed
- An entry a bank sends without any date was dropped on the way in, which hid a real
  payment. Those entries are taken over and dated the day they turn up, and anything a
  sync cannot read is now counted and reported instead of passing unnoticed.

---

### 1.1.0 (2026-09-26)

#### Added
- Bank Sync, in beta and switched on for a small number of accounts. Transactions and account balance is taken from the bank on every sync.

---

### 1.0.1 (2026-09-23)

#### Fixed
- Minor bug fixes.

---

<div align="center">

*Built by [Engin Sarak](https://github.com/EnginSarak)*

</div>
