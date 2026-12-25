-- مقر فريق AI — توزيع مهام الرئيس Muse بنطاق محدد
-- =====================================================================
-- ترحيل idempotent لمشروع ai-team-hq بعد task-approvals.sql
-- وtask-evidence.sql وtask-proposals.sql. لا يُطبق تلقائيًا؛ Ali
-- يلصقه مرة واحدة في SQL Editor بعد التحقق من المشروع والبصمة
-- وأول/آخر سطر، ثم يُنشر muse-bridge المحدث.
--
-- النموذج:
-- - Muse الرئيس (مساعد رئيس المشروع Ali) يوزع مهمة داخلية آمنة
--   مباشرة لعضو متصل ومراجع مستقل، بلا فولدر/ملفات/فعل خارجي.
--   تظهر created_by/distributed_by = muse، لا Ali.
-- - أي تنفيذ بفولدر/ملفات/إرسال/نشر/صرف/حساب لا يمر هنا أبدًا:
--   يبقى اقتراح مهمة حاليًا ببوابة نائب مستقل إن كان المقترح Muse،
--   ولا يصبح بطاقة قابلة للاستلام إلا باعتماد Ali مرة واحدة.
-- - تعديل نطاق الداخلية يرفع scope_version ويبطل GO/الاعتماد
--   السابق ويوقف claim. إعادة الإسناد والإلغاء قبل الاستلام فقط،
--   وبأحداث أدلة append-only؛ بعد الاستلام/التسليم لا حذف ولا
--   إعادة كتابة تاريخ.
-- - RPCs هنا service_role وحده؛ الجسر يفرض سر كرسي muse قبلها.
--   Instinct/Antigravity لا يوزعان باسم الرئيس، ومسار اقتراح
--   العضو الحالي يبقى لهم. لا دالة هنا تعتمد مهمة باسم Ali أو
--   تنفذ فعلًا خارجيًا.

begin;

alter table public.tasks
  add column if not exists created_by_seat_id text
    references public.seats(id) on delete set null,
  add column if not exists distributed_by_seat_id text
    references public.seats(id) on delete set null,
  add column if not exists distribution_kind text not null default 'ali',
  add column if not exists distribution_client_request_id text,
  add column if not exists due_at timestamptz,
  add column if not exists suggested_lease_seconds int,
  add column if not exists stop_conditions text not null default '',
  add column if not exists evidence_required text not null default '',
  add column if not exists cancelled_at timestamptz,
  add column if not exists cancellation_reason text not null default '';

alter table public.tasks
  drop constraint if exists tasks_distribution_kind_check,
  drop constraint if exists tasks_suggested_lease_check,
  drop constraint if exists tasks_distribution_lengths_check,
  drop constraint if exists tasks_president_internal_check,
  drop constraint if exists tasks_cancelled_check;
alter table public.tasks
  add constraint tasks_distribution_kind_check
    check (distribution_kind in ('ali','president_internal','proposal')),
  add constraint tasks_suggested_lease_check
    check (suggested_lease_seconds is null
      or suggested_lease_seconds between 60 and 86400),
  add constraint tasks_distribution_lengths_check
    check (
      char_length(coalesce(distribution_client_request_id, '')) <= 120
      and char_length(stop_conditions) <= 3000
      and char_length(evidence_required) <= 3000
      and char_length(cancellation_reason) <= 2000
    ),
  add constraint tasks_president_internal_check
    check (
      distribution_kind <> 'president_internal'
      or (
        created_by_seat_id = 'muse'
        and distributed_by_seat_id = 'muse'
        and scope_kind = 'internal'
        and workspace_path = ''
        and workspace_access = 'none'
        and external_actions = ''
        and approval_status = 'not_required'
      )
    ),
  add constraint tasks_cancelled_check
    check (
      (cancelled_at is null and status <> 'ملغاة')
      or (cancelled_at is not null and status = 'ملغاة'
          and claimed_by_seat_id is null)
    );

-- حالة الإلغاء الداخلية دون فقد الحالات القائمة.
do $$
declare
  c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.tasks'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%بانتظار الاعتماد%'
      and pg_get_constraintdef(oid) not like '%ملغاة%'
  loop
    execute format('alter table public.tasks drop constraint %I', c.conname);
  end loop;
