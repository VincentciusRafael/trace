-- Trace · initial schema (0001)
-- Apply this in the Supabase SQL editor before running the app.
--
-- Design notes
--   * Snapshots are append-only. Raw CSV bytes live in Storage at
--     blobs/<sha256>.csv and a snapshot points at that content hash.
--   * A scan run belongs to exactly one snapshot; findings belong to a scan run.
--   * Repairs never mutate a snapshot: publishing and rollback append a new one.
--   * The app writes an audit_logs row for every state transition.
--
-- Security note: this MVP has no auth and no multi-tenancy. RLS is enabled, but
-- the anon role may use the tables so the browser can talk to Supabase directly.
-- Do not store sensitive data. Append-only tables have no UPDATE/DELETE grants or
-- policies, and triggers reject mutations even for privileged roles.

begin;

-- ------------------------------------------------------------------ datasets
create table public.datasets (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) > 0),
  description text not null default '',
  source text not null default 'csv',
  created_at timestamptz not null default now()
);

-- ----------------------------------------------------------------- snapshots
create table public.snapshots (
  id uuid primary key default gen_random_uuid(),
  dataset_id uuid not null references public.datasets (id) on delete restrict,
  parent_snapshot_id uuid references public.snapshots (id) on delete restrict,
  restored_from_snapshot_id uuid references public.snapshots (id) on delete restrict,
  version integer not null check (version > 0),
  kind text not null check (kind in ('upload', 'publish', 'rollback')),
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  storage_path text not null,
  row_count integer not null check (row_count >= 0),
  column_schema jsonb not null default '[]'::jsonb
    check (jsonb_typeof(column_schema) = 'array'),
  created_at timestamptz not null default now(),
  unique (dataset_id, version),
  check (storage_path = 'blobs/' || content_hash || '.csv'),
  check (
    (kind = 'rollback' and restored_from_snapshot_id is not null)
    or (kind <> 'rollback' and restored_from_snapshot_id is null)
  )
);

create index snapshots_dataset_version_idx
  on public.snapshots (dataset_id, version desc);
create index snapshots_content_hash_idx
  on public.snapshots (content_hash);

comment on table public.snapshots is
  'Append-only dataset versions. Raw CSV bytes live in Storage at blobs/<sha256>.csv.';
comment on column public.snapshots.restored_from_snapshot_id is
  'Set only on rollback snapshots; points at the historical version being restored.';

-- ---------------------------------------------------------- validation rules
create table public.validation_rules (
  id uuid primary key default gen_random_uuid(),
  dataset_id uuid not null references public.datasets (id) on delete restrict,
  rule_type text not null check (
    rule_type in (
      'required_columns',
      'column_type',
      'not_null',
      'duplicate_rows',
      'unique_key',
      'schema_change'
    )
  ),
  column_name text,
  config jsonb not null default '{}'::jsonb
    check (jsonb_typeof(config) = 'object'),
  severity text not null default 'error'
    check (severity in ('error', 'warning', 'info')),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  check (column_name is null or length(btrim(column_name)) > 0)
);

create unique index validation_rules_unique_idx
  on public.validation_rules (dataset_id, rule_type, coalesce(column_name, ''));

-- ----------------------------------------------------------------- scan runs
create table public.scan_runs (
  id uuid primary key default gen_random_uuid(),
  dataset_id uuid not null references public.datasets (id) on delete restrict,
  snapshot_id uuid not null references public.snapshots (id) on delete restrict,
  ruleset_version integer not null default 1 check (ruleset_version > 0),
  status text not null default 'queued'
    check (status in ('queued', 'running', 'passed', 'failed', 'error')),
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  row_count integer not null default 0 check (row_count >= 0),
  rules_evaluated integer not null default 0 check (rules_evaluated >= 0),
  rules_passed integer not null default 0 check (rules_passed >= 0),
  rules_failed integer not null default 0 check (rules_failed >= 0),
  summary jsonb not null
    default '{"bySeverity":{"error":0,"warning":0,"info":0}}'::jsonb
    check (jsonb_typeof(summary) = 'object'),
  check (rules_passed + rules_failed <= rules_evaluated)
);

create index scan_runs_snapshot_idx on public.scan_runs (snapshot_id);
create index scan_runs_dataset_started_idx
  on public.scan_runs (dataset_id, started_at desc);

-- ------------------------------------------------------------------ findings
create table public.findings (
  id uuid primary key default gen_random_uuid(),
  scan_run_id uuid not null references public.scan_runs (id) on delete restrict,
  rule_id uuid references public.validation_rules (id) on delete restrict,
  title text not null check (length(btrim(title)) > 0),
  explanation text not null default '',
  severity text not null check (severity in ('error', 'warning', 'info')),
  affected_row_count integer not null default 0 check (affected_row_count >= 0),
  evidence jsonb not null default '{}'::jsonb
    check (jsonb_typeof(evidence) = 'object'),
  created_at timestamptz not null default now()
);

create index findings_scan_run_idx on public.findings (scan_run_id);
create index findings_severity_idx on public.findings (severity);

