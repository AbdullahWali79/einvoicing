# Clever Edge E-Invoicing (UAE, PINT AE)

Web software for UAE e-invoicing, built from `Clever_Edge_EInvoicing_Software_Model.xlsx`.
Runs on **Cloudflare Pages** (static site + Pages Functions API) with a **Neon Postgres** database.

## What it does (Excel modules → app)

| Excel module | In the app |
|---|---|
| 1 Company and users | Company profile (TRN, TIN, trade licence, address), logins, roles Admin / Accountant / Viewer, several companies per user |
| 2 Customers and items | CRUD + CSV import |
| 3 Invoice creation | Multi-line tax invoice, discount, VAT per line, currency + AED rate, due date, free-zone / deemed-supply / margin flags |
| 4 Credit notes | Linked to an issued invoice, total capped at the original |
| 5 Format conversion | UBL 2.1 / PINT AE XML (`Invoice` or `CreditNote`) built when the invoice is sent |
| 6 Validation | Rules V01–V13 from the sheet plus TIN / address / legal-ID checks (`functions/_lib/validate.js`) |
| 7 ASP connection | Adapter layer (`functions/_lib/asp.js`): `mock` simulation and a generic `http` adapter. Idempotency key, 3 tries with back-off, Retry button, webhook for callbacks |
| 8 Status tracking | DRAFT → SUBMITTED → ASP_VALIDATED → PEPPOL_ROUTED → BUYER_DELIVERED → FTA_REPORTED → FTA_CLEARED, plus rejected / cancelled |
| 9 Archive and audit | XML stored as the legal record (SHA-256), audit trail, rejection log, invoice locked after sending, ZIP export of XML |
| 10 PDF copy | Print / Save as PDF from the invoice page (human-readable copy only) |
| 12 VAT report | Monthly and quarterly summary, CSV export |
| 16 Admin panel | `/#/admin`, protected by `ADMIN_SECRET` |

Also from the Excel working model: dashboard, payments, expenses and input VAT.
Not built yet (Phase 2/3 in the sheet): receiving supplier invoices (R21), bulk invoice import, public API for client ERPs, second ASP.

## Deploy (steps)

### 1. Neon database
1. Create a project at https://neon.com and copy the **pooled** connection string.
2. Create the tables (once, from this folder):
   ```powershell
   $env:DATABASE_URL = "postgresql://USER:PASSWORD@ep-xxxx-pooler.REGION.aws.neon.tech/neondb?sslmode=require"
   npm run migrate
   ```
   The script is safe to run again.

### 2. Cloudflare (Workers with static assets)
1. Push this repo to GitHub, then in Cloudflare: Workers & Pages → Create → Import a repository.
2. Build command **empty**, deploy command **`npx wrangler deploy`** (the default). `wrangler.toml` already points to `src/worker.js` and the `public` folder.
3. Settings → Variables and Secrets, add as **secrets**:
   - `DATABASE_URL` - the Neon string
   - `ADMIN_SECRET` - a long random string (admin panel)
   - `ASP_WEBHOOK_SECRET` - a long random string (ASP callbacks to `POST /api/webhooks/asp`, header `x-webhook-secret`)
   - later, for a real ASP: `ASP_API_URL`, `ASP_API_KEY`
4. Open the `*.workers.dev` address, press **Create an account** (this creates the first company and its admin).

Or deploy from the PC: `npm run deploy`.

### Try it without Neon
```powershell
npm run dev:local
```
Opens http://localhost:8788 with an in-memory database (data is lost on stop). With a Neon string in `.dev.vars` (copy `.dev.vars.example`), `npm run dev` runs the real Cloudflare Worker locally.

### Tests
```powershell
npm test
```
30 tests: money maths against the Excel example, validation rules, and the API flow against real Postgres (PGlite): sequential numbering, locking, credit notes, ASP reject / timeout, concurrent edit, roles, company isolation. The sheet's test cases T01–T13 and T15 are covered; T14 (archive of 100 invoices) is done by the ZIP export but not load-tested.

## Simulation mode (important)

No ASP has been chosen yet, so every company starts in **Simulation**. It builds and checks the XML and moves the invoice through the status flow, but **sends nothing to any ASP or to the FTA**. To test failures put a word in the invoice notes: `REJECT` (ASP rejects), `TIMEOUT` (ASP offline), `FTAREJECT` (FTA rejects).

When an ASP is signed: get its API documents, adapt `http` in `functions/_lib/asp.js` (URLs, auth, payload, status names), set `ASP_API_URL` / `ASP_API_KEY`, switch the company to **Live ASP** in Settings, and test in the ASP sandbox with valid and invalid invoices before go-live (R30/R31).

## To check before real use (not verified yet)

1. **PINT AE field names and code lists.** The XML follows UBL 2.1 and the sheet's field map, but the Excel itself says the requirements come from secondary summaries. An IT person must compare `functions/_lib/pint.js` with the official PINT AE data dictionary. Points I am least sure of: how the three transaction flags are carried (currently `cbc:ProfileExecutionID`, 8-character 0/1 string), the legal-ID `schemeID` placement, tax exemption reason codes, and the identifier values in R03.
2. **XSD and Schematron (R04).** Only a structural check runs inside the app. Full XSD + PINT AE Schematron validation is not built (it does not fit the Workers runtime). Use the ASP sandbox, or add a validation service.
3. **VAT rounding.** The document VAT is `taxable amount × rate` per category, rounded once (UBL rule). The line VAT shown is rounded per line like the Excel. They can differ by a few fils; the check allows 0.01 per line. Confirm the official rounding rule.
4. **Dates and scope** (50M threshold, B2B/B2G only) are not enforced; the app does not warn about late invoices (R22).
5. **UAE data rules (R29).** Neon has no UAE region. Decide with your IT/legal advisor whether the chosen region is acceptable.
6. **Production hardening:** add a Cloudflare rate-limiting rule on `/api/auth/login`; passwords use PBKDF2 (100,000 rounds, the Workers maximum); set up Neon backups / point-in-time restore for the retention period; admin two-factor is not built (put `/#/admin` and `/api/admin/*` behind Cloudflare Access).

## Layout

```
public/            static site (index.html, app.js, styles.css) – served as Worker static assets
src/worker.js      Worker entry: /api/* to the API, the rest from public/
functions/_lib/    API: app (router), core, routes_*, calc, validate, pint, asp
db/schema.sql      database schema
scripts/           migrate.mjs (Neon), dev-local.mjs (in-memory)
tests/             unit and API tests
```

## Roman Urdu, mukhtasar

1. neon.com par project banao, **pooled** connection string copy karo.
2. PowerShell mein `$env:DATABASE_URL="..."` set karo aur `npm run migrate` chalao (tables ban jayenge).
3. Repo GitHub par push karo. Cloudflare mein import karo: build command khali, deploy command `npx wrangler deploy`.
4. Worker ki Settings > Variables and Secrets mein secrets daalo: `DATABASE_URL`, `ADMIN_SECRET`, `ASP_WEBHOOK_SECRET`.
5. Site kholo, "Create an account" se pehli company banao. Settings mein TRN, TIN, trade licence aur address bharo.
6. Abhi ASP select nahi hua, isliye app **Simulation** mode mein hai: XML ban kar check hota hai, lekin kahin bheja nahi jata. Asli ASP milne par `asp.js` adapter us ke API documents ke mutabiq set karna hai.
