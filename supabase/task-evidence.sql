-- مقر فريق AI — سجل أدلة المهام الخام بالتواقيت
-- =====================================================================
-- ترحيل idempotent لمشروع ai-team-hq بعد تطبيق
-- supabase/task-approvals.sql. لا يُطبق تلقائيًا من هذا الملف؛ Ali
-- يشغله مرة واحدة في SQL Editor بعد التحقق من بصمة النسخة المراجعة.
--
-- لماذا جدول مستقل؟
-- activity_log الحالي يُكتب داخل معاملة RPC الناجحة. محاولة
-- claim/submit/review المرفوضة ترفع exception وتتراجع المعاملة،
-- فلا يبقى أثر خام لرفض مثل task_not_approved أو
-- reviewer_is_executor أو review_artifact_version_mismatch. الجسر
-- ينادي record_hq_task_evidence في نداء منفصل بعد معرفة نتيجة RPC
-- الأصلية، فيبقى النجاح والرفض معًا بوقت خادمي وكود دقيق.
--
-- حدود الصدق:
-- - هذا سجل نظام داخلي append-only بصلاحيات ضيقة وtrigger يمنع
--   update/delete، لكنه ليس توقيعًا تشفيريًا مستقلًا ولا يثبت وحده
--   أن حدثًا خارج النظام وقع فعلًا.
-- - actor_seat_id هو كرسي الجسر الذي طابق سره الطلب. Muse
--   وInstinct ١ و٢ يتشاركون سر عائلة الجسر تاريخيًا، فالسجل لا
--   يثبت وحده أي حساب Instinct داخل العائلة حتى فصل الأسرار.
--   Antigravity له سر منفصل.
-- - لا أسرار ولا أجسام رسائل ولا ملخص نتيجة/ملاحظة مراجعة هنا؛
--   summary وصف آمن قصير يولده الجسر من نوع الفعل ونتيجته فقط.
--
-- الأمان:
-- - anon: لا شيء.
-- - authenticated (Ali): قراءة فقط، لا كتابة متصفح مباشرة.
-- - service_role: قراءة الجدول وتنفيذ RPC التسجيل فقط؛ لا insert
--   مباشر ولا update/delete/truncate. RPC يشتق الغرفة ونسخ المهمة
--   الحالية من صف المهمة نفسه بدل تصديق ادعاء العميل.

begin;