end;
$$;
alter table public.tasks
  drop constraint if exists tasks_status_check_v3;
alter table public.tasks
  add constraint tasks_status_check_v3
  check (status in (
    'جديدة','مسندة','قيد التنفيذ','بانتظار الرد','بانتظار الاعتماد',
    'منجزة','مرفوضة','ملغاة'));

create unique index if not exists tasks_distribution_client_request_uidx
  on public.tasks(distributed_by_seat_id, distribution_client_request_id)
  where distribution_client_request_id is not null;
create index if not exists tasks_distributed_by_idx
  on public.tasks(distributed_by_seat_id, created_at desc)
  where distributed_by_seat_id is not null;

-- أحداث التوزيع/إعادة الإسناد/الإلغاء في سجل الأدلة نفسه.
alter table public.task_evidence_events
  drop constraint if exists task_evidence_action_check;
alter table public.task_evidence_events
  add constraint task_evidence_action_check
  check (action in (
    'claim','submit','review','approval','scope',
    'distribute','reassign','cancel'));

-- مهمة محولة من اقتراح تحمل مقترحها منشئًا/موزعًا، فلا تظهر من Ali
-- إن كان المقترح Muse؛ اعتماد التحويل نفسه يبقى قرار Ali في
-- decide_hq_task_proposal وأدلة الاقتراح.
create or replace function public.hq_fill_task_distribution_origin()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_proposer text;
begin
  if new.source_proposal_id is not null
     and (new.created_by_seat_id is null
          or new.distributed_by_seat_id is null
          or new.distribution_kind = 'ali') then
    select proposer_seat_id into v_proposer
    from public.task_proposals
    where id = new.source_proposal_id;
    if v_proposer is not null then
      new.created_by_seat_id := coalesce(new.created_by_seat_id, v_proposer);
      new.distributed_by_seat_id :=
        coalesce(new.distributed_by_seat_id, v_proposer);
      new.distribution_kind := 'proposal';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists tasks_fill_distribution_origin on public.tasks;
create trigger tasks_fill_distribution_origin
  before insert on public.tasks
  for each row execute function public.hq_fill_task_distribution_origin();
revoke execute on function public.hq_fill_task_distribution_origin()
  from public, anon, authenticated, service_role;

-- الملغاة تاريخ محفوظ: لا استلام ولا إحياء بتعديل حالة/نطاق.
create or replace function public.hq_guard_cancelled_task()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.cancelled_at is not null then
    if new.status is distinct from 'ملغاة'
       or new.claimed_by_seat_id is not null
       or new.scope_version is distinct from old.scope_version
       or new.assignee_seat_id is distinct from old.assignee_seat_id
       or new.reviewer_seat_id is distinct from old.reviewer_seat_id then
      raise exception 'task_cancelled_immutable';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists tasks_guard_cancelled on public.tasks;
create trigger tasks_guard_cancelled
  before update on public.tasks
  for each row execute function public.hq_guard_cancelled_task();
revoke execute on function public.hq_guard_cancelled_task()
  from public, anon, authenticated, service_role;

-- تصحيح فاعل أحداث النطاق: إنشاء/تعديل من الجسر (بلا auth.uid)
-- لمهمة موزعة من Muse يُنسب إلى Muse، وتعديل Ali من الواجهة
-- (auth.uid حاضر) يُنسب إلى Ali، وقرار الاعتماد دائمًا Ali وحده.
create or replace function public.hq_log_task_scope_evidence()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_action text;
  v_decision text := '';
  v_summary text;
  v_actor_seat text := '';
  v_actor_label text := 'Ali';
