-- Trace · workspace workflows (0002)
-- Apply after 0001_init.sql in the Supabase SQL editor (or via `supabase db push`).
--
-- Adds:
--   * Candidate verification scans: scan_runs.snapshot_id becomes nullable and
--     scan_runs.candidate_hash records which candidate bytes were scanned.
--   * Soft deletion for datasets (datasets.archived_at) so immutable snapshots,
--     findings, and audit history are never destroyed.
--   * Atomic security-definer RPCs used by the browser workflow so multi-row
--     transitions (dataset + snapshot + rules + audit, scan + findings + audit,
--     repair state transitions + publish + audit) commit or roll back together.

begin;

-- ------------------------------------------------------- schema adjustments
alter table public.scan_runs
  alter column snapshot_id drop not null;

alter table public.scan_runs
  add column if not exists candidate_hash text
    check (candidate_hash is null or candidate_hash ~ '^[0-9a-f]{64}$');

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'scan_runs_target_check'
  ) then
    alter table public.scan_runs
      add constraint scan_runs_target_check check (
        (snapshot_id is not null and candidate_hash is null)
        or (snapshot_id is null and candidate_hash is not null)
      );
  end if;
end
$$;

create index if not exists scan_runs_candidate_hash_idx
  on public.scan_runs (candidate_hash)
  where candidate_hash is not null;

alter table public.datasets
  add column if not exists archived_at timestamptz;

create index if not exists datasets_active_created_idx
  on public.datasets (created_at desc)
  where archived_at is null;

-- ------------------------------------------------------ audit helper inline
-- All functions below write audit_logs inside the same transaction.

