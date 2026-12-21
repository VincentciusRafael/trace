# Trace

**Detect bad data before it becomes a bad decision.**

Trace is a data quality monitoring and verified repair workspace. It keeps
immutable snapshots of a dataset, runs deterministic validation rules, records
findings with evidence, proposes only allowlisted repairs, re-validates the
result, and keeps an audit trail so every publish and rollback is provable.

## Features

- **CSV upload & preview** — drag/drop or file picker, local parsing before
  import, schema/type detection, missing-value and duplicate statistics, a data
  preview, blocking errors for empty/binary/invalid files, malformed-row
  warnings, and duplicate-content detection that prevents accidental duplicate
  registration.
- **Immutable snapshot storage** — raw CSV bytes are SHA-256 content-addressed
  and stored once in Supabase Storage (`blobs/<sha256>.csv`). Registration of
  the dataset, initial snapshot, default validation rules, and audit entries
  happens in one atomic RPC.
- **Dataset workspace** — dataset list/search on the dashboard, quality
  profile, schema consistency, snapshot history, validation rules, findings,
  repairs, and the full audit trail.
- **Deterministic validation** — supports `required_columns`, `column_type`,
  `not_null`, `duplicate_rows`, `unique_key`, and `schema_change` rules.
  Findings include severity, affected row counts, evidence, and sample rows.
  Scans can be re-run at any time; uploads run an initial scan automatically.
- **Allowlisted repairs** — deterministic proposals for trimming whitespace,
  normalizing dates, and removing exact duplicate rows. Proposals are previewed
  side by side (original vs. proposed), verified against the current rules
  before approval, and never edit an existing snapshot.
- **Publishing, rollback & audit** — approved proposals are re-checked against
  the current head snapshot before publishing a new immutable snapshot.
  Publishing a stale proposal marks it stale. Rollback appends a new `rollback`
  snapshot pointing at the restored historical snapshot. Every transition
  writes an audit log entry.

## Stack

- React 19 + TypeScript + Vite
- React Router
- Supabase (Postgres + Storage)
- Papa Parse for CSV ingestion
- Vitest + Testing Library, oxlint

## Getting started

```bash
npm install
cp .env.example .env.local   # then fill in the Supabase values
npm run dev
```

Environment variables (`.env.local`):

| Variable | Description |
| --- | --- |
| `VITE_SUPABASE_URL` | Supabase project URL |
| `VITE_SUPABASE_ANON_KEY` | Supabase anon/public API key |

No service-role key is used in the browser.

### Supabase setup

1. Create a project at [supabase.com](https://supabase.com).
2. Open **SQL Editor** and run `supabase/migrations/0001_init.sql`. This creates
   the tables, RLS policies, the `snapshots` Storage bucket, and the append-only
   protections.
3. In the same SQL Editor, run `supabase/migrations/0002_workspace_workflows.sql`.
   This adds the workspace workflow columns (`datasets.archived_at`,
   `scan_runs.candidate_hash`, nullable candidate `snapshot_id`, rollback
   lineage) and the atomic `security definer` RPCs used for registration, scan
   recording, rule updates, verification, decisions, publishing, rollback, and
   archiving.
4. Copy the project URL and anon key from **Project Settings → API** into
   `.env.local`.

The 0002 migration must be applied after 0001. If it is missing, the app shows
an error with this hint instead of failing silently.

The app is Supabase-first and talks to the database directly from the browser.
There is no separate backend service.

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Start the Vite dev server |
| `npm run build` | Type-check and produce a production build |
| `npm run typecheck` | Type-check only |
| `npm run lint` | Run oxlint |
| `npm run test` | Run tests in watch mode |
| `npm run test:run` | Run the test suite once |
| `npm run preview` | Preview the production build |

## Structure

```
src/
  app/            router and application shell
  components/     layout and reusable UI primitives
  engine/         pure deterministic CSV, profiling, validation, repair, verification
  pages/          route-level screens (dashboard, upload, dataset workspace tabs)
  services/       contracts (ports), workspace orchestration, Supabase adapters
  styles/         design tokens and global base styles
  test/           test setup and in-memory workspace repositories
  types/          domain model and environment types
  utils/          formatting helpers
supabase/
  migrations/     SQL schema (0001) and workspace RPC workflows (0002)
```

The domain model in `src/types/domain.ts` is the shared vocabulary. UI code
depends on the ports in `src/services/ports.ts` and the orchestration service in
`src/services/workspace.ts`, not directly on the Supabase client. Engine code
under `src/engine/` is pure and deterministic, so validation and repair results
are reproducible for the same input bytes and rules.

## Invariants

1. Snapshots are append-only; snapshot history is never deleted or mutated.
2. Raw CSV bytes are content-addressed by SHA-256 and stored once.
3. A repair never edits a snapshot. Publishing and rollback append new ones.
4. A proposal can only be published from the current head snapshot; otherwise
   it becomes stale.
5. Every state transition writes an audit log entry.
6. The deterministic validation engine is the authority; AI is never in the
   decision path.
7. Deleting a dataset from the UI archives it (`datasets.archived_at`)
   instead of erasing rows, so immutable snapshot history and the audit trail
   remain intact.

## Testing

The suite covers:

- CSV parsing and blocking/warning errors (`src/engine/csv.test.ts`)
- deterministic profiling (`src/engine/profiling.test.ts`)
- validation rules and duplicate semantics (`src/engine/validation.test.ts`)
- allowlisted repairs (`src/engine/repair.test.ts`)
- workspace orchestration including duplicate protection, failure cleanup,
  verification, publish, rollback, and archive (`src/services/workspace.test.ts`)
- Supabase adapters and row mappers with a fake client
  (`src/services/supabase/supabaseAdapters.test.ts`)
- dashboard, upload, and dataset workspace UI flows
  (`src/pages/**/*.test.tsx`)

The Supabase adapter tests use a fake client, and workspace tests use an
in-memory repository implementation mirroring the 0002 RPC transactions. Live
Supabase writes are not required to run the suite.

## Security

This is a hackathon MVP with no authentication or multi-tenancy. RLS is enabled,
and the anon role can call only the narrow RPCs and queries needed by the app.
Append-only tables have no `UPDATE`/`DELETE` grants and are protected by
triggers. Do not store sensitive data in a deployed demo.