begin
  if tg_op = 'INSERT' then
    v_action := 'scope';
    v_decision := case
      when new.approval_status = 'pending' then 'pending'
      else 'not_required' end;
    v_summary := 'أُنشئت المهمة بنسخة نطاق ' || new.scope_version ||
      ' وحالة اعتماد ' || new.approval_status ||
      case when new.distributed_by_seat_id is not null
        then '، موزعة من ' || new.distributed_by_seat_id || '.'
        else '.' end;
    if auth.uid() is null and new.distributed_by_seat_id is not null then
      v_actor_seat := new.distributed_by_seat_id;
      v_actor_label := case new.distributed_by_seat_id
        when 'muse' then 'Muse' else new.distributed_by_seat_id end;
    end if;
  elsif new.scope_version is distinct from old.scope_version then
    v_action := 'scope';
    v_decision := case
      when new.approval_status = 'pending' then 'pending'
      else 'not_required' end;
    v_summary := 'تغيّرت نسخة النطاق من ' || old.scope_version ||
      ' إلى ' || new.scope_version ||
      '؛ الاعتماد وGO السابقان لا يسريان على النسخة الجديدة.';
    if auth.uid() is null and new.distributed_by_seat_id is not null then
      v_actor_seat := new.distributed_by_seat_id;
      v_actor_label := case new.distributed_by_seat_id
        when 'muse' then 'Muse' else new.distributed_by_seat_id end;
    end if;
  elsif new.approval_status is distinct from old.approval_status
        or new.approved_scope_version is distinct from old.approved_scope_version then
    v_action := 'approval';
    v_decision := case new.approval_status
      when 'approved' then 'approve_once'
      when 'changes_requested' then 'changes'
      when 'rejected' then 'reject'
      when 'pending' then 'pending'
      else 'not_required' end;
    v_summary := 'قرار اعتماد Ali على نسخة النطاق ' || new.scope_version ||
      ': ' || new.approval_status || '.';
  else
    return new;
  end if;

  insert into public.task_evidence_events (
    task_id, attempted_task_id, project_id,
    actor_seat_id, actor_label, action, outcome, error_code, decision,
    scope_version, claim_version, artifact_ref, artifact_version, summary
  ) values (
    new.id, new.id::text, new.project_id,
    v_actor_seat, v_actor_label, v_action, 'success', '', v_decision,
    new.scope_version, new.claim_version,
    new.artifact_ref, new.artifact_version, left(v_summary, 500)
  );
  return new;
end;
$$;
revoke execute on function public.hq_log_task_scope_evidence()
  from public, anon, authenticated, service_role;

create or replace function public.hq_validate_president_distribution(
  p_project_id text,
  p_title text,
  p_goal text,
  p_description text,
  p_acceptance_criteria text,
  p_executor_seat_id text,
  p_reviewer_seat_id text,
  p_scope_boundaries text,
  p_expected_result text,
  p_artifact_plan text,
  p_due_at timestamptz,
  p_suggested_lease_seconds int,
  p_stop_conditions text,
  p_evidence_required text
)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.projects where id = p_project_id) then
    raise exception 'room_not_found';
  end if;
  if char_length(trim(coalesce(p_title, ''))) not between 8 and 200
     or char_length(trim(coalesce(p_goal, ''))) < 20
     or char_length(trim(coalesce(p_description, ''))) < 30
     or char_length(trim(coalesce(p_acceptance_criteria, ''))) < 30
     or char_length(trim(coalesce(p_scope_boundaries, ''))) < 20
     or char_length(trim(coalesce(p_expected_result, ''))) < 15
     or char_length(trim(coalesce(p_artifact_plan, ''))) < 20
     or char_length(trim(coalesce(p_stop_conditions, ''))) < 20
     or char_length(trim(coalesce(p_evidence_required, ''))) < 15 then
    raise exception 'distribution_scope_incomplete';
  end if;
  if p_executor_seat_id is null or p_reviewer_seat_id is null
     or p_executor_seat_id = p_reviewer_seat_id then
    raise exception 'reviewer_is_executor';
  end if;
  if not exists (
       select 1 from public.seats
       where id = p_executor_seat_id and enabled = true
         and connection_status = 'connected')
     or not exists (
       select 1 from public.seats
       where id = p_reviewer_seat_id and enabled = true
         and connection_status = 'connected') then
    raise exception 'distribution_seat_not_connected';
  end if;
  if p_due_at is not null and p_due_at <= now() then
    raise exception 'distribution_due_invalid';
  end if;
  if p_suggested_lease_seconds is not null
     and p_suggested_lease_seconds not between 60 and 86400 then
    raise exception 'distribution_lease_invalid';
  end if;
end;
$$;
revoke execute on function public.hq_validate_president_distribution(
  text,text,text,text,text,text,text,text,text,text,timestamptz,int,text,text)
  from public, anon, authenticated, service_role;