-- ---------------------------------------------------------- repair proposals
create table public.repair_proposals (
  id uuid primary key default gen_random_uuid(),
  dataset_id uuid not null references public.datasets (id) on delete restrict,
  base_snapshot_id uuid not null references public.snapshots (id) on delete restrict,
  operations jsonb not null default '[]'::jsonb check (
    jsonb_typeof(operations) = 'array' and operations <> '[]'::jsonb
  ),
  candidate_hash text
    check (candidate_hash is null or candidate_hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'proposed' check (
    status in ('proposed', 'verified', 'approved', 'published', 'rejected', 'stale')
  ),
  verification_scan_run_id uuid references public.scan_runs (id) on delete restrict,
  published_snapshot_id uuid references public.snapshots (id) on delete restrict,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  check (status <> 'published' or published_snapshot_id is not null),
  check (
    status not in ('verified', 'approved', 'published')
    or verification_scan_run_id is not null
  )
);

create index repair_proposals_dataset_created_idx
  on public.repair_proposals (dataset_id, created_at desc);

-- --------------------------------------------------------------- audit trail
create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  dataset_id uuid not null references public.datasets (id) on delete restrict,
  action text not null check (length(btrim(action)) > 0),
  entity_type text not null check (length(btrim(entity_type)) > 0),
  entity_id uuid,
  metadata jsonb not null default '{}'::jsonb
    check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now()
);

create index audit_logs_dataset_created_idx
  on public.audit_logs (dataset_id, created_at desc);

-- -------------------------------------------------- append-only enforcement
create or replace function public.reject_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception '%.% is append-only', tg_table_schema, tg_table_name;
end;
$$;

create trigger snapshots_append_only
  before update or delete on public.snapshots
  for each row execute function public.reject_mutation();

create trigger findings_append_only
  before update or delete on public.findings
  for each row execute function public.reject_mutation();

create trigger audit_logs_append_only
  before update or delete on public.audit_logs
  for each row execute function public.reject_mutation();

-- ------------------------------------------------------------------- access
alter table public.datasets enable row level security;
alter table public.snapshots enable row level security;
alter table public.validation_rules enable row level security;
alter table public.scan_runs enable row level security;
alter table public.findings enable row level security;
alter table public.repair_proposals enable row level security;
alter table public.audit_logs enable row level security;

create policy "datasets read" on public.datasets
  for select to anon, authenticated using (true);
create policy "datasets insert" on public.datasets
  for insert to anon, authenticated with check (true);

create policy "snapshots read" on public.snapshots
  for select to anon, authenticated using (true);
create policy "snapshots insert" on public.snapshots
  for insert to anon, authenticated with check (true);

create policy "validation rules read" on public.validation_rules
  for select to anon, authenticated using (true);
create policy "validation rules insert" on public.validation_rules
  for insert to anon, authenticated with check (true);
create policy "validation rules update" on public.validation_rules
  for update to anon, authenticated using (true) with check (true);

create policy "scan runs read" on public.scan_runs
  for select to anon, authenticated using (true);
create policy "scan runs insert" on public.scan_runs
  for insert to anon, authenticated with check (true);
create policy "scan runs update" on public.scan_runs
  for update to anon, authenticated using (true) with check (true);

create policy "findings read" on public.findings
  for select to anon, authenticated using (true);
create policy "findings insert" on public.findings
  for insert to anon, authenticated with check (true);

create policy "repair proposals read" on public.repair_proposals
  for select to anon, authenticated using (true);
create policy "repair proposals insert" on public.repair_proposals
  for insert to anon, authenticated with check (true);
create policy "repair proposals update" on public.repair_proposals
  for update to anon, authenticated using (true) with check (true);

create policy "audit logs read" on public.audit_logs
  for select to anon, authenticated using (true);
create policy "audit logs insert" on public.audit_logs
  for insert to anon, authenticated with check (true);

-- Table privileges. Mutable tables get column-level UPDATE only; no table has
-- a DELETE grant anywhere in this schema.
grant usage on schema public to anon, authenticated;

grant select, insert on public.datasets to anon, authenticated;
grant select, insert on public.snapshots to anon, authenticated;
grant select, insert on public.validation_rules to anon, authenticated;
grant update (enabled, severity, config)
  on public.validation_rules to anon, authenticated;
grant select, insert on public.scan_runs to anon, authenticated;
grant update (
  status, completed_at, row_count, rules_evaluated, rules_passed,
  rules_failed, summary
) on public.scan_runs to anon, authenticated;
grant select, insert on public.findings to anon, authenticated;
grant select, insert on public.repair_proposals to anon, authenticated;
grant update (
  status, candidate_hash, verification_scan_run_id, published_snapshot_id,
  decided_at
) on public.repair_proposals to anon, authenticated;
grant select, insert on public.audit_logs to anon, authenticated;

-- ------------------------------------------------------------------ storage
insert into storage.buckets (id, name, public)
values ('snapshots', 'snapshots', false)
on conflict (id) do nothing;

create policy "snapshot blobs read" on storage.objects
  for select to anon, authenticated
  using (
    bucket_id = 'snapshots'
    and name ~ '^blobs/[0-9a-f]{64}\.csv$'
  );

create policy "snapshot blobs upload" on storage.objects
  for insert to anon, authenticated
  with check (
    bucket_id = 'snapshots'
    and name ~ '^blobs/[0-9a-f]{64}\.csv$'
  );

-- No UPDATE or DELETE policy exists for the bucket: stored snapshots are immutable.

commit;
