-- مقر فريق AI — اعتماد المهمة الواحدة والاستلام الذري والمراجعة المستقلة
-- =====================================================================
-- ترحيل idempotent لمشروع ai-team-hq القائم. لا يُطبق من هذا الملف
-- تلقائيًا؛ Ali يشغله مرة واحدة في SQL Editor بعد التحقق من بصمة
-- الملف، ثم يتحقق من أجسام الدوال/القيود كما في تقرير المحطة.
-- إعادة تشغيله آمنة: أعمدة وقيود وفهارس if not exists أو محروسة،
-- والدوال create or replace، ولا بذرة ولا حذف بيانات.
--
-- قرار Ali المدمج:
-- - اعتماد واحد لكل مهمة تنفيذ، ببطاقة واحدة تسمي المهمة والفولدر
--   الدقيق إن وجد وقراءة/تعديل والملفات/النطاق وأي إرسال/نشر/دفع/
--   تغيير حساب خارجي والنتيجة المتوقعة والمراجع.
-- - أزرار القرار: اعتمد مرة / عدّل / ارفض. لا allow-always أبدًا.
-- - مهمة داخلية آمنة = نقاش/بحث/اقتراح داخل المقر فقط، بلا فولدر
--   وبلا وصول ملفات وبلا فعل خارجي. أي فولدر، حتى فولدر اختبار
--   Antigravity، أو قراءة/تعديل أو فعل خارجي يجعلها تنفيذًا ينتظر
--   اعتماد Ali لنسخة النطاق الحالية قبل الاستلام.
-- - تعديل تعريف المهمة/نطاقها/منفذها/مراجعها يرفع scope_version،
--   يبطل الاعتماد وGO السابقين، ويوقف الاستلام الجاري.
-- - الاستلام قفل lease ذري بقفل صف ونسخة claim_version متزايدة؛
--   لا منفذان معًا، وبعد انتهاء lease يمكن استلام جديد.
-- - النتيجة artifact_ref + artifact_version دقيقان، والمراجع غير
--   المنفذ، وGO/NO-GO مربوطان بنفس المرجع والنسخة حرفيًا.
--
-- الأمان:
-- - anon: لا شيء.
-- - authenticated (Ali صاحب المقر، والتسجيل العام مغلق): قراءة
--   المهام فقط مباشرة، والكتابة عبر RPCs تتحقق من الجلسة والقواعد.
--   لا كتابة مباشرة تسمح بتزوير اعتماد أو قفل أو نتيجة أو مراجعة.
-- - service_role: للجسر الخادمي فقط، وRPCs الاستلام/التسليم/
--   المراجعة ممنوحة له وحده. الجسر يفرض seat من سر الكرسي قبل RPC.
-- - الاعتماد هنا سجل وبوابة فقط؛ لا دالة في هذا الملف تنفذ فعلًا
--   خارجيًا أو ترسل أو تنشر أو تدفع أو تغير حسابًا.

begin;

-- ---------- أعمدة النطاق والاعتماد والاستلام والنتيجة والمراجعة ----------
alter table public.tasks
  add column if not exists scope_kind text not null default 'internal',
  add column if not exists workspace_path text not null default '',
  add column if not exists workspace_access text not null default 'none',
  add column if not exists scope_files text not null default '',
  add column if not exists external_actions text not null default '',
  add column if not exists expected_result text not null default '',
  add column if not exists reviewer_seat_id text references public.seats(id) on delete set null,
  add column if not exists scope_version int not null default 1,
  add column if not exists approval_status text not null default 'not_required',
  add column if not exists approved_scope_version int,
  add column if not exists approval_note text not null default '',
  add column if not exists approval_decided_at timestamptz,
  add column if not exists claimed_by_seat_id text references public.seats(id) on delete set null,
  add column if not exists claim_version bigint not null default 0,
  add column if not exists claimed_at timestamptz,
  add column if not exists claim_expires_at timestamptz,
  add column if not exists artifact_ref text not null default '',
  add column if not exists artifact_version text not null default '',
  add column if not exists artifact_submitted_by_seat_id text references public.seats(id) on delete set null,
  add column if not exists artifact_submitted_at timestamptz,
  add column if not exists result_summary text not null default '',
  add column if not exists review_status text not null default 'not_started',
  add column if not exists reviewed_artifact_ref text not null default '',
  add column if not exists reviewed_artifact_version text not null default '',
  add column if not exists reviewed_by_seat_id text references public.seats(id) on delete set null,
  add column if not exists review_note text not null default '',
  add column if not exists reviewed_at timestamptz;