create or replace function public.distribute_hq_internal_task(
  p_distributed_by_seat_id text,
  p_client_request_id text,
  p_project_id text,
  p_title text,
  p_goal text,
  p_description text,
  p_acceptance_criteria text,
  p_executor_seat_id text,
  p_reviewer_seat_id text,
  p_scope_boundaries text,
  p_expected_result text,
  p_artifact_plan text,
  p_due_at timestamptz default null,
  p_suggested_lease_seconds int default 3600,
  p_stop_conditions text default '',
  p_evidence_required text default ''
)
returns public.tasks
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task public.tasks;
  v_existing public.tasks;
begin
  if p_distributed_by_seat_id is distinct from 'muse' then
    raise exception 'distribute_muse_only';
  end if;
  if char_length(trim(coalesce(p_client_request_id, ''))) not between 8 and 120 then
    raise exception 'distribution_client_request_id_required';
  end if;
  perform public.hq_validate_president_distribution(
    p_project_id, p_title, p_goal, p_description, p_acceptance_criteria,
    p_executor_seat_id, p_reviewer_seat_id, p_scope_boundaries,
    p_expected_result, p_artifact_plan, p_due_at,
    p_suggested_lease_seconds, p_stop_conditions, p_evidence_required);

  select * into v_existing from public.tasks
  where distributed_by_seat_id = 'muse'
    and distribution_client_request_id = trim(p_client_request_id);
  if found then
    if v_existing.project_id is distinct from p_project_id
       or v_existing.title is distinct from trim(p_title)
       or v_existing.assignee_seat_id is distinct from p_executor_seat_id
       or v_existing.reviewer_seat_id is distinct from p_reviewer_seat_id
       or v_existing.distribution_kind <> 'president_internal' then
      raise exception 'distribution_client_request_conflict';
    end if;
    return v_existing;
  end if;

  insert into public.tasks (
    project_id, title, description, acceptance_criteria, status,
    assignee_seat_id, scope_kind, workspace_path, workspace_access,
    scope_files, external_actions, expected_result, reviewer_seat_id,
    scope_version, approval_status, created_by_seat_id,
    distributed_by_seat_id, distribution_kind,
    distribution_client_request_id, due_at, suggested_lease_seconds,
    stop_conditions, evidence_required
  ) values (
    p_project_id, trim(p_title),
    concat_ws(E'\n\n',
      'الهدف: ' || trim(p_goal),
      trim(p_description),
      'حدود النطاق الداخلية: ' || trim(p_scope_boundaries),
      'خطة artifact: ' || trim(p_artifact_plan),
      'الأدلة المطلوبة: ' || trim(p_evidence_required),
      'شروط الإيقاف: ' || trim(p_stop_conditions),
      'لا فولدر ولا ملفات ولا إرسال/نشر/صرف/تغيير حساب في هذه المهمة الداخلية. أي توسيع يحتاج اقتراح تنفيذ واعتماد Ali مرة واحدة.'),
    trim(p_acceptance_criteria), 'مسندة',
    p_executor_seat_id, 'internal', '', 'none',
    '', '', trim(p_expected_result), p_reviewer_seat_id,
    1, 'not_required', 'muse',
    'muse', 'president_internal',
    trim(p_client_request_id), p_due_at,
    coalesce(p_suggested_lease_seconds, 3600),
    trim(p_stop_conditions), trim(p_evidence_required)
  )
  returning * into v_task;

  insert into public.task_evidence_events (
    task_id, attempted_task_id, project_id, actor_seat_id, actor_label,
    action, outcome, error_code, decision, scope_version, claim_version,
    artifact_ref, artifact_version, summary
  ) values (
    v_task.id, v_task.id::text, v_task.project_id, 'muse', 'Muse',
    'distribute', 'success', '', 'not_required', v_task.scope_version, 0,
    '', '',
    left('وزّع Muse الرئيس مهمة داخلية آمنة على ' ||
      p_executor_seat_id || ' بمراجعة مستقلة من ' ||
      p_reviewer_seat_id || '؛ لا فولدر ولا فعل خارجي ولا اعتماد Ali مطلوب لهذا النطاق الداخلي.', 500)
  );
  perform public.hq_log_task_activity(
    v_task.project_id, 'Muse', 'توزيع مهمة داخلية',
    'وزّع Muse الرئيس «' || v_task.title || '» على ' ||
    p_executor_seat_id || ' بمراجعة ' || p_reviewer_seat_id ||
    ' ضمن نطاق داخلي محدد؛ لا تنفيذ خارجي من مجرد التوزيع.');
  return v_task;
