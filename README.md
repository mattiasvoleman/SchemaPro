# Rastra

Rastra (formerly SchemaPro, renamed 2026-10-17) is the product: **Rastra Schema**
in Swedish and **Rastra timetable** in English for the web app and everything
but the mobile apps, which are **Rastra** and **Rastra vårdnadshavare**. The
repository, packages, code identifiers, database, environment variables, API
paths and storage keys keep the old name; see PRODUCT.md.

AI-driven school scheduling & attendance platform. A school admin sets up the
catalog (subjects, rooms, groups, teachers), defines the curriculum demand and
availability constraints, and lets the engine (CP-SAT) generate a conflict-free
master timetable — which is then published into a dated calendar that powers
teacher/student schedule views and offline-first attendance tracking.

## Architecture

```
┌──────────────┐   reads (RLS)    ┌────────────────────┐
│  Next.js web │─────────────────▶│                    │
│  (sv/en)     │   mutations      │  Supabase Postgres │
└──────┬───────┘        │         │  (RLS on every     │
       │                ▼         │   table)           │
┌──────────────┐   ┌─────────┐    │                    │
│ Expo mobile  │──▶│ NestJS  │───▶└────────────────────┘
│ (attendance) │   │ gateway │ Prisma withRls()
└──────────────┘   └────┬────┘
     reads (RLS)        │ anonymized payloads only (no PII)
                        ▼
                   ┌──────────┐
                   │ FastAPI  │
                   │ OR-Tools │
                   └──────────┘
```

- **Web** (`web/`): Next.js 16 App Router, TypeScript, Tailwind, Radix/CVA
  design system, next-intl (Swedish + English), TanStack Query, dark mode.
  Role-based areas for admins, teachers, students and guardians, and the login-free Schemavisaren.
- **API** (`src/`): NestJS gateway. Verifies Supabase JWTs, resolves the app
  role from the `Users` table, and runs every query inside
  `PrismaService.withRls()` so PostgreSQL RLS is enforced end-to-end. Also the
  PII-masking proxy in front of the engine.
- **Engine** (`optimization-engine/`): Python FastAPI + Google OR-Tools
  CP-SAT. Receives **only anonymized UUIDs and numbers** — never names,
  emails or free text. Returns a weekly plan plus a conflict analysis.
- **Mobile** (`mobile/`): Expo/React Native app for teachers, pupils and
  guardians. Supabase sign-in, tokens in `expo-secure-store`, offline
  attendance queue in local SQLite with exponential-backoff sync, read-only
  schedule tab, notices, Krisläge (an alarm, and the roll call for a teacher),
  cover requests, and for guardians absence, leave and Kvittens.
- **Database** (`prisma/`): multi-tenant schema (`prisma/schema.prisma`, 201
  models on 2026-12-31); RLS enabled on every table (see “Security model”
  below).

## The core workflow

This is the short path to a first published schedule. A school's year has four
phases (Kom igång, Planering, Schemaläggning, Daglig drift), and Planering also
holds the lokal timplan and the tjänstefördelning: see PRODUCT.md and the user
manual (`docs/manual/anvandarmanual.html`, 2.1).

1. **Setup** — admin walks through the setup wizard: academic year → subjects
   → rooms → groups → people (`/admin/setup`). Users are invited via the
   Supabase Admin API and land on a set-password page.
2. **Demand & constraints** — teaching requirements matrix (lessons/week per
   group × subject) and availability constraints (weekly or date-specific,
   hard or soft) (`/admin/requirements`, `/admin/constraints`).
3. **Generate** — `/admin/generate` starts an optimization job
   (`POST /api/v1/optimization/jobs`). The gateway anonymizes the data, calls
   the engine, writes `MasterLessons` back, and the UI polls job status. If the
   model is infeasible, the engine's conflict report explains why.
4. **Review & publish** — `/admin/timetable` shows the master timetable per
   group/teacher. Clicking a lesson opens an adjust dialog (day, time, room,
   teacher) validated against the rest of the timetable
   (`PATCH /api/v1/master-lessons/:id`); future published lessons move along.
   The timetable is also a board (arrow keys and drag, a judge that names the
   rule a move breaks; user manual 5.3). Publishing (the *Publicera* dialog: a
   dry run at `POST /api/v1/publications/preview`, then
   `POST /api/v1/publications`) checks the school's gates and materializes dated
   `CalendarLessons` for the validity range, in direct or draft mode —
   idempotently, skipping full-day group closures. `POST /api/v1/calendar/publish`
   is the older route, kept for other callers.
