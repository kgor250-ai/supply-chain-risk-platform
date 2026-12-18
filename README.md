# Apex Supply Chain Control Tower — Enterprise Multi-Tenant SaaS (V3.1)

Multi-tenant Enterprise Supply Chain Control Tower and Risk Intelligence platform built with React 19, TypeScript, Fastify, Neon PostgreSQL, Google OAuth 2.0 (OpenID Connect + PKCE), Official Gmail REST API (`gmail.send`), and 7-Step Enterprise Onboarding.

## Architecture & Authentication Upgrades

| Layer | Implementation | Operating Mode / Notes |
| --- | --- | --- |
| Frontend (`apps/web`) | React 19 + TypeScript + Vite | Clean multi-auth `/login` (Continue with Google, Email+Password+OTP, Passwordless Email OTP, Create Account, Forgot/Reset Password), 7-step Onboarding wizard, Clean vs Sample workspace modes, Admin Auth Activity Monitor. |
| API (`apps/api`) | Fastify + TypeScript + WebSocket (`@fastify/websocket`) | Mounted under `/api/v1`, DB-backed HTTP-only sessions (`sessions` table with rotation & `logout-all`), CSRF verification, RS256 Google OIDC validation, PKCE + state + nonce DB persistence (`oauth_states`), single-use HMAC-SHA256 Email OTPs, granular RBAC. |
| Production Database | **Neon PostgreSQL** (`pg` pool + `migrations_pg/`) | Persistent multi-instance cloud storage (`001_v3_postgres.sql`, `002_v3_rls_and_indexes.sql`, `003_google_gmail_auth.sql`). **Production fails closed (`503 DATABASE_NOT_CONFIGURED`) if `DATABASE_URL` is absent.** |
| Local Dev / Test DB | SQLite (`node:sqlite`, `migrations/001..005`) | Used strictly for local development & Vitest (`:memory:` / `data/pilot.db`) when `DATABASE_URL` is not set. |
| Email Delivery | **Official Gmail REST API** (`gmail.send` scope + optional Resend fallback) | Sends via `https://gmail.googleapis.com/gmail/v1/users/me/messages/send` using OAuth 2.0 refresh-token auto-refresh; zero Gmail App Password or SMTP required. Persists status in `email_delivery_logs`. |
| Worker (`apps/api/src/worker.ts`) | Outbox job processor (`outbox_jobs`) | Processes async risk scans and scoped CSV, Excel (`.xlsx`), and PDF (`.pdf`) exports. |

## Required Production Environment Variables (Vercel)

Set these in **Vercel Project Settings -> Environment Variables**:

| Variable | Description | Example / Requirement |
| --- | --- | --- |
| `APP_URL` | Canonical production base URL. | `https://supply-chain-risk-platform-ebon.vercel.app` |
| `DATABASE_URL` | **Required in production.** Pooled Neon PostgreSQL connection string (`sslmode=require`). | `postgresql://user:pass@ep-xxx-pooler.region.aws.neon.tech/neondb?sslmode=require` |
| `GOOGLE_CLIENT_ID` | **Google OAuth 2.0 Client ID** for user SSO ("Continue with Google"). | `12345-xxx.apps.googleusercontent.com` |
| `GOOGLE_CLIENT_SECRET` | **Google OAuth 2.0 Client Secret** for user SSO. | `GOCSPX-xxxxxxxx` |
| `GOOGLE_REDIRECT_URI` | Exact authorized callback URL registered in Google Cloud Console. | `https://supply-chain-risk-platform-ebon.vercel.app/api/v1/auth/google/callback` |
| `EMAIL_PROVIDER` | Active email provider (`gmail`, `resend`, or `auto`). | `gmail` |
| `GMAIL_CLIENT_ID` | Dedicated Google OAuth Client ID for backend Gmail REST API (`gmail.send`). | `67890-yyy.apps.googleusercontent.com` |
| `GMAIL_CLIENT_SECRET` | Dedicated Google OAuth Client Secret for backend Gmail API. | `GOCSPX-yyyyyyyy` |
| `GMAIL_REFRESH_TOKEN` | Long-lived OAuth 2.0 refresh token authorized for the sender Gmail account. | `1//0gxxxxxxxxx` |
| `GMAIL_SENDER_EMAIL` | Gmail address authorized for `GMAIL_REFRESH_TOKEN`. | `notifications@yourdomain.com` |
| `RESEND_API_KEY` | Optional fallback transactional email key (not required when using Gmail API). | `re_xxxxxxxxx` |
| `EMAIL_FROM` | Optional fallback sender email (used by Resend if active). | `Supply Chain Platform <noreply@yourdomain.com>` |
| `SESSION_SECRET` / `AUTH_SECRET` | Strong 32+ byte secret for signing HTTP-only session cookies. | `openssl rand -hex 32` |
| `OTP_SECRET` | Strong 32+ byte secret for HMAC-SHA256 Email OTP hashing. | `openssl rand -hex 32` |
| `COOKIE_SECURE` | Set `true` over HTTPS (auto-enabled on Vercel). | `true` |