end;
$$;

create or replace function public.update_hq_president_task_scope(
  p_task_id uuid,
  p_expected_scope_version int,
  p_project_id text,
  p_title text,
  p_goal text,
  p_description text,
  p_acceptance_criteria text,
  p_executor_seat_id text,
  p_reviewer_seat_id text,
  p_scope_boundaries text,
  p_expected_result text,
  p_artifact_plan text,
  p_due_at timestamptz default null,
  p_suggested_lease_seconds int default 3600,
  p_stop_conditions text default '',
  p_evidence_required text default ''
)
returns public.tasks
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old public.tasks;
  v_task public.tasks;
begin
  select * into v_old from public.tasks where id = p_task_id for update;
  if not found then raise exception 'task_not_found'; end if;
  if v_old.distribution_kind <> 'president_internal'
     or v_old.distributed_by_seat_id is distinct from 'muse' then
    raise exception 'president_task_only';
  end if;
  if v_old.cancelled_at is not null or v_old.status in ('منجزة','ملغاة') then
    raise exception 'task_closed';
  end if;
  if p_expected_scope_version is distinct from v_old.scope_version then
    raise exception 'scope_version_mismatch';
  end if;
  perform public.hq_validate_president_distribution(
    p_project_id, p_title, p_goal, p_description, p_acceptance_criteria,
    p_executor_seat_id, p_reviewer_seat_id, p_scope_boundaries,
    p_expected_result, p_artifact_plan, p_due_at,
    p_suggested_lease_seconds, p_stop_conditions, p_evidence_required);

  update public.tasks set
    project_id = p_project_id,
    title = trim(p_title),
    description = concat_ws(E'\n\n',
      'الهدف: ' || trim(p_goal),
      trim(p_description),
      'حدود النطاق الداخلية: ' || trim(p_scope_boundaries),
      'خطة artifact: ' || trim(p_artifact_plan),
      'الأدلة المطلوبة: ' || trim(p_evidence_required),
      'شروط الإيقاف: ' || trim(p_stop_conditions),
      'لا فولدر ولا ملفات ولا إرسال/نشر/صرف/تغيير حساب في هذه المهمة الداخلية. أي توسيع يحتاج اقتراح تنفيذ واعتماد Ali مرة واحدة.'),
    acceptance_criteria = trim(p_acceptance_criteria),
    assignee_seat_id = p_executor_seat_id,
    scope_kind = 'internal',
    workspace_path = '',
    workspace_access = 'none',
    scope_files = '',
    external_actions = '',
    expected_result = trim(p_expected_result),
    reviewer_seat_id = p_reviewer_seat_id,
    scope_version = scope_version + 1,
    approval_status = 'not_required',
    approved_scope_version = null,
    approval_note = '',
    approval_decided_at = null,
    claimed_by_seat_id = null,
    claimed_at = null,
    claim_expires_at = null,
    review_status = case
      when artifact_ref <> '' and artifact_version <> '' then 'pending'
      else 'not_started' end,
    reviewed_artifact_ref = '',
    reviewed_artifact_version = '',
    reviewed_by_seat_id = null,
    review_note = '',
    reviewed_at = null,
    status = 'مسندة',
    due_at = p_due_at,
    suggested_lease_seconds = coalesce(p_suggested_lease_seconds, 3600),
    stop_conditions = trim(p_stop_conditions),
    evidence_required = trim(p_evidence_required)
  where id = p_task_id
  returning * into v_task;

  perform public.hq_log_task_activity(
    v_task.project_id, 'Muse', 'تعديل نطاق مهمة موزعة',
    'عدّل Muse الرئيس نطاق «' || v_task.title || '» من نسخة ' ||
    v_old.scope_version || ' إلى ' || v_task.scope_version ||
    '؛ بطل GO السابق وتوقف claim حتى استلام جديد بالنطاق الجديد.');
  return v_task;
end;
$$;