-- حالة «مرفوضة» لقرار Ali على بطاقة الاعتماد، مع بقاء الحالات القديمة.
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
      and pg_get_constraintdef(oid) not like '%مرفوضة%'
  loop
    execute format('alter table public.tasks drop constraint %I', c.conname);
  end loop;
end;
$$;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'tasks_status_check_v2') then
    alter table public.tasks add constraint tasks_status_check_v2
      check (status in ('جديدة','مسندة','قيد التنفيذ','بانتظار الرد','بانتظار الاعتماد','منجزة','مرفوضة'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'tasks_scope_kind_check') then
    alter table public.tasks add constraint tasks_scope_kind_check
      check (scope_kind in ('internal','execution'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'tasks_workspace_access_check') then
    alter table public.tasks add constraint tasks_workspace_access_check
      check (workspace_access in ('none','read','edit'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'tasks_approval_status_check') then
    alter table public.tasks add constraint tasks_approval_status_check
      check (approval_status in ('not_required','pending','approved','changes_requested','rejected'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'tasks_review_status_check') then
    alter table public.tasks add constraint tasks_review_status_check
      check (review_status in ('not_started','pending','go','no_go'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'tasks_scope_version_check') then
    alter table public.tasks add constraint tasks_scope_version_check
      check (scope_version >= 1 and claim_version >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'tasks_internal_scope_check') then
    alter table public.tasks add constraint tasks_internal_scope_check
      check (
        scope_kind <> 'internal'
        or (workspace_path = '' and workspace_access = 'none' and external_actions = '')
      );
  end if;
  if not exists (select 1 from pg_constraint where conname = 'tasks_workspace_pair_check') then
    alter table public.tasks add constraint tasks_workspace_pair_check
      check (
        (workspace_access = 'none' and workspace_path = '')
        or (workspace_access in ('read','edit') and char_length(trim(workspace_path)) > 0)
      );
  end if;
  if not exists (select 1 from pg_constraint where conname = 'tasks_approved_version_check') then
    alter table public.tasks add constraint tasks_approved_version_check
      check (
        approved_scope_version is null
        or (approved_scope_version >= 1 and approved_scope_version <= scope_version)
      );
  end if;
  if not exists (select 1 from pg_constraint where conname = 'tasks_reviewer_independent_check') then
    alter table public.tasks add constraint tasks_reviewer_independent_check
      check (
        (reviewer_seat_id is null or claimed_by_seat_id is null
          or reviewer_seat_id <> claimed_by_seat_id)
        and (reviewer_seat_id is null or artifact_submitted_by_seat_id is null
          or reviewer_seat_id <> artifact_submitted_by_seat_id)
        and (reviewed_by_seat_id is null or artifact_submitted_by_seat_id is null
          or reviewed_by_seat_id <> artifact_submitted_by_seat_id)
      );
  end if;
  if not exists (select 1 from pg_constraint where conname = 'tasks_review_artifact_check') then
    alter table public.tasks add constraint tasks_review_artifact_check
      check (
        review_status not in ('go','no_go')
        or (
          reviewed_artifact_ref = artifact_ref
          and reviewed_artifact_version = artifact_version
          and artifact_ref <> ''
          and artifact_version <> ''
          and reviewed_by_seat_id is not null
        )
      );
  end if;
  if not exists (select 1 from pg_constraint where conname = 'tasks_scope_lengths_check') then
    alter table public.tasks add constraint tasks_scope_lengths_check
      check (
        char_length(workspace_path) <= 500
        and char_length(scope_files) <= 2000
        and char_length(external_actions) <= 2000
        and char_length(expected_result) <= 2000
        and char_length(approval_note) <= 2000
        and char_length(artifact_ref) <= 1000
        and char_length(artifact_version) <= 500
        and char_length(result_summary) <= 4000
        and char_length(reviewed_artifact_ref) <= 1000
        and char_length(reviewed_artifact_version) <= 500
        and char_length(review_note) <= 2000
      );
  end if;
end;
$$;

create index if not exists tasks_approval_pending_idx
  on public.tasks(approval_status, created_at)
  where approval_status = 'pending';
create index if not exists tasks_claim_expiry_idx
  on public.tasks(claim_expires_at)
  where claimed_by_seat_id is not null;
create index if not exists tasks_reviewer_idx
  on public.tasks(reviewer_seat_id, review_status);

-- ---------- RLS والصلاحيات: قراءة للواجهة وكتابة عبر RPC فقط ----------
alter table public.tasks enable row level security;
drop policy if exists tasks_authenticated_all on public.tasks;
drop policy if exists tasks_authenticated_select on public.tasks;
create policy tasks_authenticated_select
  on public.tasks for select to authenticated using (true);

revoke all on public.tasks from anon;
revoke all on public.tasks from authenticated;
grant select on public.tasks to authenticated;
grant select, insert, update, delete on public.tasks to service_role;

-- سجل النشاط تكتبه RPCs الاعتماد/الاستلام/المراجعة من الخادم أيضًا.
grant select, insert on public.activity_log to service_role;
grant usage, select on sequence public.activity_log_id_seq to service_role;

-- ---------- دوال مساعدة داخلية ----------
create or replace function public.hq_task_requires_approval(
  p_scope_kind text,
  p_workspace_path text,
  p_workspace_access text,
  p_external_actions text
)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_scope_kind = 'execution'
      or coalesce(trim(p_workspace_path), '') <> ''
      or coalesce(p_workspace_access, 'none') <> 'none'
      or coalesce(trim(p_external_actions), '') <> '';
$$;

create or replace function public.hq_validate_task_scope(
  p_scope_kind text,
  p_workspace_path text,
  p_workspace_access text,
  p_scope_files text,
  p_external_actions text,
  p_expected_result text
)
returns boolean
language plpgsql
immutable
set search_path = public
as $$
begin
  if p_scope_kind not in ('internal','execution') then
    raise exception 'invalid_scope_kind';
  end if;
  if p_workspace_access not in ('none','read','edit') then
    raise exception 'invalid_workspace_access';
  end if;
  if p_workspace_access <> 'none' and coalesce(trim(p_workspace_path), '') = '' then
    raise exception 'workspace_path_required';
  end if;
  if coalesce(trim(p_workspace_path), '') <> '' and p_workspace_access = 'none' then
    raise exception 'workspace_access_required';
  end if;
  if p_scope_kind = 'internal' and (
       coalesce(trim(p_workspace_path), '') <> ''
       or p_workspace_access <> 'none'
       or coalesce(trim(p_external_actions), '') <> '') then
    raise exception 'internal_scope_has_execution';
  end if;
  if p_scope_kind = 'execution' then
    if coalesce(trim(p_expected_result), '') = '' then
      raise exception 'expected_result_required';
    end if;
    if coalesce(trim(p_workspace_path), '') = ''
       and coalesce(trim(p_external_actions), '') = ''
       and coalesce(trim(p_scope_files), '') = '' then
      raise exception 'execution_scope_required';
    end if;
  end if;
  return public.hq_task_requires_approval(
    p_scope_kind, p_workspace_path, p_workspace_access, p_external_actions);
end;
$$;

create or replace function public.hq_log_task_activity(
  p_project_id text,
  p_actor text,
  p_action text,
  p_details text
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.activity_log (project_id, actor, action, details)
  values (p_project_id, left(coalesce(p_actor, ''), 120),
          left(coalesce(p_action, ''), 200), left(coalesce(p_details, ''), 2000));
$$;

revoke execute on function public.hq_task_requires_approval(text,text,text,text)
  from public, anon, authenticated, service_role;
revoke execute on function public.hq_validate_task_scope(text,text,text,text,text,text)
  from public, anon, authenticated, service_role;
revoke execute on function public.hq_log_task_activity(text,text,text,text)
  from public, anon, authenticated, service_role;

-- ---------- إنشاء مهمة من واجهة Ali ----------
create or replace function public.create_hq_task(
  p_project_id text,
  p_title text,
  p_description text default '',
  p_acceptance_criteria text default '',
  p_assignee_seat_id text default null,
  p_scope_kind text default 'internal',
  p_workspace_path text default '',
  p_workspace_access text default 'none',
  p_scope_files text default '',
  p_external_actions text default '',
  p_expected_result text default '',
  p_reviewer_seat_id text default null
)
returns public.tasks
language plpgsql
security definer
set search_path = public
as $$
declare
  v_requires boolean;
  v_task public.tasks;
begin
  if auth.uid() is null then
    raise exception 'authentication_required';
  end if;
  if coalesce(char_length(trim(p_title)), 0) not between 1 and 200 then
    raise exception 'invalid_task_title';
  end if;
  if p_project_id is not null and not exists (
    select 1 from public.projects where id = p_project_id) then
    raise exception 'room_not_found';
  end if;
  if p_assignee_seat_id is not null and not exists (
    select 1 from public.seats where id = p_assignee_seat_id) then
    raise exception 'assignee_not_found';
  end if;
  if p_reviewer_seat_id is not null and not exists (
    select 1 from public.seats where id = p_reviewer_seat_id) then
    raise exception 'reviewer_not_found';
  end if;
  if p_assignee_seat_id is not null and p_assignee_seat_id = p_reviewer_seat_id then
    raise exception 'reviewer_is_executor';
  end if;

  v_requires := public.hq_validate_task_scope(
    p_scope_kind, coalesce(p_workspace_path, ''), p_workspace_access,
    coalesce(p_scope_files, ''), coalesce(p_external_actions, ''),
    coalesce(p_expected_result, ''));

  insert into public.tasks (
    project_id, title, description, acceptance_criteria, status,
    assignee_seat_id, scope_kind, workspace_path, workspace_access,
    scope_files, external_actions, expected_result, reviewer_seat_id,
    scope_version, approval_status
  ) values (
    p_project_id, trim(p_title), coalesce(p_description, ''),
    coalesce(p_acceptance_criteria, ''),
    case when v_requires then 'بانتظار الاعتماد'
         when p_assignee_seat_id is not null then 'مسندة' else 'جديدة' end,
    p_assignee_seat_id, p_scope_kind, trim(coalesce(p_workspace_path, '')),
    p_workspace_access, trim(coalesce(p_scope_files, '')),
    trim(coalesce(p_external_actions, '')), trim(coalesce(p_expected_result, '')),
    p_reviewer_seat_id, 1,
    case when v_requires then 'pending' else 'not_required' end
  )
  returning * into v_task;

  perform public.hq_log_task_activity(
    v_task.project_id, 'Ali', 'إضافة مهمة',
    'أضاف «' || v_task.title || '»' ||
    case when v_requires
      then ' كمهمة تنفيذ بانتظار اعتماد نطاقها نسخة 1؛ لا استلام قبل الاعتماد.'
      else ' كمهمة داخلية آمنة بلا فولدر ولا فعل خارجي.' end);
  return v_task;
end;
$$;

-- ---------- تعديل تعريف/نطاق المهمة: اعتماد جديد دائمًا عند التنفيذ ----------
create or replace function public.update_hq_task_scope(
  p_task_id uuid,
  p_project_id text,
  p_title text,
  p_description text,
  p_acceptance_criteria text,
  p_assignee_seat_id text,
  p_scope_kind text,
  p_workspace_path text,
  p_workspace_access text,
  p_scope_files text,
  p_external_actions text,
  p_expected_result text,
  p_reviewer_seat_id text
)
returns public.tasks
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old public.tasks;
  v_task public.tasks;
  v_requires boolean;
begin
  if auth.uid() is null then
    raise exception 'authentication_required';
  end if;
  select * into v_old from public.tasks where id = p_task_id for update;
  if not found then raise exception 'task_not_found'; end if;
  if coalesce(char_length(trim(p_title)), 0) not between 1 and 200 then
    raise exception 'invalid_task_title';
  end if;
  if p_project_id is not null and not exists (
    select 1 from public.projects where id = p_project_id) then
    raise exception 'room_not_found';
  end if;
  if p_assignee_seat_id is not null and not exists (
    select 1 from public.seats where id = p_assignee_seat_id) then
    raise exception 'assignee_not_found';
  end if;
  if p_reviewer_seat_id is not null and not exists (
    select 1 from public.seats where id = p_reviewer_seat_id) then
    raise exception 'reviewer_not_found';
  end if;
  if p_assignee_seat_id is not null and p_assignee_seat_id = p_reviewer_seat_id then
    raise exception 'reviewer_is_executor';
  end if;

  v_requires := public.hq_validate_task_scope(
    p_scope_kind, coalesce(p_workspace_path, ''), p_workspace_access,
    coalesce(p_scope_files, ''), coalesce(p_external_actions, ''),
    coalesce(p_expected_result, ''));

  update public.tasks set
    project_id = p_project_id,
    title = trim(p_title),
    description = coalesce(p_description, ''),
    acceptance_criteria = coalesce(p_acceptance_criteria, ''),
    assignee_seat_id = p_assignee_seat_id,
    scope_kind = p_scope_kind,
    workspace_path = trim(coalesce(p_workspace_path, '')),
    workspace_access = p_workspace_access,
    scope_files = trim(coalesce(p_scope_files, '')),
    external_actions = trim(coalesce(p_external_actions, '')),
    expected_result = trim(coalesce(p_expected_result, '')),
    reviewer_seat_id = p_reviewer_seat_id,
    scope_version = scope_version + 1,
    approval_status = case when v_requires then 'pending' else 'not_required' end,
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
    status = case when v_requires then 'بانتظار الاعتماد'
                  when p_assignee_seat_id is not null then 'مسندة'
                  else 'جديدة' end
  where id = p_task_id
  returning * into v_task;

  perform public.hq_log_task_activity(
    v_task.project_id, 'Ali', 'تعديل نطاق مهمة',
    'عدّل «' || v_task.title || '» من نسخة نطاق ' || v_old.scope_version ||
    ' إلى ' || v_task.scope_version ||
    case when v_requires
      then '؛ بطل الاعتماد وGO السابقان وتوقف الاستلام حتى يعتمد Ali النسخة الجديدة مرة واحدة.'
      else '؛ صارت مهمة داخلية آمنة بلا فولدر ولا فعل خارجي.' end);
  return v_task;
end;
$$;

-- ---------- قرار Ali على بطاقة الاعتماد ----------
create or replace function public.decide_hq_task_approval(
  p_task_id uuid,
  p_decision text,
  p_expected_scope_version int,
  p_note text default ''
)
returns public.tasks
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task public.tasks;
begin
  if auth.uid() is null then
    raise exception 'authentication_required';
  end if;
  if p_decision not in ('approve_once','changes','reject') then
    raise exception 'invalid_approval_decision';
  end if;

  select * into v_task from public.tasks where id = p_task_id for update;
  if not found then raise exception 'task_not_found'; end if;
  if not public.hq_task_requires_approval(
       v_task.scope_kind, v_task.workspace_path,
       v_task.workspace_access, v_task.external_actions) then
    raise exception 'approval_not_required';
  end if;
  if v_task.approval_status <> 'pending' then
    raise exception 'approval_not_pending';
  end if;
  if p_expected_scope_version is distinct from v_task.scope_version then
    raise exception 'approval_scope_changed';
  end if;

  update public.tasks set
    approval_status = case p_decision
      when 'approve_once' then 'approved'
      when 'changes' then 'changes_requested'
      else 'rejected' end,
    approved_scope_version = case when p_decision = 'approve_once'
      then scope_version else null end,
    approval_note = left(trim(coalesce(p_note, '')), 2000),
    approval_decided_at = now(),
    status = case
      when p_decision = 'approve_once' and assignee_seat_id is not null then 'مسندة'
      when p_decision = 'approve_once' then 'جديدة'
      when p_decision = 'changes' then 'بانتظار الاعتماد'
      else 'مرفوضة' end
  where id = p_task_id
  returning * into v_task;

  perform public.hq_log_task_activity(
    v_task.project_id, 'Ali', 'قرار اعتماد مهمة',
    case p_decision
      when 'approve_once' then 'اعتمد مرة واحدة نطاق «' || v_task.title ||
        '» نسخة ' || v_task.scope_version ||
        ' كما هو مكتوب في البطاقة فقط؛ أي فولدر أو نطاق أو خطوة خارجية إضافية تحتاج اعتمادًا جديدًا.'
      when 'changes' then 'طلب تعديل نطاق «' || v_task.title ||
        '» نسخة ' || v_task.scope_version || ' قبل أي تنفيذ.'
      else 'رفض نطاق «' || v_task.title || '» نسخة ' ||
        v_task.scope_version || '؛ لا تنفيذ بهذا النطاق.' end ||
    case when trim(coalesce(p_note, '')) <> ''
      then ' ملاحظة Ali: ' || left(trim(p_note), 500) else '' end);
  return v_task;
end;
$$;

-- ---------- تغيير حالة بسيط من الواجهة، بلا تجاوز البوابة ----------
create or replace function public.update_hq_task_status(
  p_task_id uuid,
  p_status text
)
returns public.tasks
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task public.tasks;
  v_requires boolean;
begin
  if auth.uid() is null then
    raise exception 'authentication_required';
  end if;
  if p_status not in ('جديدة','مسندة','قيد التنفيذ','بانتظار الرد','بانتظار الاعتماد','منجزة') then
    raise exception 'invalid_task_status';
  end if;
  select * into v_task from public.tasks where id = p_task_id for update;
  if not found then raise exception 'task_not_found'; end if;
  v_requires := public.hq_task_requires_approval(
    v_task.scope_kind, v_task.workspace_path,
    v_task.workspace_access, v_task.external_actions);

  if v_task.approval_status = 'rejected' or v_task.status = 'مرفوضة' then
    raise exception 'task_rejected_scope_must_be_edited';
  end if;
  if v_requires and not (
       v_task.approval_status = 'approved'
       and v_task.approved_scope_version = v_task.scope_version)
     and p_status <> 'بانتظار الاعتماد' then
    raise exception 'task_not_approved';
  end if;
  if p_status = 'منجزة' and v_requires and not (
       v_task.review_status = 'go'
       and v_task.reviewed_artifact_ref = v_task.artifact_ref
       and v_task.reviewed_artifact_version = v_task.artifact_version
       and v_task.artifact_ref <> '') then
    raise exception 'independent_review_go_required';
  end if;

  update public.tasks set
    status = p_status,
    claimed_by_seat_id = case when p_status = 'منجزة' then null else claimed_by_seat_id end,
    claimed_at = case when p_status = 'منجزة' then null else claimed_at end,
    claim_expires_at = case when p_status = 'منجزة' then null else claim_expires_at end
  where id = p_task_id
  returning * into v_task;

  perform public.hq_log_task_activity(
    v_task.project_id, 'Ali', 'تغيير حالة مهمة',
    '«' || v_task.title || '» أصبحت: ' || p_status || '.');
  return v_task;
end;
$$;

-- ---------- استلام ذري بقفل lease للجسر فقط ----------
create or replace function public.claim_hq_task(
  p_task_id uuid,
  p_seat_id text,
  p_lease_seconds int default 3600
)
returns public.tasks
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task public.tasks;
  v_lease int := greatest(60, least(86400, coalesce(p_lease_seconds, 3600)));
begin
  if not exists (select 1 from public.seats where id = p_seat_id) then
    raise exception 'seat_not_found';
  end if;
  -- قفل الصف يجعل فحص البوابة والقفل والتحديث عملية واحدة؛
  -- منفذ ثانٍ ينتظر ثم يرى lease الجديد فيُرفض.
  select * into v_task from public.tasks where id = p_task_id for update;
  if not found then raise exception 'task_not_found'; end if;
  if v_task.status in ('منجزة','مرفوضة') then
    raise exception 'task_closed';
  end if;
  if public.hq_task_requires_approval(
       v_task.scope_kind, v_task.workspace_path,
       v_task.workspace_access, v_task.external_actions)
     and not (v_task.approval_status = 'approved'
              and v_task.approved_scope_version = v_task.scope_version) then
    raise exception 'task_not_approved';
  end if;
  if v_task.assignee_seat_id is not null
     and v_task.assignee_seat_id <> p_seat_id then
    raise exception 'task_assigned_to_other';
  end if;
  if v_task.reviewer_seat_id = p_seat_id then
    raise exception 'reviewer_is_executor';
  end if;
  if v_task.claimed_by_seat_id is not null
     and v_task.claimed_by_seat_id <> p_seat_id
     and v_task.claim_expires_at > now() then
    raise exception 'task_already_claimed';
  end if;

  update public.tasks set
    assignee_seat_id = p_seat_id,
    claimed_by_seat_id = p_seat_id,
    claim_version = claim_version + 1,
    claimed_at = now(),
    claim_expires_at = now() + make_interval(secs => v_lease),
    status = 'قيد التنفيذ'
  where id = p_task_id
  returning * into v_task;

  perform public.hq_log_task_activity(
    v_task.project_id, p_seat_id, 'استلام مهمة',
    'استلم «' || v_task.title || '» بقفل lease حتى ' ||
    to_char(v_task.claim_expires_at, 'YYYY-MM-DD HH24:MI:SS TZ') ||
    '، نسخة قفل ' || v_task.claim_version ||
    '، ضمن نسخة النطاق المعتمدة ' || v_task.scope_version || ' فقط.');
  return v_task;
end;
$$;

-- ---------- تسليم نتيجة بنسخة دقيقة للجسر فقط ----------
create or replace function public.submit_hq_task_artifact(
  p_task_id uuid,
  p_seat_id text,
  p_claim_version bigint,
  p_artifact_ref text,
  p_artifact_version text,
  p_result_summary text default ''
)
returns public.tasks
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task public.tasks;
begin
  if coalesce(trim(p_artifact_ref), '') = ''
     or coalesce(trim(p_artifact_version), '') = '' then
    raise exception 'artifact_version_required';
  end if;
  select * into v_task from public.tasks where id = p_task_id for update;
  if not found then raise exception 'task_not_found'; end if;
  if public.hq_task_requires_approval(
       v_task.scope_kind, v_task.workspace_path,
       v_task.workspace_access, v_task.external_actions)
     and not (v_task.approval_status = 'approved'
              and v_task.approved_scope_version = v_task.scope_version) then
    raise exception 'task_not_approved';
  end if;
  if v_task.claimed_by_seat_id is distinct from p_seat_id
     or v_task.claim_version is distinct from p_claim_version then
    raise exception 'claim_version_mismatch';
  end if;
  if v_task.claim_expires_at is null or v_task.claim_expires_at <= now() then
    raise exception 'claim_lease_expired';
  end if;

  update public.tasks set
    artifact_ref = left(trim(p_artifact_ref), 1000),
    artifact_version = left(trim(p_artifact_version), 500),
    artifact_submitted_by_seat_id = p_seat_id,
    artifact_submitted_at = now(),
    result_summary = left(trim(coalesce(p_result_summary, '')), 4000),
    review_status = 'pending',
    reviewed_artifact_ref = '',
    reviewed_artifact_version = '',
    reviewed_by_seat_id = null,
    review_note = '',
    reviewed_at = null,
    status = 'بانتظار الرد'
  where id = p_task_id
  returning * into v_task;

  perform public.hq_log_task_activity(
    v_task.project_id, p_seat_id, 'تسليم نتيجة مهمة',
    'سلّم «' || v_task.title || '» مرجع ' || v_task.artifact_ref ||
    ' نسخة ' || v_task.artifact_version ||
    '؛ أي GO سابق لا يسري على هذه النسخة، والمراجعة المستقلة منتظرة.');
  return v_task;
end;
$$;

-- ---------- مراجعة مستقلة GO/NO-GO للجسر فقط ----------
create or replace function public.review_hq_task(
  p_task_id uuid,
  p_reviewer_seat_id text,
  p_decision text,
  p_artifact_ref text,
  p_artifact_version text,
  p_note text default ''
)
returns public.tasks
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task public.tasks;
begin
  if p_decision not in ('go','no_go') then
    raise exception 'invalid_review_decision';
  end if;
  if not exists (select 1 from public.seats where id = p_reviewer_seat_id) then
    raise exception 'seat_not_found';
  end if;
  select * into v_task from public.tasks where id = p_task_id for update;
  if not found then raise exception 'task_not_found'; end if;
  if public.hq_task_requires_approval(
       v_task.scope_kind, v_task.workspace_path,
       v_task.workspace_access, v_task.external_actions)
     and not (v_task.approval_status = 'approved'
              and v_task.approved_scope_version = v_task.scope_version) then
    raise exception 'task_not_approved';
  end if;
  if v_task.artifact_ref = '' or v_task.artifact_version = '' then
    raise exception 'artifact_missing';
  end if;
  if trim(coalesce(p_artifact_ref, '')) <> v_task.artifact_ref
     or trim(coalesce(p_artifact_version, '')) <> v_task.artifact_version then
    raise exception 'review_artifact_version_mismatch';
  end if;
  if p_reviewer_seat_id = v_task.artifact_submitted_by_seat_id
     or p_reviewer_seat_id = v_task.claimed_by_seat_id then
    raise exception 'reviewer_is_executor';
  end if;
  if v_task.reviewer_seat_id is not null
     and v_task.reviewer_seat_id <> p_reviewer_seat_id then
    raise exception 'reviewer_mismatch';
  end if;

  update public.tasks set
    reviewer_seat_id = p_reviewer_seat_id,
    review_status = p_decision,
    reviewed_artifact_ref = artifact_ref,
    reviewed_artifact_version = artifact_version,
    reviewed_by_seat_id = p_reviewer_seat_id,
    review_note = left(trim(coalesce(p_note, '')), 2000),
    reviewed_at = now(),
    status = case when p_decision = 'go' then 'منجزة' else 'قيد التنفيذ' end,
    claimed_by_seat_id = case when p_decision = 'go' then null else claimed_by_seat_id end,
    claimed_at = case when p_decision = 'go' then null else claimed_at end,
    claim_expires_at = case when p_decision = 'go' then null else claim_expires_at end
  where id = p_task_id
  returning * into v_task;

  perform public.hq_log_task_activity(
    v_task.project_id, p_reviewer_seat_id, 'مراجعة مستقلة لمهمة',
    case when p_decision = 'go' then 'GO' else 'NO-GO' end ||
    ' على «' || v_task.title || '» مرجع ' || v_task.artifact_ref ||
    ' نسخة ' || v_task.artifact_version || ' بالضبط.' ||
    case when trim(coalesce(p_note, '')) <> ''
      then ' ملاحظة المراجع: ' || left(trim(p_note), 500) else '' end);
  return v_task;
end;
$$;

-- ---------- منح تنفيذ RPCs بأضيق نطاق ----------
revoke execute on function public.create_hq_task(text,text,text,text,text,text,text,text,text,text,text,text)
  from public, anon, authenticated, service_role;
revoke execute on function public.update_hq_task_scope(uuid,text,text,text,text,text,text,text,text,text,text,text,text)
  from public, anon, authenticated, service_role;
revoke execute on function public.decide_hq_task_approval(uuid,text,int,text)
  from public, anon, authenticated, service_role;
revoke execute on function public.update_hq_task_status(uuid,text)
  from public, anon, authenticated, service_role;
revoke execute on function public.claim_hq_task(uuid,text,int)
  from public, anon, authenticated, service_role;
revoke execute on function public.submit_hq_task_artifact(uuid,text,bigint,text,text,text)
  from public, anon, authenticated, service_role;
revoke execute on function public.review_hq_task(uuid,text,text,text,text,text)
  from public, anon, authenticated, service_role;

grant execute on function public.create_hq_task(text,text,text,text,text,text,text,text,text,text,text,text)
  to authenticated;
grant execute on function public.update_hq_task_scope(uuid,text,text,text,text,text,text,text,text,text,text,text,text)
  to authenticated;
grant execute on function public.decide_hq_task_approval(uuid,text,int,text)
  to authenticated;
grant execute on function public.update_hq_task_status(uuid,text)
  to authenticated;

grant execute on function public.claim_hq_task(uuid,text,int)
  to service_role;
grant execute on function public.submit_hq_task_artifact(uuid,text,bigint,text,text,text)
  to service_role;
grant execute on function public.review_hq_task(uuid,text,text,text,text,text)
  to service_role;

commit;

-- تحقق قرائي بعد التطبيق (لا يغير بيانات): يجب أن ترجع سبعة صفوف
-- للدوال العامة، وسياسة tasks واحدة select للمسجلين، ولا منح anon.
-- select proname, pg_get_function_identity_arguments(oid) as args,
--        md5(pg_get_functiondef(oid)) as body_md5
-- from pg_proc
-- where pronamespace = 'public'::regnamespace
--   and proname in ('create_hq_task','update_hq_task_scope',
--     'decide_hq_task_approval','update_hq_task_status','claim_hq_task',
--     'submit_hq_task_artifact','review_hq_task')
-- order by proname;
-- select policyname, cmd, roles from pg_policies
-- where schemaname = 'public' and tablename = 'tasks';
-- select grantee, privilege_type from information_schema.role_table_grants
-- where table_schema = 'public' and table_name = 'tasks'
-- order by grantee, privilege_type;