---

## Google Cloud Console Setup Guide (Google OAuth + Gmail REST API)

### Part A — Google OAuth 2.0 User Login ("Continue with Google")
1. Open [Google Cloud Console](https://console.cloud.google.com/) and create or select a project.
2. Navigate to **APIs & Services -> OAuth consent screen**:
   - Choose **External** (or Internal for Google Workspace-only orgs).
   - App name: `Apex Supply Chain Control Tower`.
   - Scopes required for user login: `openid`, `email`, `profile`.
   - Publish status: **In Production** allows any Google user to sign in (no Google verification needed for basic `openid email profile` scopes; **Testing** mode limits login to listed Test Users).
3. Navigate to **APIs & Services -> Credentials -> Create Credentials -> OAuth client ID**:
   - Application type: **Web application**.
   - **Authorized JavaScript origins**:
     - `https://supply-chain-risk-platform-ebon.vercel.app`
     - `http://localhost:5173` (local dev)
   - **Authorized redirect URIs**:
     - `https://supply-chain-risk-platform-ebon.vercel.app/api/v1/auth/google/callback`
     - `http://localhost:5173/api/v1/auth/google/callback` (local dev)
4. Copy the Client ID & Secret into `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI` in Vercel.

### Part B — Dedicated Official Gmail REST API (`gmail.send` Only)
1. In Google Cloud Console, go to **APIs & Services -> Library** and enable **Gmail API**.
2. Create a **separate OAuth 2.0 Client ID** (Web application, add redirect URI `https://developers.google.com/oauthplayground` temporarily if generating refresh token via OAuth Playground).
3. Authorize **ONLY** the least-privilege scope:
   - `https://www.googleapis.com/auth/gmail.send`
   *(Never request `gmail.readonly`, `gmail.modify`, or `mail.google.com`.)*
4. Obtain the refresh token using `access_type=offline` & `prompt=consent` signed in as your dedicated sender Gmail account.
5. **Important Publishing & Refresh Token Behavior**:
   - If the OAuth consent screen remains in **Testing** status, Google automatically **expires external refresh tokens every 7 days** (`invalid_grant` / `TOKEN_REVOKED`).
   - Note that `gmail.send` is a **Restricted Scope** for public external apps; if your sender account is an **Internal Google Workspace** user (`Internal` user type) or the app undergoes Google verification, refresh tokens do not expire after 7 days. Monitor `/admin` or `email_delivery_logs` for `TOKEN_REVOKED` alerts.

---

## Neon PostgreSQL & Local Setup

### Production SQLite -> Neon Migration (Optional)
```powershell
$env:DATABASE_URL="postgresql://..."
npm --workspace=apps/api run build
node apps/api/dist/db/migrate.js
```

### Local Development
```powershell
Copy-Item .env.example .env
npm install
npm run migrate
npm run seed
```

Start API, Worker, and Frontend in separate terminals:
```powershell
npm run dev:api      # http://localhost:4000
npm run dev:worker   # Background outbox worker
npm run dev:web      # http://localhost:5173
```

### Verification Commands
```powershell
npm run typecheck
npm run lint
npm run build
npm run test
```