create or replace function public.reassign_hq_president_task(
  p_task_id uuid,
  p_expected_scope_version int,
  p_executor_seat_id text,
  p_reviewer_seat_id text,
  p_reason text
)
returns public.tasks
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old public.tasks;
  v_task public.tasks;
begin
  if char_length(trim(coalesce(p_reason, ''))) < 10 then
    raise exception 'distribution_reason_required';
  end if;
  select * into v_old from public.tasks where id = p_task_id for update;
  if not found then raise exception 'task_not_found'; end if;
  if v_old.distribution_kind <> 'president_internal'
     or v_old.distributed_by_seat_id is distinct from 'muse' then
    raise exception 'president_task_only';
  end if;
  if p_expected_scope_version is distinct from v_old.scope_version then
    raise exception 'scope_version_mismatch';
  end if;
  if v_old.cancelled_at is not null
     or v_old.status in ('منجزة','ملغاة','قيد التنفيذ','بانتظار الرد')
     or v_old.claimed_by_seat_id is not null
     or v_old.artifact_ref <> '' then
    raise exception 'distribution_reassign_after_claim_forbidden';
  end if;
  if p_executor_seat_id is null or p_reviewer_seat_id is null
     or p_executor_seat_id = p_reviewer_seat_id then
    raise exception 'reviewer_is_executor';
  end if;
  if not exists (
       select 1 from public.seats
       where id = p_executor_seat_id and enabled = true
         and connection_status = 'connected')
     or not exists (
       select 1 from public.seats
       where id = p_reviewer_seat_id and enabled = true
         and connection_status = 'connected') then
    raise exception 'distribution_seat_not_connected';
  end if;

  update public.tasks set
    assignee_seat_id = p_executor_seat_id,
    reviewer_seat_id = p_reviewer_seat_id,
    scope_version = scope_version + 1,
    approval_status = 'not_required',
    approved_scope_version = null,
    review_status = 'not_started',
    reviewed_artifact_ref = '',
    reviewed_artifact_version = '',
    reviewed_by_seat_id = null,
    review_note = '',
    reviewed_at = null,
    status = 'مسندة'
  where id = p_task_id
  returning * into v_task;

  insert into public.task_evidence_events (
    task_id, attempted_task_id, project_id, actor_seat_id, actor_label,
    action, outcome, error_code, decision, scope_version, claim_version,
    artifact_ref, artifact_version, summary
  ) values (
    v_task.id, v_task.id::text, v_task.project_id, 'muse', 'Muse',
    'reassign', 'success', '', 'not_required', v_task.scope_version,
    v_task.claim_version, '', '',
    left('أعاد Muse الرئيس إسناد المهمة قبل الاستلام من ' ||
      coalesce(v_old.assignee_seat_id, 'غير مسندة') || ' إلى ' ||
      p_executor_seat_id || ' بمراجعة ' || p_reviewer_seat_id ||
      '. السبب: ' || trim(p_reason), 500)
  );
  perform public.hq_log_task_activity(
    v_task.project_id, 'Muse', 'إعادة إسناد مهمة موزعة',
    'أعاد Muse الرئيس إسناد «' || v_task.title || '» قبل الاستلام إلى ' ||
    p_executor_seat_id || '؛ نسخة النطاق الآن ' || v_task.scope_version || '.');
  return v_task;
end;
$$;

create or replace function public.cancel_hq_president_task(
  p_task_id uuid,
  p_expected_scope_version int,
  p_reason text
)
returns public.tasks
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old public.tasks;
  v_task public.tasks;
