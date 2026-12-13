# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev      # Start dev server (localhost:3000)
npm run build    # Production build
```

No test suite configured. `npm run lint` is declared in `package.json` but **does not work**: there is no `.eslintrc`, so `next lint` drops into its interactive setup wizard and hangs. Use `npm run build` to catch errors.

## Stack

- **Next.js 14** (App Router) with `.jsx` files throughout (no TypeScript)
- **Tailwind CSS** with `darkMode: 'class'` — dark mode toggled via `document.documentElement.classList`
- **Supabase** (`@supabase/supabase-js`) for auth — client initialized in `lib/supabase.js`
- **Lucide React** for icons
- Path alias `@/` maps to the project root

Most of the UI is styled by hand in `app/globals.css` (CSS custom properties + semantic class names like `.card`, `.row`, `.kpi`), not by Tailwind utilities. Tailwind is still in the pipeline and `darkMode: 'class'` drives the theme, but new UI should follow the existing CSS conventions rather than adding utility soup.

## Architecture

### Auth flow
- `app/login/page.jsx` and `app/signup/page.jsx` are public pages. Sign-up is open for now (a few testers use the app); the owner plans to close it later by disabling sign-ups in Supabase Auth and removing the signup page/route.
- Login/signup call internal Next.js API routes (`app/api/auth/login/route.js`, `app/api/auth/signup/route.js`) which call Supabase server-side to avoid browser CORS issues. Both routes use `createServerSupabase()` from `lib/supabase.js` (a non-session-persisting client); the browser uses the `supabase` singleton from the same file. `lib/supabase.js` throws at import if the env vars are missing.
- The auth forms use **uncontrolled inputs read via `FormData` on submit** — not React state. Browser autofill / password managers often fill fields without firing React's `onChange`, which left state empty and broke login. Keep it that way.
- Functions run in `gru1` (São Paulo, set in `vercel.json`), next to the Supabase project in `sa-east-1`.
- API routes return `access_token` + `refresh_token`; client calls `supabase.auth.setSession()` to persist session in localStorage
- `components/AuthGuard.jsx` wraps protected pages — checks session on mount and listens to `onAuthStateChange`; redirects to `/login` if unauthenticated
- `app/page.jsx` (dashboard) is wrapped in `<AuthGuard>`
- If `getUser()` comes back without a user, `FinanceTracker` signs out locally and redirects to `/login` instead of rendering an empty dashboard — a stale session used to render the whole app with no `userId`, so every write failed silently.
- `app/api/auth/login/route.js` keeps an **in-memory brute-force limiter** (10 failed attempts per IP per 15 min). It is per serverless instance, so it is best-effort on top of Supabase's own limit.

### Security headers
`next.config.mjs` sets CSP, `X-Frame-Options`, HSTS, `Referrer-Policy`, `Permissions-Policy` and `nosniff` on every route. Notes before editing the CSP:
- `'unsafe-inline'` is required for both script and style — the app uses `style={{…}}` everywhere and `app/layout.jsx` injects an inline theme script.
- `'unsafe-eval'` is **dev only** (React Refresh needs it); production must stay without it.
- Google Fonts needs `fonts.googleapis.com` in `style-src` and `fonts.gstatic.com` in `font-src`, otherwise the site silently falls back to a system font.

### Data layer
All financial data is persisted in **Supabase Postgres**, scoped per user via a `user_id` column on every table. `lib/db.js` is the single data-access module — `FinanceTracker` imports it as `import * as db from '@/lib/db'`. Tables: `income_history`, `expenses`, `extras`, `recurring`, `disabled_recurring`, `paid_recurring`, `goals`, `budgets`, `emergency_reserve`, `savings_withdrawals`, `savings_audit`, `user_cards`.

- `db.loadAllData(userId)` runs all reads in parallel and rebuilds the in-memory client shape (below). On mount `FinanceTracker` calls `supabase.auth.getUser()` then `db.loadAllData(user.id)`; `userIdRef` holds the id for subsequent writes.
- Mutations are **per-operation** writes (`insertExpense`, `deleteRecurring`, `upsertGoal`, etc.) — local React state is updated alongside the DB call, not derived from a refetch.
- DB rows are `snake_case`; `lib/db.js` has `rowToExpense`/`rowToExtra`/`rowToRecurring` mappers that convert to the `camelCase` client shape and omit null/false optional fields.
- `db.replaceAllData(userId, data)` backs the JSON import/restore feature: it wipes the user's rows (deleting `disabled_recurring`, `paid_recurring` and `recurring` first due to the FK) and re-inserts everything, regenerating `recurring` UUIDs and remapping `disabledRecurring` references via `idMap`.
- `supabase/schema.sql` is a **stale snapshot** — it predates `paid_recurring`, `savings_withdrawals` and `savings_audit`, which exist in the live database. Treat `lib/db.js` as the source of truth for the schema, not this file.

The in-memory client shape (what `loadAllData` returns and `FinanceTracker` holds in `data`):

```js
{
  monthlyData: { 'YYYY-MM': { expenses: [], extras: [] } },
  recurring: [],         // fixed monthly expenses
  goal: null,            // single savings goal, or null
  withdrawals: [],       // savings withdrawals (soft-deleted ones included)
  savingsAudit: [],      // append-only trail for withdrawals, read-only
  disabledRecurring: {}, // recurring items skipped per month
  paidRecurring: {},     // recurring items marked paid per month
  budgets: {},           // spending cap by category
  reserve: null,         // emergency reserve, or null
  cards: [],             // selected card IDs from DEFAULT_CARDS
  incomeHistory: [],     // [{ startMonth, amount }] sorted ascending
}
```

**Savings goal.** `goal` is `{ totalAmount, startMonth, months, currentAmount }`. `currentAmount` is entered by hand — it is *not* derived from monthly leftovers (it was until Jul/2026). `computeGoalProgress` subtracts the withdrawals dated up to the viewed month: `saved = currentAmount − Σ active withdrawals`. In the DB the column is still named `initial_amount` (legacy); `lib/db.js` maps it to `currentAmount` on both read and write.

**Withdrawal audit trail.** `savings_withdrawals` has **no DELETE policy** — deleting means setting `deleted_at`, so the row survives. A `SECURITY DEFINER` trigger writes every insert/update/soft-delete into `savings_audit`, which the client can only `select`. Never bypass this by adding a delete policy or writing to `savings_audit` from the app.

`lib/helpers.js` contains pure functions over this shape (`getApplicableIncome`, `getInstallmentInfo`, formatting). `migrateData` + `STORAGE_KEY` (`controle-financeiro-v3`) survive only to parse **legacy localStorage exports** during import (incl. the old `mainIncome` → `incomeHistory` migration) — localStorage is no longer a live data store. `lib/constants.js` holds `CATEGORIES`, `DEFAULT_CARDS`, `CUSTOM_EMOJIS`, and the storage/theme keys.

### Main component and the module split
`components/FinanceTracker.jsx` owns **all** state, data loading and every mutation handler. It renders the app shell (sidebar nav, topbar with month navigation, profile menu, modals) and delegates the page body to one module per nav entry.

The modules in `components/modules/` are **presentational**. They receive a single `ctx` prop — an object assembled near the bottom of `FinanceTracker` holding the derived data (`summary`, `goalInfo`, `debts`, `planning`, `chartData`, `pendingRecurring`, …) plus the callbacks (`openModal`, `togglePaidRecurring`, `askConfirm`, `go`, …). **Anything a module needs must be added to `ctx` first** — modules never import `lib/db` or hold app state.

| Nav id | Module |
| --- | --- |
| `dashboard` | `DashboardModule.jsx` |
| `transacoes` | `TransacoesModule.jsx` |
| `fixas` | `FixasModule.jsx` |
| `dividas` / `metas` | `DividasMetasModule.jsx` (two named exports) |
| `planejamento` / `relatorios` | `PlanejamentoRelatoriosModule.jsx` (two named exports) |
| `categorias` / `configuracoes` | `CategoriasConfigModule.jsx` (two named exports) |

`Modal.jsx` handles every entry form via a `type` prop: `income`, `expense`, `extra`, `goal`, `recurring`, `budget`, `reserve`, `withdrawal`. `CardsModal.jsx` and `IncomeHistoryModal.jsx` are standalone. Presentational pieces: `KpiCard`, `ProgressRing`, `DonutChart`, `AreaChart`, `BarChart`, `CategoryIcon`, `CreditCardArt` (with the `CreditCardMini` export used in expense rows), `BankLogo`, `EmptyState`, `DashboardSkeleton`.

User feedback uses in-app components instead of native `alert`/`confirm`: `Toast.jsx` (transient messages — `addToast(message, type)` where `type` is `'error'` default or `'success'`) and `ConfirmDialog.jsx` (promise-based — `askConfirm(message, label)` returns a `Promise<boolean>`, resolved via `resolveConfirm`).

**Paid checklist.** Fixed expenses are marked paid per month in `paid_recurring`; one-off expenses carry a `paid` boolean on the row itself. `togglePaidExpense(id, month)` takes an explicit month because the Transações table lists every month at once — defaulting to the viewed month would write the DB and leave the wrong row toggled on screen.

### Privacy mode
The eye toggle in the topbar puts `.hide-values` on the app root and blurs monetary values. The blur is driven by a **hardcoded list of selectors** in `app/globals.css` (`.hide-values .mono`, `.kpi .val`, `.ret-val`, `.dtable .amt`, …). This is brittle: **any new on-screen value must be added to that list or given an existing covered class (`.mono` is the easy one), otherwise it leaks with privacy mode on.**

### Mobile
The layout is checked at 390px and 360px. Breakpoint rules live in the `@media (max-width: 640px)` block near the end of `globals.css` (topbar in two rows, transactions table as a list, calendar events as dots). Grid columns use `minmax(0, …)` — plain `1fr` lets a chart `<svg>` or the calendar push the page wider than the screen.

`monthLabel` is lowercase ("dezembro de 2026", for mid-sentence); use `monthTitle` for headings. Don't use CSS `text-transform: capitalize` on month labels — it renders "Dezembro De 2026".

### Theme
Theme state lives in `FinanceTracker` and each auth page independently. It reads/writes `localStorage` under `THEME_KEY` and toggles the `dark` class on `<html>`. The layout (`app/layout.jsx`) injects an inline script to apply the saved theme before first paint to avoid flash. Privacy mode persists separately under `HIDE_VALUES_KEY`, and always starts **off** on the server so SSR and the client agree.

## Branches
`main` is what production serves. `redesign` carries the modular dashboard described above and is deployed only as a Vercel **branch preview** — but it points at the **same production Supabase database**. Keep the two branches' data semantics in sync: a change to how a table is read or written on one branch affects real data seen by the other.

## Environment variables

```
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
```

## Supabase — ⚠️ REGRAS OBRIGATÓRIAS

- O banco **deste projeto** é o Supabase chamado **"controleFinanceiro"** (project ref `obokvqgokurrkumwkcmi`). É o único que pode ser tocado.
- Existe **outro** projeto na mesma conta Supabase (`pnyawwwkasxagrzvvgda`, "AlexandreMouraa's Project") que é de **um cliente** — **NÃO TOCAR**. Nunca rodar SQL, migração, leitura nem qualquer ação nele.
- **Antes de qualquer ação no Supabase** (SQL, migração, `execute_sql`, `apply_migration`, escrita, mudança de auth/senha, etc.): **sempre confirmar com o usuário primeiro** e deixar explícito em qual projeto a ação vai rodar. Nada de operar no banco sem confirmação.
- Em caso de dúvida sobre qual projeto, **perguntar** — nunca assumir.