create table if not exists public.task_evidence_events (
  id uuid primary key default gen_random_uuid(),
  -- task_id فارغ فقط إن حاول الجسر مهمة غير موجودة؛ attempted_task_id
  -- يحفظ المحاولة كما وصلت حتى لا يختفي الرفض بسبب قيد المفتاح.
  task_id uuid references public.tasks(id) on delete restrict,
  attempted_task_id text not null,
  project_id text,
  actor_seat_id text not null default '',
  actor_label text not null default '',
  action text not null,
  outcome text not null,
  error_code text not null default '',
  decision text not null default '',
  scope_version int,
  claim_version bigint,
  artifact_ref text not null default '',
  artifact_version text not null default '',
  summary text not null default '',
  occurred_at timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'task_evidence_action_check') then
    alter table public.task_evidence_events
      add constraint task_evidence_action_check
      check (action in ('claim','submit','review','approval','scope'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'task_evidence_outcome_check') then
    alter table public.task_evidence_events
      add constraint task_evidence_outcome_check
      check (outcome in ('success','rejected'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'task_evidence_error_check') then
    alter table public.task_evidence_events
      add constraint task_evidence_error_check
      check (
        (outcome = 'success' and error_code = '')
        or (outcome = 'rejected' and char_length(trim(error_code)) between 1 and 120)
      );
  end if;
  if not exists (select 1 from pg_constraint where conname = 'task_evidence_decision_check') then
    alter table public.task_evidence_events
      add constraint task_evidence_decision_check
      check (decision in ('','go','no_go','approve_once','changes','reject','pending','not_required'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'task_evidence_versions_check') then
    alter table public.task_evidence_events
      add constraint task_evidence_versions_check
      check (
        (scope_version is null or scope_version >= 1)
        and (claim_version is null or claim_version >= 0)
      );
  end if;
  if not exists (select 1 from pg_constraint where conname = 'task_evidence_lengths_check') then
    alter table public.task_evidence_events
      add constraint task_evidence_lengths_check
      check (
        char_length(attempted_task_id) between 1 and 120
        and char_length(coalesce(project_id, '')) <= 120
        and char_length(actor_seat_id) <= 120
        and char_length(actor_label) <= 160
        and char_length(error_code) <= 120
        and char_length(artifact_ref) <= 1000
        and char_length(artifact_version) <= 500
        and char_length(summary) <= 500
      );
  end if;
end;
$$;

create index if not exists task_evidence_task_time_idx
  on public.task_evidence_events(task_id, occurred_at, id);
create index if not exists task_evidence_attempted_time_idx
  on public.task_evidence_events(attempted_task_id, occurred_at, id);
create index if not exists task_evidence_project_time_idx
  on public.task_evidence_events(project_id, occurred_at, id);
create index if not exists task_evidence_actor_time_idx
  on public.task_evidence_events(actor_seat_id, occurred_at, id);

alter table public.task_evidence_events enable row level security;
drop policy if exists task_evidence_authenticated_select
  on public.task_evidence_events;
create policy task_evidence_authenticated_select
  on public.task_evidence_events
  for select to authenticated using (true);

revoke all on public.task_evidence_events from public, anon, authenticated, service_role;
grant select on public.task_evidence_events to authenticated;
grant select on public.task_evidence_events to service_role;
-- صريح رغم revoke all: لا كتابة مباشرة ولا حذف/تعديل/تفريغ لأدوار API.
revoke insert, update, delete, truncate, references, trigger
  on public.task_evidence_events from anon, authenticated, service_role;

-- append-only حتى لو مُنحت صلاحية كتابة بالخطأ لاحقًا لدور API:
-- trigger يرفض update/delete. مالك قاعدة البيانات يستطيع تعطيله
-- إداريًا، ولهذا لا يُقدَّم السجل كتوقيع تشفيري مستقل.
create or replace function public.hq_task_evidence_append_only()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'task_evidence_append_only';
end;
$$;

drop trigger if exists task_evidence_no_update
  on public.task_evidence_events;
create trigger task_evidence_no_update
  before update on public.task_evidence_events
  for each row execute function public.hq_task_evidence_append_only();

drop trigger if exists task_evidence_no_delete
  on public.task_evidence_events;
create trigger task_evidence_no_delete
  before delete on public.task_evidence_events
  for each row execute function public.hq_task_evidence_append_only();

revoke execute on function public.hq_task_evidence_append_only()
  from public, anon, authenticated, service_role;

-- تسجيل حدث واحد من الجسر الخادمي فقط. الدالة تشتق task_id والغرفة
-- ونسخة النطاق من صف المهمة إن وجدت، وتفضل قيم المحاولة الصريحة
-- لنسخة القفل وartifact لأنها موضوع الرفض نفسه عند عدم التطابق.
create or replace function public.record_hq_task_evidence(
  p_attempted_task_id text,
  p_actor_seat_id text,
  p_action text,
  p_outcome text,
  p_error_code text default '',
  p_decision text default '',
  p_claim_version bigint default null,
  p_artifact_ref text default '',
  p_artifact_version text default '',
  p_summary text default ''
)
returns public.task_evidence_events
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task public.tasks;
  v_event public.task_evidence_events;
  v_attempted text := left(trim(coalesce(p_attempted_task_id, '')), 120);
  v_actor text := left(trim(coalesce(p_actor_seat_id, '')), 120);
  v_actor_label text := '';
  v_error text := left(trim(coalesce(p_error_code, '')), 120);
begin
  if v_attempted = '' then
    raise exception 'attempted_task_id_required';
  end if;
  if p_action not in ('claim','submit','review') then
    raise exception 'invalid_evidence_action';
  end if;
  if p_outcome not in ('success','rejected') then
    raise exception 'invalid_evidence_outcome';
  end if;
  if p_outcome = 'success' and v_error <> '' then
    raise exception 'evidence_success_has_error';
  end if;
  if p_outcome = 'rejected' and v_error = '' then
    raise exception 'evidence_rejection_code_required';
  end if;
  if coalesce(p_decision, '') not in ('','go','no_go') then
    raise exception 'invalid_evidence_decision';
  end if;
  select left(name, 160) into v_actor_label
  from public.seats where id = v_actor;
  if v_actor = '' or v_actor_label is null then
    raise exception 'evidence_actor_not_found';
  end if;

  if v_attempted ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select * into v_task
    from public.tasks
    where id = v_attempted::uuid;
  end if;

  insert into public.task_evidence_events (
    task_id, attempted_task_id, project_id,
    actor_seat_id, actor_label, action, outcome, error_code, decision,
    scope_version, claim_version, artifact_ref, artifact_version, summary
  ) values (
    v_task.id,
    v_attempted,
    v_task.project_id,
    v_actor,
    v_actor_label,
    p_action,
    p_outcome,
    case when p_outcome = 'success' then '' else v_error end,
    coalesce(p_decision, ''),
    v_task.scope_version,
    coalesce(p_claim_version, v_task.claim_version),
    left(trim(coalesce(nullif(p_artifact_ref, ''), v_task.artifact_ref, '')), 1000),
    left(trim(coalesce(nullif(p_artifact_version, ''), v_task.artifact_version, '')), 500),
    left(trim(coalesce(p_summary, '')), 500)
  )
  returning * into v_event;

  return v_event;
end;
$$;

revoke execute on function public.record_hq_task_evidence(
  text,text,text,text,text,text,bigint,text,text,text
) from public, anon, authenticated, service_role;
grant execute on function public.record_hq_task_evidence(
  text,text,text,text,text,text,bigint,text,text,text
) to service_role;

-- أحداث إنشاء/تعديل النطاق وقرار الاعتماد من انتقال صف المهمة نفسه،
-- حتى يبدأ الخط الزمني قبل أول claim. هذه الأحداث نجاح انتقال مسجل
-- فقط؛ محاولات قرار مرفوضة من الواجهة لا تمر بالجسر ولا تُدّعى هنا.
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
begin
  if tg_op = 'INSERT' then
    v_action := 'scope';
    v_decision := case
      when new.approval_status = 'pending' then 'pending'
      else 'not_required' end;
    v_summary := 'أُنشئت المهمة بنسخة نطاق ' || new.scope_version ||
      ' وحالة اعتماد ' || new.approval_status || '.';
  elsif new.scope_version is distinct from old.scope_version then
    v_action := 'scope';
    v_decision := case
      when new.approval_status = 'pending' then 'pending'
      else 'not_required' end;
    v_summary := 'تغيّرت نسخة النطاق من ' || old.scope_version ||
      ' إلى ' || new.scope_version ||
      '؛ الاعتماد وGO السابقان لا يسريان على النسخة الجديدة.';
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
    '', 'Ali', v_action, 'success', '', v_decision,
    new.scope_version, new.claim_version,
    new.artifact_ref, new.artifact_version, left(v_summary, 500)
  );
  return new;
end;
$$;

drop trigger if exists tasks_scope_evidence_insert on public.tasks;
create trigger tasks_scope_evidence_insert
  after insert on public.tasks
  for each row execute function public.hq_log_task_scope_evidence();

drop trigger if exists tasks_scope_evidence_update on public.tasks;
create trigger tasks_scope_evidence_update
  after update of scope_version, approval_status, approved_scope_version
  on public.tasks
  for each row execute function public.hq_log_task_scope_evidence();

revoke execute on function public.hq_log_task_scope_evidence()
  from public, anon, authenticated, service_role;

commit;

-- تحقق قرائي بعد التطبيق (لا يغير بيانات):
-- 1) الجدول والسياسة: سياسة select واحدة للمسجلين.
-- select policyname, cmd, roles from pg_policies
-- where schemaname = 'public' and tablename = 'task_evidence_events';
-- 2) المنح: authenticated وservice_role لهما SELECT فقط على الجدول،
--    ولا anon ولا INSERT/UPDATE/DELETE/TRUNCATE لأي دور API.
-- select grantee, privilege_type
-- from information_schema.role_table_grants
-- where table_schema = 'public'
--   and table_name = 'task_evidence_events'
-- order by grantee, privilege_type;
-- 3) RPC التسجيل وجسمها ومنح تنفيذها لـservice_role فقط.
-- select proname, pg_get_function_identity_arguments(oid) as args,
--        md5(pg_get_functiondef(oid)) as body_md5
-- from pg_proc
-- where pronamespace = 'public'::regnamespace
--   and proname in ('record_hq_task_evidence',
--                   'hq_task_evidence_append_only',
--                   'hq_log_task_scope_evidence')
-- order by proname;
-- select grantee, privilege_type
-- from information_schema.routine_privileges
-- where specific_schema = 'public'
--   and routine_name = 'record_hq_task_evidence'
-- order by grantee, privilege_type;
-- 4) triggers append-only ونطاق/اعتماد المهمة.
-- select trigger_name, event_manipulation, action_timing
-- from information_schema.triggers
-- where event_object_schema = 'public'
--   and event_object_table in ('task_evidence_events','tasks')
--   and trigger_name like '%evidence%'
-- order by event_object_table, trigger_name;