begin
  if char_length(trim(coalesce(p_reason, ''))) < 10 then
    raise exception 'distribution_reason_required';
  end if;
  select * into v_old from public.tasks where id = p_task_id for update;
  if not found then raise exception 'task_not_found'; end if;
  if v_old.distribution_kind <> 'president_internal'
     or v_old.distributed_by_seat_id is distinct from 'muse' then
    raise exception 'president_task_only';
  end if;
  if v_old.cancelled_at is not null then
    if p_expected_scope_version is distinct from v_old.scope_version then
      raise exception 'scope_version_mismatch';
    end if;
    return v_old;
  end if;
  if p_expected_scope_version is distinct from v_old.scope_version then
    raise exception 'scope_version_mismatch';
  end if;
  if v_old.status in ('منجزة','قيد التنفيذ','بانتظار الرد')
     or v_old.claimed_by_seat_id is not null
     or v_old.artifact_ref <> '' then
    raise exception 'distribution_cancel_after_claim_forbidden';
  end if;

  update public.tasks set
    status = 'ملغاة',
    cancelled_at = now(),
    cancellation_reason = left(trim(p_reason), 2000),
    claimed_by_seat_id = null,
    claimed_at = null,
    claim_expires_at = null
  where id = p_task_id
  returning * into v_task;

  insert into public.task_evidence_events (
    task_id, attempted_task_id, project_id, actor_seat_id, actor_label,
    action, outcome, error_code, decision, scope_version, claim_version,
    artifact_ref, artifact_version, summary
  ) values (
    v_task.id, v_task.id::text, v_task.project_id, 'muse', 'Muse',
    'cancel', 'success', '', 'not_required', v_task.scope_version,
    v_task.claim_version, '', '',
    left('ألغى Muse الرئيس المهمة الداخلية قبل الاستلام؛ التاريخ محفوظ ولا استلام بعدها. السبب: ' ||
      trim(p_reason), 500)
  );
  perform public.hq_log_task_activity(
    v_task.project_id, 'Muse', 'إلغاء مهمة موزعة',
    'ألغى Muse الرئيس «' || v_task.title ||
    '» قبل الاستلام؛ لا حذف ولا إعادة كتابة تاريخ.');
  return v_task;
end;
$$;

revoke all on function public.distribute_hq_internal_task(
  text,text,text,text,text,text,text,text,text,text,text,text,
  timestamptz,int,text,text)
  from public, anon, authenticated;
grant execute on function public.distribute_hq_internal_task(
  text,text,text,text,text,text,text,text,text,text,text,text,
  timestamptz,int,text,text)
  to service_role;
revoke all on function public.update_hq_president_task_scope(
  uuid,int,text,text,text,text,text,text,text,text,text,text,
  timestamptz,int,text,text)
  from public, anon, authenticated;
grant execute on function public.update_hq_president_task_scope(
  uuid,int,text,text,text,text,text,text,text,text,text,text,
  timestamptz,int,text,text)
  to service_role;
revoke all on function public.reassign_hq_president_task(
  uuid,int,text,text,text)
  from public, anon, authenticated;
grant execute on function public.reassign_hq_president_task(
  uuid,int,text,text,text)
  to service_role;
revoke all on function public.cancel_hq_president_task(uuid,int,text)
  from public, anon, authenticated;
grant execute on function public.cancel_hq_president_task(uuid,int,text)
  to service_role;

commit;

-- تحقق قراءة فقط بعد التطبيق (لا تشغّل الترحيل مرة ثانية لمجرد التحقق):
-- select column_name, data_type from information_schema.columns
-- where table_schema = 'public' and table_name = 'tasks'
--   and column_name in ('created_by_seat_id','distributed_by_seat_id',
--     'distribution_kind','distribution_client_request_id','due_at',
--     'suggested_lease_seconds','stop_conditions','evidence_required',
--     'cancelled_at','cancellation_reason')
-- order by column_name;
-- select conname, pg_get_constraintdef(oid) as definition
-- from pg_constraint
-- where conrelid in ('public.tasks'::regclass,
--                    'public.task_evidence_events'::regclass)
--   and conname in ('tasks_distribution_kind_check',
--     'tasks_president_internal_check','tasks_cancelled_check',
--     'tasks_status_check_v3','task_evidence_action_check')
-- order by conname;
-- select proname, pg_get_function_identity_arguments(oid) as args
-- from pg_proc where pronamespace = 'public'::regnamespace
--   and proname in ('distribute_hq_internal_task',
--     'update_hq_president_task_scope','reassign_hq_president_task',
--     'cancel_hq_president_task')
-- order by proname;
-- select grantee, privilege_type, routine_name
-- from information_schema.routine_privileges
-- where specific_schema = 'public'
--   and routine_name in ('distribute_hq_internal_task',
--     'update_hq_president_task_scope','reassign_hq_president_task',
--     'cancel_hq_president_task')
-- order by routine_name, grantee;
-- المتوقع: الأعمدة والقيود موجودة، وتنفيذ RPCs التوزيع
-- لـservice_role فقط (وpostgres مالكًا)، لا anon/authenticated.
