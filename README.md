# Event Tracker — Event Management & Budget Tracking System

Full-stack app for planning events, allocating budgets to activities, and tracking expenses, payments, vendors, tasks, team and documents — with server-enforced roles, live financial alerts, exports, and an offline-first client.

## Quick start

Requires **Node 22.5+** (uses the built-in `node:sqlite`).

```powershell
npm run setup     # installs server + client dependencies
npm run build     # builds the client into client/dist
npm start         # serves API + UI on http://localhost:4000
```

Development (hot reload; Vite proxies `/api` to port 4000):

```powershell
npm run dev:server
npm run dev:client
```

Demo data (server must be running): `node server/scripts/seed.mjs`
Creates a demo wedding with activities, expenses, payments, tasks and a team member.
Demo logins: `demo.admin@example.com` (Admin/Owner) and `riya.member@example.com` (Team Member). The password is defined in `server/scripts/seed.mjs`. These are local demo accounts only.

Tests: `cd server && npm test` (44 API-level tests).

## Configuration (environment variables)

| Variable | Purpose |
|---|---|
| `PORT` | HTTP port (default 4000) |
| `JWT_SECRET` | Token signing secret (auto-generated into `server/data/.jwt-secret` if unset) |
| `DATA_DIR`, `DB_FILE`, `UPLOAD_DIR` | Storage locations |
| `APP_URL` | Base URL used in invite/notification emails |
| `SMTP_HOST/PORT/USER/PASS/FROM` | Real email delivery. If unset, emails are written to `server/data/outbox.log` |
| `GOOGLE_CLIENT_ID/SECRET/REDIRECT_URI` | Optional Google Drive backup |

## Architecture

- **Server** (`server/src`): Express 4, `node:sqlite` (WAL, foreign keys), Zod validation, JWT access token + rotating httpOnly refresh cookie, helmet, rate limits.
  - Money is stored as integer minor units and exposed as decimals.
  - `finance.js` derives every figure (expenses, paid, outstanding, status, alerts, readiness) from expenses, payments and allocations — nothing is stored twice.
  - Writes use `BEGIN IMMEDIATE` transactions, optimistic `version` checks (409 `VERSION_CONFLICT`) and idempotency keys.
  - RBAC is enforced in route middleware and response shaping (`core.js`, `shape.js`); members never receive figures they may not see.
- **Client** (`client/src`): React 18 + Vite, HashRouter, recharts, hand-written CSS with light/dark themes. IndexedDB cache, outbox of queued writes, form drafts, service worker for the app shell.

### Deviations from the TRD's recommended stack
Plain JavaScript instead of TypeScript, SQLite instead of PostgreSQL/Prisma, Express (no NestJS), custom CSS instead of MUI. Chosen so the project runs with zero external services.

## Feature map

| TRD area | Where |
|---|---|
| RBAC, auth, sessions | `routes/auth.js`, `core.js`, `shape.js` |
| Event creation, 12 templates, lifecycle, clone, settlement, close | `templates.js`, `routes/events.js` |
| Dashboard, utilization bands, charts, readiness, alerts | `finance.js`, `pages/Dashboard.jsx` |
| Activities, allocation engine, transfers, history, simulator | `budget.js`, `routes/activities.js`, `pages/Budget.jsx` |
| Expenses vs payments, refunds, duplicates, approvals, multi-currency | `routes/expenses.js`, `finance.js` |
| Vendors, tasks/checklists, team/invites | `routes/vendors.js`, `tasks.js`, `team.js` |
| Notifications, reminders, scheduler | `scheduler.js`, `routes/misc.js` |
| Analytics and insights | `analytics.js`, `pages/Analytics.jsx` |
| Documents (PDF/JPG/PNG, magic-byte checked) | `routes/docs.js` |
| Export: Excel (12 sheets), CSV, PDF | `export.js`, `routes/reports.js` |
| Offline sync, backup/restore, account export/delete, audit log | `client/src/offline.js`, `routes/misc.js` |

## Not done / limitations (please read)

- **Google Drive backup** is implemented but untested (needs OAuth credentials).
- **Email** only logs to `outbox.log` unless SMTP is configured; SMTP delivery is untested.
- **Not implemented:** WhatsApp/push notifications, OCR for receipts, Google sign-in.
- **Offline conflict handling is basic:** queued writes replay on reconnect; rejected or conflicting ones are surfaced for the user to discard.
- **Testing:** backend has 44 automated tests. There are no automated frontend or end-to-end tests; the UI was checked manually in a browser (main pages render; not every flow, the member view, mobile layout or offline queue were exercised exhaustively).
