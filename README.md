# AI-Enabled Supply Chain Management & Risk Intelligence Platform (V1.0 + Pilot V0.1)

Enterprise Supply Chain Control Tower and Risk Intelligence web application connecting Government Departments, Contractors, Suppliers, Logistics Managers, Analysts, Planners, Buyers, Warehouse Operators, Operations Approvers, and Administrators on a single unified platform.

## Architecture & Operating Modes

| Layer | Implementation | Operating Mode / Notes |
| --- | --- | --- |
| Frontend (`apps/web`) | React 19 + TypeScript + Vite | Enterprise light & dark theme (`[data-theme="dark"]`), deep navy collapsible rail (`#0F172A`), teal primary actions (`#0F766E`), global search, live WebSocket banner, responsive at `360px`, `768px`, and `1440px`. |
| API (`apps/api`) | Fastify + TypeScript + WebSocket (`@fastify/websocket`) | Mounted under `/api/v1`, OpenAPI 3.0 at `/api/v1/openapi.json`, live WS stream at `/api/v1/ws`, signed HTTP-only cookie + CSRF + login rate limiting, granular 8-action RBAC matrix, `Idempotency-Key` enforcement. |
| Database | SQLite (`node:sqlite`) + SQL Migrations (`001_initial.sql`, `002_v1_enterprise.sql`) | Zero-dependency local DB at `data/pilot.db`. See [ER Diagram](file:///c:/project/project%203/docs/ER_DIAGRAM.md) and [docker-compose.yml](file:///c:/project/project%203/docker-compose.yml) (PostgreSQL 16 + Redis 7). |
| Worker (`apps/api/src/worker.ts`) | Outbox job processor (`outbox_jobs`) | Processes async risk scans and scoped **CSV, Excel (`.xlsx`), and PDF (`.pdf`)** report exports with bounded retries and dead-letter tracking. |
| Intelligence & Integrations | Deterministic Rules + Baseline Forecasts + Explicit Connector Status | Rule-based risk alerts (shortage, late PO, dwell, receipt discrepancy, stale feed, warehouse capacity, supplier OTIF, weather, price anomaly), 30d seasonal-naive/fallback forecasts (`SHADOW_ONLY` ML), local GSTIN format check, and consent-based GPS. |

## Prerequisites & Local Setup

- **Node.js** `>= 22.5` (verified on `v26.13.1`) and **npm** (`11.20.0`)
- *(Optional)* Docker & Docker Compose for containerized Postgres/Redis

### 1. Environment Configuration

Copy `.env.example` to `.env` if customizing ports or paths (defaults work out of the box):

```powershell
Copy-Item .env.example .env
```

### 2. Install, Migrate & Seed

```powershell
npm install
npm run migrate
npm run seed
```

To wipe and deterministically reseed the local database:

```powershell
npm run reset:db
```

### 3. Start Frontend, API, and Worker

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
npm run typecheck   # TypeScript type checks across apps/api and apps/web
npm run lint        # Workspace lint/type verification
npm run build       # Production TypeScript & Vite bundle build
npm run test        # Vitest integration & acceptance suites (V0.1 pilot + V1.0 enterprise)
```

## Demo Sign-In Accounts (Development Only)

All seeded accounts use password **`PilotDemo!2026`** and are selectable on `/login` when `ENABLE_DEMO_LOGIN=true`:

| Email | Role | Landing Route | Scope & Purpose |
| --- | --- | --- | --- |
| `superadmin@apex-pilot.local` | `super_admin` | `/admin` | Full V1.0 governance, user approval, permissions, orgs |
| `gov.officer@apex-pilot.local` | `government` | `/organizations` | Verify companies, approve PRs/projects, regional risks |
| `contractor@apex-pilot.local` | `contractor` | `/dashboard` | Projects, PR/RFQ/PO creation, inventory, warehouses |
| `supplier.krn@apex-pilot.local` | `supplier` | `/procurement` | View RFQs, submit supplier quotations, acknowledge POs |
| `logistics.mgr@apex-pilot.local` | `logistics_manager` | `/shipments` | Fleet (transporters, vehicles, drivers, routes), GPS, shipments |
| `analyst@apex-pilot.local` | `analyst` | `/dashboard` | Read-only analytics, Excel/PDF/CSV reports, signals |
| `buyer@apex-pilot.local` | `buyer` | `/dashboard` | V0.1 Buyer control tower, option comparison & execution |
| `blr.buyer@apex-pilot.local` | `buyer` | `/dashboard` | Site-restricted (`BLR-01` only) isolation verification |
| `approver@apex-pilot.local` | `operations_approver` | `/approvals` | Independent review (limit ₹5,00,000; `senior.approver` ₹25,00,000) |
| `warehouse@apex-pilot.local` | `warehouse_operator` | `/warehouses` | Receipts, WMS zones/bins, stock adjustments |
| `planner@apex-pilot.local` | `planner` | `/planning` | Demand history, baseline forecasts & overrides |
| `admin@apex-pilot.local` | `platform_admin` | `/admin` | CSV imports, thresholds, audit logs |

## Major Routes & Modules

- `/login` — Sign-in, self-registration (admin approval for Government), and password reset
- `/dashboard` — Role-aware Control Tower, KPIs, risk distribution chart & source freshness
- `/organizations` — Module 02: Companies, GSTIN validation, branches, projects & verification workflow
- `/exceptions` & `/exceptions/:id` — Module 09 & V0.1 Decision Workbench: Risk alerts, evidence, options & closure
- `/approvals` — Independent decision review & local execution confirmation
- `/procurement` & `/procurement/:id` — Module 05: PRs, RFQs, supplier quote comparison, GST POs & idempotent GRN receipts
- `/suppliers` & `/suppliers/:id` — Module 03: Suppliers, comparison tab, scorecards & SKU catalog
- `/inventory` — Module 06: Transaction stock ledger (`usable`, `reserved`, `quarantined`, `inbound`)
- `/warehouses` — Module 07: WMS warehouses, capacity utilization, zones, rack/bins & inward/outward log
- `/shipments` & `/shipments/:id` — Module 08: Shipments, transporters, vehicles, drivers, routes & consent-based GPS
- `/planning` — Module 04 & Forecasting: Demand history, 30d seasonal-naive/fallback forecasts, external weather/price signals
- `/imports` — CSV templates, preview validation, commit & predecessor-linked replay
- `/reports` — Module 10: 8 scoped reports with **Excel (`.xlsx`), PDF (`.pdf`), and CSV** exports
- `/profile` — User profile, MFA toggle, login history & granular role permission matrix
- `/admin` — Memberships, user approval/suspension, risk thresholds, job retry & audit log