-- ------------------------------------------------- register_dataset_upload
create or replace function public.register_dataset_upload(
  p_name text,
  p_description text,
  p_source text,
  p_content_hash text,
  p_storage_path text,
  p_row_count integer,
  p_column_schema jsonb,
  p_rules jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_dataset public.datasets;
  v_snapshot public.snapshots;
  v_rule jsonb;
  v_rule_row public.validation_rules;
  v_rules_list jsonb := '[]'::jsonb;
begin
  if p_name is null or length(btrim(p_name)) = 0 then
    raise exception 'Dataset name is required';
  end if;
  if p_content_hash is null or p_content_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid content hash';
  end if;
  if p_storage_path is distinct from ('blobs/' || p_content_hash || '.csv') then
    raise exception 'Storage path must match content hash';
  end if;

  if exists (
    select 1
    from public.snapshots s
    join public.datasets d on d.id = s.dataset_id
    where s.content_hash = p_content_hash
      and d.archived_at is null
  ) then
    raise exception 'duplicate_content' using errcode = '23505';
  end if;

  insert into public.datasets (name, description, source)
  values (
    btrim(p_name),
    coalesce(p_description, ''),
    coalesce(nullif(btrim(p_source), ''), 'csv')
  )
  returning * into v_dataset;

  insert into public.snapshots (
    dataset_id, parent_snapshot_id, restored_from_snapshot_id, version, kind,
    content_hash, storage_path, row_count, column_schema
  )
  values (
    v_dataset.id, null, null, 1, 'upload',
    p_content_hash, p_storage_path,
    greatest(coalesce(p_row_count, 0), 0),
    coalesce(p_column_schema, '[]'::jsonb)
  )
  returning * into v_snapshot;

  for v_rule in
    select value from jsonb_array_elements(coalesce(p_rules, '[]'::jsonb))
  loop
    insert into public.validation_rules (
      dataset_id, rule_type, column_name, config, severity, enabled
    )
    values (
      v_dataset.id,
      v_rule ->> 'ruleType',
      nullif(btrim(coalesce(v_rule ->> 'columnName', '')), ''),
      coalesce(v_rule -> 'config', '{}'::jsonb),
      coalesce(v_rule ->> 'severity', 'error'),
      coalesce((v_rule ->> 'enabled')::boolean, true)
    )
    returning * into v_rule_row;
    v_rules_list := v_rules_list || jsonb_build_array(to_jsonb(v_rule_row));

    insert into public.audit_logs (dataset_id, action, entity_type, entity_id, metadata)
    values (
      v_dataset.id,
      'rule.created',
      'validation_rule',
      v_rule_row.id,
      jsonb_build_object(
        'ruleType', v_rule_row.rule_type,
        'columnName', v_rule_row.column_name,
        'severity', v_rule_row.severity,
        'source', 'default'
      )
    );
  end loop;

  insert into public.audit_logs (dataset_id, action, entity_type, entity_id, metadata)
  values
    (
      v_dataset.id, 'dataset.created', 'dataset', v_dataset.id,
      jsonb_build_object('name', v_dataset.name, 'source', v_dataset.source)
    ),
    (
      v_dataset.id, 'snapshot.uploaded', 'snapshot', v_snapshot.id,
      jsonb_build_object(
        'version', v_snapshot.version,
        'contentHash', v_snapshot.content_hash,
        'rowCount', v_snapshot.row_count
      )
    );

  return jsonb_build_object(
    'dataset', to_jsonb(v_dataset),
    'snapshot', to_jsonb(v_snapshot),
    'rules', v_rules_list
  );
end;
$$;

-- ------------------------------------------------------------ record_scan_run
create or replace function public.record_scan_run(
  p_dataset_id uuid,
  p_snapshot_id uuid,
  p_candidate_hash text,
  p_ruleset_version integer,
  p_row_count integer,
  p_rules_evaluated integer,
  p_rules_passed integer,
  p_rules_failed integer,
  p_summary jsonb,
  p_findings jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_scan public.scan_runs;
  v_finding jsonb;
  v_finding_row public.findings;
  v_findings jsonb := '[]'::jsonb;
  v_status text;
  v_finding_count integer;
begin
  if not exists (select 1 from public.datasets where id = p_dataset_id) then
    raise exception 'Dataset not found';
  end if;
  if p_snapshot_id is not null then
    if not exists (
      select 1 from public.snapshots
      where id = p_snapshot_id and dataset_id = p_dataset_id
    ) then
      raise exception 'Snapshot does not belong to dataset';
    end if;
  end if;
  if (p_snapshot_id is null) = (p_candidate_hash is null) then
    raise exception 'Scan must target exactly one snapshot or candidate hash';
  end if;
  if p_candidate_hash is not null and p_candidate_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid candidate hash';
  end if;

  v_finding_count := coalesce(jsonb_array_length(coalesce(p_findings, '[]'::jsonb)), 0);
  v_status := case when v_finding_count = 0 then 'passed' else 'failed' end;

  insert into public.scan_runs (
    dataset_id, snapshot_id, candidate_hash, ruleset_version, status,
    started_at, completed_at, row_count, rules_evaluated, rules_passed,
    rules_failed, summary
  )
  values (
    p_dataset_id, p_snapshot_id, p_candidate_hash,
    greatest(coalesce(p_ruleset_version, 1), 1),
    v_status, now(), now(),
    greatest(coalesce(p_row_count, 0), 0),
    greatest(coalesce(p_rules_evaluated, 0), 0),
    greatest(coalesce(p_rules_passed, 0), 0),
    greatest(coalesce(p_rules_failed, 0), 0),
    coalesce(p_summary, '{"bySeverity":{"error":0,"warning":0,"info":0}}'::jsonb)
  )
  returning * into v_scan;

  for v_finding in
    select value from jsonb_array_elements(coalesce(p_findings, '[]'::jsonb))
  loop
    insert into public.findings (
      scan_run_id, rule_id, title, explanation, severity,
      affected_row_count, evidence
    )
    values (
      v_scan.id,
      nullif(v_finding ->> 'ruleId', '')::uuid,
      v_finding ->> 'title',
      coalesce(v_finding ->> 'explanation', ''),
      coalesce(v_finding ->> 'severity', 'error'),
      greatest(coalesce((v_finding ->> 'affectedRowCount')::integer, 0), 0),
      coalesce(v_finding -> 'evidence', '{}'::jsonb)
    )
    returning * into v_finding_row;
    v_findings := v_findings || jsonb_build_array(to_jsonb(v_finding_row));
  end loop;

  insert into public.audit_logs (dataset_id, action, entity_type, entity_id, metadata)
  values
    (
      p_dataset_id, 'scan.started', 'scan_run', v_scan.id,
      jsonb_build_object('snapshotId', p_snapshot_id, 'candidateHash', p_candidate_hash)
    ),
    (
      p_dataset_id, 'scan.completed', 'scan_run', v_scan.id,
      jsonb_build_object(
        'status', v_status,
        'rulesEvaluated', v_scan.rules_evaluated,
        'rulesFailed', v_scan.rules_failed,
        'findings', v_finding_count,
        'candidateHash', p_candidate_hash
      )
    );

  return jsonb_build_object('scanRun', to_jsonb(v_scan), 'findings', v_findings);
end;
$$;

-- ------------------------------------------------------ create_validation_rule
create or replace function public.create_validation_rule(
  p_dataset_id uuid,
  p_rule_type text,
  p_column_name text,
  p_config jsonb,
  p_severity text,
  p_enabled boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_rule public.validation_rules;
begin
  if not exists (
    select 1 from public.datasets where id = p_dataset_id and archived_at is null
  ) then
    raise exception 'Dataset not found';
  end if;

  insert into public.validation_rules (
    dataset_id, rule_type, column_name, config, severity, enabled
  )
  values (
    p_dataset_id,
    p_rule_type,
    nullif(btrim(coalesce(p_column_name, '')), ''),
    coalesce(p_config, '{}'::jsonb),
    coalesce(p_severity, 'error'),
    coalesce(p_enabled, true)
  )
  returning * into v_rule;

  insert into public.audit_logs (dataset_id, action, entity_type, entity_id, metadata)
  values (
    p_dataset_id, 'rule.created', 'validation_rule', v_rule.id,
    jsonb_build_object(
      'ruleType', v_rule.rule_type,
      'columnName', v_rule.column_name,
      'severity', v_rule.severity,
      'config', v_rule.config
    )
  );

  return to_jsonb(v_rule);
end;
$$;

-- ------------------------------------------------------ update_validation_rule
create or replace function public.update_validation_rule(
  p_rule_id uuid,
  p_enabled boolean,
  p_severity text,
  p_config jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_rule public.validation_rules;
begin
  select * into v_rule from public.validation_rules where id = p_rule_id for update;
  if not found then
    raise exception 'Validation rule not found';
  end if;

  update public.validation_rules
  set enabled = coalesce(p_enabled, enabled),
      severity = coalesce(p_severity, severity),
      config = coalesce(p_config, config)
  where id = p_rule_id
  returning * into v_rule;

  insert into public.audit_logs (dataset_id, action, entity_type, entity_id, metadata)
  values (
    v_rule.dataset_id, 'rule.updated', 'validation_rule', v_rule.id,
    jsonb_build_object(
      'ruleType', v_rule.rule_type,
      'columnName', v_rule.column_name,
      'severity', v_rule.severity,
      'enabled', v_rule.enabled
    )
  );

  return to_jsonb(v_rule);
end;
$$;

-- ------------------------------------------------------ create_repair_proposal
create or replace function public.create_repair_proposal(
  p_dataset_id uuid,
  p_base_snapshot_id uuid,
  p_operations jsonb,
  p_candidate_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_head uuid;
  v_proposal public.repair_proposals;
  v_operation jsonb;
begin
  if p_operations is null
     or jsonb_typeof(p_operations) <> 'array'
     or jsonb_array_length(p_operations) = 0 then
    raise exception 'Repair proposal needs at least one operation';
  end if;
  if p_candidate_hash is null or p_candidate_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid candidate hash';
  end if;

  for v_operation in
    select value from jsonb_array_elements(p_operations)
  loop
    if coalesce(v_operation ->> 'type', '') not in (
      'trim_whitespace', 'normalize_date', 'remove_exact_duplicates'
    ) then
      raise exception 'Unsupported repair operation';
    end if;
  end loop;

  select id into v_head
  from public.snapshots
  where dataset_id = p_dataset_id
  order by version desc
  limit 1;

  if v_head is null then
    raise exception 'Dataset has no snapshots';
  end if;
  if v_head <> p_base_snapshot_id then
    raise exception 'base snapshot is no longer the current head';
  end if;

  insert into public.repair_proposals (
    dataset_id, base_snapshot_id, operations, candidate_hash, status
  )
  values (
    p_dataset_id, p_base_snapshot_id, p_operations, p_candidate_hash, 'proposed'
  )
  returning * into v_proposal;

  insert into public.audit_logs (dataset_id, action, entity_type, entity_id, metadata)
  values (
    p_dataset_id, 'repair.proposed', 'repair_proposal', v_proposal.id,
    jsonb_build_object(
      'baseSnapshotId', p_base_snapshot_id,
      'operations', p_operations,
      'candidateHash', p_candidate_hash
    )
  );

  return to_jsonb(v_proposal);
end;
$$;

-- ------------------------------------------------ record_repair_verification
create or replace function public.record_repair_verification(
  p_proposal_id uuid,
  p_candidate_hash text,
  p_verification_scan_run_id uuid,
  p_verified boolean,
  p_checks jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_proposal public.repair_proposals;
  v_scan public.scan_runs;
begin
  select * into v_proposal
  from public.repair_proposals
  where id = p_proposal_id
  for update;
  if not found then
    raise exception 'Repair proposal not found';
  end if;
  if v_proposal.status <> 'proposed' then
    raise exception 'Only proposed repairs can be verified';
  end if;
  if p_candidate_hash is null or p_candidate_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid candidate hash';
  end if;

  select * into v_scan from public.scan_runs where id = p_verification_scan_run_id;
  if not found then
    raise exception 'Verification scan not found';
  end if;
  if v_scan.dataset_id <> v_proposal.dataset_id
     or v_scan.snapshot_id is not null
     or v_scan.candidate_hash is distinct from p_candidate_hash then
    raise exception 'Verification scan does not match candidate';
  end if;
  if v_proposal.candidate_hash is not null
     and v_proposal.candidate_hash <> p_candidate_hash then
    raise exception 'candidate_mismatch';
  end if;

  update public.repair_proposals
  set candidate_hash = p_candidate_hash,
      verification_scan_run_id = p_verification_scan_run_id,
      status = case when coalesce(p_verified, false) then 'verified' else 'proposed' end
  where id = p_proposal_id
  returning * into v_proposal;

  insert into public.audit_logs (dataset_id, action, entity_type, entity_id, metadata)
  values (
    v_proposal.dataset_id,
    case when coalesce(p_verified, false) then 'repair.verified' else 'repair.verification_failed' end,
    'repair_proposal',
    v_proposal.id,
    jsonb_build_object(
      'candidateHash', p_candidate_hash,
      'verificationScanRunId', p_verification_scan_run_id,
      'verified', coalesce(p_verified, false),
      'checks', coalesce(p_checks, '[]'::jsonb)
    )
  );

  return to_jsonb(v_proposal);
end;
$$;

-- ----------------------------------------------------- decide_repair_proposal
create or replace function public.decide_repair_proposal(
  p_proposal_id uuid,
  p_decision text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_proposal public.repair_proposals;
begin
  select * into v_proposal
  from public.repair_proposals
  where id = p_proposal_id
  for update;
  if not found then
    raise exception 'Repair proposal not found';
  end if;

  if p_decision = 'approved' then
    if v_proposal.status <> 'verified' then
      raise exception 'Only verified proposals can be approved';
    end if;
  elsif p_decision = 'rejected' then
    if v_proposal.status not in ('proposed', 'verified', 'approved') then
      raise exception 'Proposal cannot be rejected from status %', v_proposal.status;
    end if;
  else
    raise exception 'Invalid decision';
  end if;

  update public.repair_proposals
  set status = p_decision,
      decided_at = now()
  where id = p_proposal_id
  returning * into v_proposal;

  insert into public.audit_logs (dataset_id, action, entity_type, entity_id, metadata)
  values (
    v_proposal.dataset_id,
    case when p_decision = 'approved' then 'repair.approved' else 'repair.rejected' end,
    'repair_proposal',
    v_proposal.id,
    jsonb_build_object(
      'decidedAt', v_proposal.decided_at,
      'operations', v_proposal.operations,
      'candidateHash', v_proposal.candidate_hash
    )
  );

  return to_jsonb(v_proposal);
end;
$$;

-- -------------------------------------------------------- mark_proposal_stale
create or replace function public.mark_proposal_stale(p_proposal_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_proposal public.repair_proposals;
begin
  select * into v_proposal
  from public.repair_proposals
  where id = p_proposal_id
  for update;
  if not found then
    raise exception 'Repair proposal not found';
  end if;
  if v_proposal.status in ('stale', 'rejected', 'published') then
    return to_jsonb(v_proposal);
  end if;

  update public.repair_proposals
  set status = 'stale',
      decided_at = now()
  where id = p_proposal_id
  returning * into v_proposal;

  insert into public.audit_logs (dataset_id, action, entity_type, entity_id, metadata)
  values (
    v_proposal.dataset_id, 'repair.stale', 'repair_proposal', v_proposal.id,
    jsonb_build_object('reason', 'base snapshot is no longer the current head')
  );

  return to_jsonb(v_proposal);
end;
$$;

-- ----------------------------------------------------- publish_repair_proposal
create or replace function public.publish_repair_proposal(
  p_proposal_id uuid,
  p_candidate_hash text,
  p_row_count integer,
  p_column_schema jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_proposal public.repair_proposals;
  v_head public.snapshots;
  v_new public.snapshots;
begin
  select * into v_proposal
  from public.repair_proposals
  where id = p_proposal_id
  for update;
  if not found then
    raise exception 'Repair proposal not found';
  end if;
  if v_proposal.status <> 'approved' then
    raise exception 'Only approved proposals can be published';
  end if;
  if p_candidate_hash is null or p_candidate_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid candidate hash';
  end if;
  if v_proposal.candidate_hash is null
     or v_proposal.candidate_hash <> p_candidate_hash then
    raise exception 'candidate_mismatch';
  end if;

  select * into v_head
  from public.snapshots
  where dataset_id = v_proposal.dataset_id
  order by version desc
  limit 1;
  if not found then
    raise exception 'Dataset has no snapshots';
  end if;

  if v_head.id <> v_proposal.base_snapshot_id then
    update public.repair_proposals
    set status = 'stale',
        decided_at = now()
    where id = v_proposal.id
    returning * into v_proposal;

    insert into public.audit_logs (dataset_id, action, entity_type, entity_id, metadata)
    values (
      v_proposal.dataset_id, 'repair.stale', 'repair_proposal', v_proposal.id,
      jsonb_build_object(
        'reason', 'base snapshot is no longer the current head',
        'headSnapshotId', v_head.id
      )
    );

    return jsonb_build_object('status', 'stale', 'proposal', to_jsonb(v_proposal));
  end if;

  insert into public.snapshots (
    dataset_id, parent_snapshot_id, restored_from_snapshot_id, version, kind,
    content_hash, storage_path, row_count, column_schema
  )
  values (
    v_proposal.dataset_id,
    v_head.id,
    null,
    v_head.version + 1,
    'publish',
    p_candidate_hash,
    'blobs/' || p_candidate_hash || '.csv',
    greatest(coalesce(p_row_count, 0), 0),
    coalesce(p_column_schema, '[]'::jsonb)
  )
  returning * into v_new;

  update public.repair_proposals
  set status = 'published',
      published_snapshot_id = v_new.id,
      decided_at = coalesce(decided_at, now())
  where id = v_proposal.id
  returning * into v_proposal;

  with stale_rows as (
    update public.repair_proposals
    set status = 'stale',
        decided_at = now()
    where dataset_id = v_proposal.dataset_id
      and id <> v_proposal.id
      and status in ('proposed', 'verified', 'approved')
      and base_snapshot_id <> v_new.id
    returning id
  )
  insert into public.audit_logs (dataset_id, action, entity_type, entity_id, metadata)
  select
    v_proposal.dataset_id,
    'repair.stale',
    'repair_proposal',
    id,
    jsonb_build_object('reason', 'new snapshot published', 'snapshotId', v_new.id)
  from stale_rows;

  insert into public.audit_logs (dataset_id, action, entity_type, entity_id, metadata)
  values (
    v_proposal.dataset_id, 'snapshot.published', 'snapshot', v_new.id,
    jsonb_build_object(
      'version', v_new.version,
      'contentHash', p_candidate_hash,
      'proposalId', v_proposal.id,
      'rowCount', v_new.row_count,
      'parentSnapshotId', v_head.id
    )
  );

  return jsonb_build_object(
    'status', 'published',
    'proposal', to_jsonb(v_proposal),
    'snapshot', to_jsonb(v_new)
  );
end;
$$;

-- ------------------------------------------------------------ rollback_dataset
create or replace function public.rollback_dataset(
  p_dataset_id uuid,
  p_target_snapshot_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_head public.snapshots;
  v_target public.snapshots;
  v_new public.snapshots;
begin
  select * into v_head
  from public.snapshots
  where dataset_id = p_dataset_id
  order by version desc
  limit 1;
  if not found then
    raise exception 'Dataset has no snapshots';
  end if;

  select * into v_target
  from public.snapshots
  where id = p_target_snapshot_id and dataset_id = p_dataset_id;
  if not found then
    raise exception 'Target snapshot does not belong to dataset';
  end if;
  if v_target.id = v_head.id then
    raise exception 'Target snapshot is already the latest version';
  end if;

  insert into public.snapshots (
    dataset_id, parent_snapshot_id, restored_from_snapshot_id, version, kind,
    content_hash, storage_path, row_count, column_schema
  )
  values (
    p_dataset_id,
    v_head.id,
    v_target.id,
    v_head.version + 1,
    'rollback',
    v_target.content_hash,
    v_target.storage_path,
    v_target.row_count,
    v_target.column_schema
  )
  returning * into v_new;

  with stale_rows as (
    update public.repair_proposals
    set status = 'stale',
        decided_at = now()
    where dataset_id = p_dataset_id
      and status in ('proposed', 'verified', 'approved')
    returning id
  )
  insert into public.audit_logs (dataset_id, action, entity_type, entity_id, metadata)
  select
    p_dataset_id,
    'repair.stale',
    'repair_proposal',
    id,
    jsonb_build_object('reason', 'dataset rolled back', 'snapshotId', v_new.id)
  from stale_rows;

  insert into public.audit_logs (dataset_id, action, entity_type, entity_id, metadata)
  values (
    p_dataset_id, 'snapshot.rolled_back', 'snapshot', v_new.id,
    jsonb_build_object(
      'version', v_new.version,
      'restoredFromSnapshotId', v_target.id,
      'restoredFromVersion', v_target.version,
      'contentHash', v_target.content_hash
    )
  );

  return to_jsonb(v_new);
end;
$$;

-- -------------------------------------------------------------- archive_dataset
create or replace function public.archive_dataset(p_dataset_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_dataset public.datasets;
  v_snapshot_count integer;
begin
  select * into v_dataset
  from public.datasets
  where id = p_dataset_id
  for update;
  if not found then
    raise exception 'Dataset not found';
  end if;

  if v_dataset.archived_at is null then
    update public.datasets
    set archived_at = now()
    where id = p_dataset_id
    returning * into v_dataset;

    select count(*) into v_snapshot_count
    from public.snapshots
    where dataset_id = p_dataset_id;

    insert into public.audit_logs (dataset_id, action, entity_type, entity_id, metadata)
    values (
      p_dataset_id, 'dataset.archived', 'dataset', p_dataset_id,
      jsonb_build_object(
        'name', v_dataset.name,
        'snapshotsRetained', v_snapshot_count,
        'note', 'Soft delete: immutable snapshots, findings, and audit history are retained.'
      )
    );
  end if;

  return to_jsonb(v_dataset);
end;
$$;

-- ---------------------------------------------------- discard_unreferenced_blob
-- Best-effort cleanup for a blob whose dataset registration failed. Never
-- deletes a blob referenced by any snapshot, preserving immutable history.
create or replace function public.discard_unreferenced_blob(p_storage_path text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_deleted integer := 0;
begin
  if p_storage_path is null or p_storage_path !~ '^blobs/[0-9a-f]{64}\.csv$' then
    raise exception 'Invalid blob path';
  end if;
  if exists (select 1 from public.snapshots where storage_path = p_storage_path) then
    return false;
  end if;
  begin
    delete from storage.objects
    where bucket_id = 'snapshots' and name = p_storage_path;
    get diagnostics v_deleted = row_count;
  exception
    when insufficient_privilege then
      return false;
  end;
  return v_deleted > 0;
end;
$$;

-- ------------------------------------------------------------------- execute
revoke execute on function public.register_dataset_upload(text, text, text, text, text, integer, jsonb, jsonb) from public;
revoke execute on function public.record_scan_run(uuid, uuid, text, integer, integer, integer, integer, integer, jsonb, jsonb) from public;
revoke execute on function public.create_validation_rule(uuid, text, text, jsonb, text, boolean) from public;
revoke execute on function public.update_validation_rule(uuid, boolean, text, jsonb) from public;
revoke execute on function public.create_repair_proposal(uuid, uuid, jsonb, text) from public;
revoke execute on function public.record_repair_verification(uuid, text, uuid, boolean, jsonb) from public;
revoke execute on function public.decide_repair_proposal(uuid, text) from public;
revoke execute on function public.mark_proposal_stale(uuid) from public;
revoke execute on function public.publish_repair_proposal(uuid, text, integer, jsonb) from public;
revoke execute on function public.rollback_dataset(uuid, uuid) from public;
revoke execute on function public.archive_dataset(uuid) from public;
revoke execute on function public.discard_unreferenced_blob(text) from public;

grant execute on function public.register_dataset_upload(text, text, text, text, text, integer, jsonb, jsonb) to anon, authenticated;
grant execute on function public.record_scan_run(uuid, uuid, text, integer, integer, integer, integer, integer, jsonb, jsonb) to anon, authenticated;
grant execute on function public.create_validation_rule(uuid, text, text, jsonb, text, boolean) to anon, authenticated;
grant execute on function public.update_validation_rule(uuid, boolean, text, jsonb) to anon, authenticated;
grant execute on function public.create_repair_proposal(uuid, uuid, jsonb, text) to anon, authenticated;
grant execute on function public.record_repair_verification(uuid, text, uuid, boolean, jsonb) to anon, authenticated;
grant execute on function public.decide_repair_proposal(uuid, text) to anon, authenticated;
grant execute on function public.mark_proposal_stale(uuid) to anon, authenticated;
grant execute on function public.publish_repair_proposal(uuid, text, integer, jsonb) to anon, authenticated;
grant execute on function public.rollback_dataset(uuid, uuid) to anon, authenticated;
grant execute on function public.archive_dataset(uuid) to anon, authenticated;
grant execute on function public.discard_unreferenced_blob(text) to anon, authenticated;

commit;
