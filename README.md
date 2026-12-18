# AI-Enabled Supply Chain Management & Risk Intelligence Platform (V3.0 Enterprise Multi-Tenant SaaS)

Multi-tenant Enterprise Supply Chain Control Tower and Risk Intelligence platform built with React 19, TypeScript, Fastify, Neon PostgreSQL (with local SQLite fallback strictly for local dev/testing), Passwordless Email OTP (Resend), and 7-Step Enterprise Onboarding.

## Architecture & V3.0 Upgrades

| Layer | Implementation | Operating Mode / Notes |
| --- | --- | --- |
| Frontend (`apps/web`) | React 19 + TypeScript + Vite | Passwordless Email OTP login, 7-step Onboarding wizard, Clean vs Sample workspace modes, Admin Auth Activity Monitor, dark/light theme, deep navy rail (`#0F172A`), teal primary CTAs (`#0F766E`). |
| API (`apps/api`) | Fastify + TypeScript + WebSocket (`@fastify/websocket`) | Mounted under `/api/v1`, OpenAPI 3.0 at `/api/v1/openapi.json`, DB-backed HTTP-only sessions (`sessions` table with rotation & `logout-all`), CSRF verification, single-use keyed HMAC-SHA256 Email OTPs, granular RBAC, `Idempotency-Key` support. |
| Production Database | **Neon PostgreSQL** (`pg` pool + `migrations_pg/`) | Persistent multi-instance cloud storage with FKs, unique constraints, indexes, and RLS policies (`001_v3_postgres.sql`, `002_v3_rls_and_indexes.sql`, `rollback_001.sql`). **Production fails closed (`503 DATABASE_NOT_CONFIGURED`) if `DATABASE_URL` is absent.** |
| Local Dev / Test DB | SQLite (`node:sqlite`, `migrations/001..004`) | Used strictly for local development & Vitest (`:memory:` / `data/pilot.db`) when `DATABASE_URL` is not set. |
| Email Delivery | **Resend** (`resend`) | Branded 6-digit OTP HTML emails; handles provider errors explicitly without faking delivery. |
| Worker (`apps/api/src/worker.ts`) | Outbox job processor (`outbox_jobs`) | Processes async risk scans and scoped CSV, Excel (`.xlsx`), and PDF (`.pdf`) exports. |

## Required Production Environment Variables (Vercel + Neon + Resend)

Set these in **Vercel Project Settings -> Environment Variables**:

| Variable | Description | Example / Requirement |
| --- | --- | --- |
| `DATABASE_URL` | **Required in production.** Pooled Neon PostgreSQL connection string (`sslmode=require`). | `postgresql://user:pass@ep-xxx-pooler.region.aws.neon.tech/neondb?sslmode=require` |
| `RESEND_API_KEY` | **Required for Email OTP delivery.** Resend API key. | `re_xxxxxxxxx` |
| `EMAIL_FROM` | Verified Resend sender identity. | `Supply Chain Platform <noreply@yourdomain.com>` |
| `SUPPORT_EMAIL` | Support email shown inside OTP verification emails. | `support@yourdomain.com` |
| `AUTH_SECRET` | Strong 32+ char secret for signing session cookies. | `openssl rand -hex 32` |
| `OTP_SECRET` | Strong 32+ char secret for HMAC-SHA256 Email OTP hashing. | `openssl rand -hex 32` |
| `PRIVILEGED_MFA_CODE` | Second-factor authenticator verification code for privileged/admin MFA checks (pilot). | `123456` (replace with TOTP in full prod) |
| `ENABLE_DEMO_LOGIN` | Enables seeded Apex Pilot persona quick-login drawer (`false` recommended in live production). | `false` in production / `true` in local pilot |
| `COOKIE_SECURE` | Set `true` over HTTPS (auto-enabled on Vercel). | `true` |

> **SQLite -> Neon PostgreSQL Migration Utility**: If migrating existing local SQLite rows into Neon PostgreSQL once `DATABASE_URL` is set:
> ```powershell
> $env:DATABASE_URL="postgresql://..."
> npm --workspace=apps/api run build
> node apps/api/dist/db/migrate.js
> node apps/api/dist/db/migrate_sqlite_to_pg.js
> ```

## Prerequisites & Local Setup

- **Node.js** `>= 22.5` (verified on `v26.13.1`) and **npm** (`11.20.0`)

### 1. Environment Configuration

```powershell
Copy-Item .env.example .env
```

### 2. Install, Migrate & Optional Demo Seed

```powershell
npm install
npm run migrate
npm run seed
```

### 3. Start API, Worker, and Frontend

```powershell
# Terminal 1 — API + WebSocket server (http://localhost:4000)
npm run dev:api

# Terminal 2 — Background outbox worker
npm run dev:worker

# Terminal 3 — Web workspace (http://localhost:5173)
npm run dev:web
```

### 4. Verification Commands

```powershell
npm run typecheck   # TypeScript check across apps/api and apps/web
npm run lint        # Workspace lint & type verification
npm run build       # Production TypeScript & Vite build
npm run test        # Vitest integration, security, multi-tenant & V3.0 OTP/onboarding suites
```

## Major Routes & Workflows

- `/login` — Passwordless Email OTP authentication (email -> 6-digit single-use OTP -> privileged MFA if required; optional local Demo Persona drawer)
- `/onboarding` — 7-step Enterprise Tenant Onboarding (Personal Info -> Create/Join Organization -> Company Profile & GSTIN -> Industry -> Interests -> Clean Workspace vs Industry Starter Sample Pack -> Review & Submit with draft persistence)
- `/dashboard` — Personalized multi-tenant Control Tower (organization verification status, industry, interests, zero-state setup guidance or labeled Sample Pack status, scoped KPIs & exception queue)
- `/organizations` — Companies, GSTIN validation, branches, projects & verification workflow
- `/exceptions` & `/exceptions/:id` — Risk Intelligence, source evidence, option comparison & resolution closure
- `/approvals` — Independent decision review & local execution confirmation
- `/procurement` & `/procurement/:id` — PRs, RFQs, supplier quote comparison, GST POs & idempotent GRN receipts
- `/suppliers` & `/suppliers/:id` — Suppliers, comparison tab, scorecards & SKU catalog
- `/inventory` — Transaction stock ledger (`usable`, `reserved`, `quarantined`, `inbound`)
- `/warehouses` — WMS warehouses, capacity utilization, zones, rack/bins & inward/outward log
- `/shipments` & `/shipments/:id` — Shipments, fleet assignment, milestones & consent-based GPS
- `/planning` — Demand history, deterministic baseline forecasts, overrides & external signals
- `/imports` — CSV templates, preview validation, commit & replay
- `/reports` — Scoped reports with **Excel (`.xlsx`), PDF (`.pdf`), and CSV** exports
- `/profile` — User profile, second-factor MFA toggle, OTP login history & Sign Out All Devices
- `/admin` — Invitations, membership approval/rejection, **Authentication & OTP Activity Monitor** (with CSV export), risk thresholds, sample pack removal, job retry & audit log