5. **Daily use** — teachers and students see their week (`/teacher`,
   `/student`); teachers record attendance on web or mobile (offline-safe,
   idempotent `POST /api/v1/attendance/report`); students see their own
   attendance history.
6. **Operations** — the **Day planner** (`/admin/lessons`) cancels/reinstates
   lessons and assigns substitute teachers per lesson; changes are pushed
   live over WebSocket (`calendar_lesson_updated`) to affected teachers.
   **Reports** (`/admin/reports`) shows attendance rates per class/student
   with CSV export.

Want demo data? `npm run db:seed` (with owner credentials in `DIRECT_URL`)
creates a complete demo school ready for schedule generation.
`npm run db:reset-demo` says whether the demo school may be reset, and
`npm run db:reset-demo -- --yes` deletes it and makes it again, only if it is
the demo school ([`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) §37).

> Deploying to production? Follow the step-by-step runbook in
> [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md), or — if you'd rather have every
> step explained without assuming prior ops experience —
> [`docs/deployment-walkthrough.md`](docs/deployment-walkthrough.md).

## Getting started

### Prerequisites

- Node.js 24+ and npm 11 (`engines` in `package.json`); 11.10 or later for the seven-day rule on new versions (`docs/DEPLOYMENT.md` §10)
- A [Supabase](https://supabase.com) project (Auth + Postgres)
- Python 3.11+ (for the engine; CI and its image run 3.12)

### 1. Database + API

```bash
npm install
cp .env.example .env       # fill in the Supabase connection strings, JWT_ISSUER and JWT_SECRET
# Migrations read the owner connection from DIRECT_URL on the command itself:
# the Prisma CLI does not load .env (docs/DEPLOYMENT.md §2).
DIRECT_URL="postgresql://postgres:<DB_PASSWORD>@db.<ref>.supabase.co:5432/postgres?sslmode=require&uselibpqcompat=true" npm run migrate:deploy
npm run prisma:generate
npm run dev:api            # http://localhost:4000
```

The API must connect as the least-privilege `app_authenticated` role (a member
of `authenticated`, not the table owner) so RLS applies to every query.

### 2. Engine

```bash
cd optimization-engine
pip install -r requirements.txt
API_KEY=local-dev-shared-key-not-a-secret-0000 uvicorn app.main:app --port 8000
```

Set the same key as `AI_ENGINE_API_KEY` in the root `.env`. It must be at least 32 characters: with a shorter `API_KEY` the engine starts on a placeholder key and the gateway's calls are answered 401. The key above is docker-compose.yml's default.

### 3. Web

```bash
cd web
npm install
cp .env.example .env.local  # Supabase URL + publishable key, API base URL
npm run dev                 # http://localhost:3000
```

### 4. Mobile

```bash
cd mobile
npm ci                      # with npm 11, as CI; mobile/.npmrc sets legacy-peer-deps
cp .env.example .env.local  # API base URL + Supabase URL/key (https on a phone)
npm start                   # Rastra; npm run start:vardnadshavare for the guardian app
```

The code builds two apps: Rastra, for staff and pupils, and Rastra
vårdnadshavare, for guardians (`APP` in `mobile/app.config.ts`). Each runs in
its own development build (Rastra Dev, Rastra vårdnadshavare Dev), not in Expo
Go: the app refuses to open its database without SQLCipher, which only its own
build compiles in, and push needs that build too. Make one with `npm run ios` /
`npm run android` (or the `:vardnadshavare` twins; Xcode / the Android SDK), or
on EAS with `eas build --profile rastra-development` or
`vardnadshavare-development` (the CLI is the npm package `eas-cli`). The
lockfile is written by npm 11, which CI pins. Internal and store builds,
credentials and push on a device: [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md)
§15.

### The whole thing on one computer, for the first-schedule test

`npm run provmiljo -- up` starts a local Supabase, the engine, the gateway and the web with the demo school, Provskolan and a login for a schedule
administrator in each, for the test of [`docs/provplan-forsta-schemat.md`](docs/provplan-forsta-schemat.md). It needs Docker, the Supabase CLI and
Node, and no account anywhere: [`docs/provmiljo.md`](docs/provmiljo.md).

### Docker (Postgres + API + engine)

```bash
JWT_SECRET=<your-supabase-jwt-secret> \
JWT_ISSUER=https://<project-ref>.supabase.co/auth/v1 \
docker compose up --build
```

Boots Postgres (with RLS roles bootstrapped), applies migrations, and starts
the API on `:4000` and the engine on `:8000`.

## Bootstrapping the first admin

Migrations create the schema but no data. `npm run operator:new-school`
makes a school and its first administrator (a `Schools` row, a `Users` row with
`role = 'SCHOOL_ADMIN'` and the Supabase login's `authId`, and the invitation
mail), against the database the operator names and reading no `.env` file; see
`docs/DEPLOYMENT.md` §7. From there, everything else happens in the web UI.

## Security model

Follows the non-negotiable constraints in `.cursorrules`:

- **Privacy by design.** All keys are anonymized UUIDv4. PII lives exclusively
  on `Users` and is stripped at the gateway — the engine and any external
  service only ever see fresh, per-request anonymous ids.
- **RLS everywhere.** Every table in the schema has row-level security (section
  12 of the RLS suite, `scripts/test/rls-policies.sql`, fails the build for a
  table that has it off, and for a table with it on and no policy unless the
  table is reached only through functions): students see
  their own data and their group's schedule; teachers see their school and may
  write attendance only for lessons they are assigned to; admins are scoped to
  their school. Clients read directly from Supabase under RLS; mutations go
  through the NestJS gateway, which sets the JWT claims on the transaction via
  `withRls()` so the same policies apply.
- **Secrets via environment only.** See `.env.example` in the root, `web/`
  and `mobile/`. The Supabase service-role key (used solely for user
  invitations) never leaves the server.
- **Mobile safety.** Tokens in `expo-secure-store` (chunked keychain storage,
  `WHEN_UNLOCKED_THIS_DEVICE_ONLY`); attendance queues offline in SQLite and
  syncs idempotently with exponential backoff.

## Testing

| Suite | Command | Notes |
| --- | --- | --- |
| API e2e (Jest + supertest) | `npm run test:e2e` | Boots the real Nest app with a mocked database — no Postgres needed. Covers attendance ingestion, CRUD, RBAC and validation. |
| Web (Playwright) | `cd web && npx playwright test` (one suite: `--project=smoke`, `a11y`, `visual`, `document-size`) | Runs against a stub of Supabase and the gateway that the run starts itself (`web/e2e/stub/`), so it needs no backend. smoke: locale routing, auth gating, the login form and the board's flows; a11y: axe on every signed-in page and the accessibility trees; visual: pixel baselines made on CI's runner. Run `npx playwright install chromium` once first. |
| Engine (pytest) | `npm run test:engine` | The full CP-SAT suite. |
| API unit (Jest) | `npm run test:unit` | The gateway's services against a Prisma mock; `npm run test:cov` runs it with the e2e project for the combined coverage. |
| Web unit (Vitest) | `cd web && npm run test:unit` | Components, pages and libraries; `test:unit:cov` for coverage. |
| Mobile (Jest) | `npm run test:mobile` | The app's unit suite; `test:mobile:cov` for coverage. |
| RLS policies | `scripts/test/run-rls-tests.sh` | The policy suite `scripts/test/rls-policies.sql`, against the docker-compose database (`docker compose up -d --wait`, then `npm run db:seed`); the e2e suite mocks the database and cannot see it. |

## Repository layout

```
├── src/                  # NestJS gateway (auth, CRUD, calendar, optimization proxy, attendance)
├── prisma/               # Schema + migrations (RLS policies live here)
├── web/                  # Next.js app (admin/teacher/student UIs, sv+en)
├── mobile/               # Expo app (offline attendance, schedule, notices)
├── optimization-engine/  # FastAPI + OR-Tools CP-SAT
├── test/                 # API e2e tests
├── docker-compose.yml    # Postgres + API + engine
├── deploy/               # docker-compose.prod.yml
├── docs/                 # runbook, manuals, verification baseline
└── scripts/              # db-init (local roles), test (RLS suite), bench, operator
```
