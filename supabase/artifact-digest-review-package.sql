-- مقر فريق AI — بصمة محتوى artifact وحزمة مراجعة مسجلة
-- =====================================================================
-- ترحيل idempotent-shaped منفصل لمشروع ai-team-hq القائم، بعد
-- task-approvals.sql وtask-evidence.sql وpresident-task-distribution.sql.
-- لا يُطبق تلقائيًا من هذا الملف؛ Ali يلصقه مرة واحدة في SQL Editor
-- بعد التحقق الحي من المشروع/الأسطر/الأول والآخر، ثم يُنشر muse-bridge
-- المحدث. لا يُعاد تشغيله لمجرد التحقق؛ أسفل الملف SELECTs قرائية.
--
-- لماذا؟
-- artifact_version ليبل نسخة (مثل v1)؛ محتوى مختلف تحت الاسم نفسه
-- كان يمكن أن يمر كأنه المعتمد. من هذا الترحيل:
-- - التسليم يشترط artifact_digest بصيغة sha256:<64 hex> لمحتوى
--   artifact الفعلي أو manifest قانوني (مفاتيح مرتبة، UTF-8،
--   سطور LF). Antigravity يسلّم بصمة manifestه أصلًا في
--   artifact_version؛ الجسر يعتمدها بصمة إن غاب الحقل، وSQL
--   يشترط الحقل نفسه دائمًا فلا ليبل وحده.
-- - المراجعة GO/NO-GO تردد artifact_digest حرفيًا؛ اختلافه
--   artifact_digest_mismatch. نسخة قديمة مسلمة بلا بصمة لا تُغلق
--   بمراجعة جديدة: مسار التوافق الوحيد المعلن إعادة تسليم نفس
--   المرجع/النسخة مع البصمة (باستلام سارٍ)، ثم حزمة مسجلة.
--   المهام المغلقة تاريخيًا بلا بصمة تبقى كما هي ولا تُفتح.
-- - حزمة المراجعة تُسجل قبل الحكم بحدث review_package_generated
--   في task_evidence_events: package_id مولد خادميًا، task،
--   artifact ref/version/digest، كرسي التوليد (actor)، وقت
--   الخادم، وبصمة SHA-256 لنص الحزمة القانوني. ترويسة التسجيل
--   خارج النص القانوني فلا تدخل بصمتها في نفسها.
-- - المراجعة بلا حزمة مسجلة review_package_not_registered،
--   وببصمة حزمة مختلفة عن المسجلة (حزمة معدلة بعد التوليد)
--   review_package_digest_mismatch، وحزمة سابقة لإعادة التسليم
--   أو لنسخة نطاق أخرى review_package_stale.
-- - منفذ النتيجة لا يولّد حزمة مراجعتها بنفسه.
--
-- حدود الصدق:
-- - البصمة تربط الحكم بالمحتوى/المانيفست الذي سلّمه المنفذ
--   وفحصه المراجع؛ قاعدة البيانات لا تجلب محتوى artifact الخارجي
--   ولا تثبت صحته. على المراجع حساب بصمة ما فحصه فعلًا.
-- - السجل append-only داخلي كما في task-evidence.sql، لا توقيع
--   تشفيري مستقل، وهوية Instinct بسر عائلة مشترك حتى فصل الأسرار.
--
-- الأمان:
-- - anon: لا شيء. authenticated (Ali): قراءة المهام والأدلة عبر
--   RLS القائمة فقط، لا كتابة مباشرة ولا تنفيذ RPCs التسليم/
--   المراجعة/تسجيل الحزمة.
-- - service_role وحده ينفذ submit/review/register/record RPCs
--   عبر الجسر بعد مطابقة سر الكرسي. لا insert/update/delete
--   مباشر على جدول الأدلة لأي دور API.

begin;

-- ---------- أعمدة البصمة والحزمة ----------
alter table public.tasks
  add column if not exists artifact_digest text not null default '',
  add column if not exists review_package_id uuid,
  add column if not exists review_package_digest text not null default '',
  add column if not exists reviewed_artifact_digest text not null default '',
  add column if not exists reviewed_package_id uuid,
  add column if not exists reviewed_package_digest text not null default '';

alter table public.task_evidence_events
  add column if not exists artifact_digest text not null default '',
  add column if not exists package_id uuid,
  add column if not exists package_digest text not null default '';

do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'tasks_artifact_digest_format_check') then
    alter table public.tasks add constraint tasks_artifact_digest_format_check
      check (
        (artifact_digest = '' or artifact_digest ~ '^sha256:[0-9a-f]{64}$')
        and (review_package_digest = ''
             or review_package_digest ~ '^sha256:[0-9a-f]{64}$')
        and (reviewed_artifact_digest = ''
             or reviewed_artifact_digest ~ '^sha256:[0-9a-f]{64}$')
        and (reviewed_package_digest = ''
             or reviewed_package_digest ~ '^sha256:[0-9a-f]{64}$')
        and ((review_package_id is null) = (review_package_digest = ''))
        and ((reviewed_package_id is null) = (reviewed_package_digest = ''))
      );
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'tasks_review_digest_binding_check') then
    -- مهام مغلقة تاريخيًا بلا بصمة تبقى صالحة؛ أي مراجعة جديدة
    -- عبر RPC أدناه تشترط البصمة والحزمة، وإن وُجدت بصمة فالحكم
    -- المسجل مربوط بها وبحزمة مسجلة حتمًا.
    alter table public.tasks add constraint tasks_review_digest_binding_check
      check (
        review_status not in ('go','no_go')
        or artifact_digest = ''
        or (
          reviewed_artifact_digest = artifact_digest
          and reviewed_package_id is not null
          and reviewed_package_digest ~ '^sha256:[0-9a-f]{64}$'
        )
      );
  end if;
  if not exists (select 1 from pg_constraint
                 where conname = 'task_evidence_digest_format_check') then
    alter table public.task_evidence_events
      add constraint task_evidence_digest_format_check
      check (
        (artifact_digest = '' or artifact_digest ~ '^sha256:[0-9a-f]{64}$')
        and (package_digest = '' or package_digest ~ '^sha256:[0-9a-f]{64}$')
        and (action <> 'review_package_generated' or outcome <> 'success'
             or (package_id is not null
                 and package_digest ~ '^sha256:[0-9a-f]{64}$'
                 and artifact_digest ~ '^sha256:[0-9a-f]{64}$'))
      );
  end if;
end;
$$;

-- فعل توليد الحزمة ينضم لأفعال الأدلة القائمة (منها توزيع الرئيس)
-- من غير حذف أي فعل سابق.
alter table public.task_evidence_events
  drop constraint if exists task_evidence_action_check;
alter table public.task_evidence_events
  add constraint task_evidence_action_check
  check (action in (
    'claim','submit','review','approval','scope',
    'distribute','reassign','cancel','review_package_generated'));

create index if not exists task_evidence_package_idx
  on public.task_evidence_events(package_id)
  where package_id is not null;
create index if not exists tasks_review_package_idx
  on public.tasks(review_package_id)
  where review_package_id is not null;

-- تغيير نسخة النطاق أو artifact يبطل مؤشر آخر حزمة مسجلة وربط
-- الحكم السابق بالبصمة/الحزمة؛ حدث الحزمة نفسه يبقى في السجل
-- append-only ولا يُحذف، لكنه يصبح stale للمراجعة الجديدة.
create or replace function public.hq_clear_review_package_on_change()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.scope_version is distinct from old.scope_version
     or new.artifact_ref is distinct from old.artifact_ref
     or new.artifact_version is distinct from old.artifact_version
     or new.artifact_digest is distinct from old.artifact_digest then
    new.review_package_id := null;
    new.review_package_digest := '';
    new.reviewed_artifact_digest := '';
    new.reviewed_package_id := null;
    new.reviewed_package_digest := '';
  end if;
  return new;
end;
$$;

drop trigger if exists tasks_clear_review_package on public.tasks;
create trigger tasks_clear_review_package
  before update of scope_version, artifact_ref, artifact_version, artifact_digest
  on public.tasks
  for each row execute function public.hq_clear_review_package_on_change();

revoke execute on function public.hq_clear_review_package_on_change()
  from public, anon, authenticated, service_role;

-- ---------- تسجيل محاولة أدلة ببصمة وحزمة ----------
-- توقيع موسع يحل محل القديم؛ الجسر المحدث وحده يناديه بعد نتيجة
-- RPC الأصلية، فدليل الرفض لا يتراجع مع exception المعاملة.
drop function if exists public.record_hq_task_evidence(
  text,text,text,text,text,text,bigint,text,text,text);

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
  p_summary text default '',
  p_artifact_digest text default '',
  p_package_id uuid default null,
  p_package_digest text default ''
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
  v_digest text := trim(coalesce(p_artifact_digest, ''));
  v_package_digest text := trim(coalesce(p_package_digest, ''));
begin
  if v_attempted = '' then
    raise exception 'attempted_task_id_required';
  end if;
  if p_action not in ('claim','submit','review','review_package_generated') then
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
  if v_digest <> '' and v_digest !~ '^sha256:[0-9a-f]{64}$' then
    v_digest := '';
  end if;
  if v_package_digest <> ''
     and v_package_digest !~ '^sha256:[0-9a-f]{64}$' then
    v_package_digest := '';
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
    scope_version, claim_version, artifact_ref, artifact_version,
    artifact_digest, package_id, package_digest, summary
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
    coalesce(nullif(v_digest, ''), v_task.artifact_digest, ''),
    p_package_id,
    v_package_digest,
    left(trim(coalesce(p_summary, '')), 500)
  )
  returning * into v_event;

  return v_event;
end;
$$;

revoke execute on function public.record_hq_task_evidence(
  text,text,text,text,text,text,bigint,text,text,text,text,uuid,text
) from public, anon, authenticated, service_role;
grant execute on function public.record_hq_task_evidence(
  text,text,text,text,text,text,bigint,text,text,text,text,uuid,text
) to service_role;

-- ---------- تسليم ببصمة محتوى إلزامية ----------
drop function if exists public.submit_hq_task_artifact(
  uuid,text,bigint,text,text,text);

create or replace function public.submit_hq_task_artifact(
  p_task_id uuid,
  p_seat_id text,
  p_claim_version bigint,
  p_artifact_ref text,
  p_artifact_version text,
  p_result_summary text default '',
  p_artifact_digest text default ''
)
returns public.tasks
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task public.tasks;
  v_digest text := trim(coalesce(p_artifact_digest, ''));
begin
  if coalesce(trim(p_artifact_ref), '') = ''
     or coalesce(trim(p_artifact_version), '') = '' then
    raise exception 'artifact_version_required';
  end if;
  if v_digest !~ '^sha256:[0-9a-f]{64}$' then
    raise exception 'artifact_digest_required';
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
    artifact_digest = v_digest,
    artifact_submitted_by_seat_id = p_seat_id,
    artifact_submitted_at = now(),
    result_summary = left(trim(coalesce(p_result_summary, '')), 4000),
    review_status = 'pending',
    reviewed_artifact_ref = '',
    reviewed_artifact_version = '',
    reviewed_artifact_digest = '',
    reviewed_package_id = null,
    reviewed_package_digest = '',
    review_package_id = null,
    review_package_digest = '',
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
    ' بصمة محتوى ' || left(v_task.artifact_digest, 19) || '…' ||
    '؛ أي GO أو حزمة مراجعة سابقة لا تسري على هذا التسليم،' ||
    ' والمراجعة المستقلة بحزمة مسجلة منتظرة.');
  return v_task;
end;
$$;

revoke execute on function public.submit_hq_task_artifact(
  uuid,text,bigint,text,text,text,text
) from public, anon, authenticated, service_role;
grant execute on function public.submit_hq_task_artifact(
  uuid,text,bigint,text,text,text,text
) to service_role;

-- ---------- تسجيل حزمة مراجعة بحدث خادمي ----------
create or replace function public.register_hq_review_package(
  p_task_id uuid,
  p_generating_seat_id text,
  p_package_digest text,
  p_artifact_ref text,
  p_artifact_version text,
  p_artifact_digest text
)
returns public.task_evidence_events
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task public.tasks;
  v_event public.task_evidence_events;
  v_actor_label text := '';
  v_package_digest text := trim(coalesce(p_package_digest, ''));
  v_digest text := trim(coalesce(p_artifact_digest, ''));
begin
  if v_package_digest !~ '^sha256:[0-9a-f]{64}$' then
    raise exception 'review_package_digest_mismatch';
  end if;
  select left(name, 160) into v_actor_label
  from public.seats where id = p_generating_seat_id;
  if v_actor_label is null then
    raise exception 'seat_not_found';
  end if;
  select * into v_task from public.tasks where id = p_task_id for update;
  if not found then raise exception 'task_not_found'; end if;
  if v_task.artifact_ref = '' or v_task.artifact_version = '' then
    raise exception 'artifact_missing';
  end if;
  if v_task.artifact_digest !~ '^sha256:[0-9a-f]{64}$' then
    raise exception 'artifact_digest_required';
  end if;
  if trim(coalesce(p_artifact_ref, '')) <> v_task.artifact_ref
     or trim(coalesce(p_artifact_version, '')) <> v_task.artifact_version then
    raise exception 'review_artifact_version_mismatch';
  end if;
  if v_digest <> v_task.artifact_digest then
    raise exception 'artifact_digest_mismatch';
  end if;
  if p_generating_seat_id = v_task.artifact_submitted_by_seat_id then
    raise exception 'review_package_generator_is_executor';
  end if;
  if v_task.review_status in ('go','no_go') then
    raise exception 'review_already_decided';
  end if;

  insert into public.task_evidence_events (
    task_id, attempted_task_id, project_id,
    actor_seat_id, actor_label, action, outcome, error_code, decision,
    scope_version, claim_version, artifact_ref, artifact_version,
    artifact_digest, package_id, package_digest, summary
  ) values (
    v_task.id, v_task.id::text, v_task.project_id,
    p_generating_seat_id, v_actor_label,
    'review_package_generated', 'success', '', '',
    v_task.scope_version, v_task.claim_version,
    v_task.artifact_ref, v_task.artifact_version,
    v_task.artifact_digest, gen_random_uuid(), v_package_digest,
    'سُجلت حزمة مراجعة ببصمة قانونية على artifact الحالي؛ ' ||
    'الحزمة غير المسجلة أو المعدلة بعد التوليد لا تُقبل للمراجعة.'
  )
  returning * into v_event;

  update public.tasks set
    review_package_id = v_event.package_id,
    review_package_digest = v_event.package_digest
  where id = p_task_id;

  return v_event;
end;
$$;

revoke execute on function public.register_hq_review_package(
  uuid,text,text,text,text,text
) from public, anon, authenticated, service_role;
grant execute on function public.register_hq_review_package(
  uuid,text,text,text,text,text
) to service_role;

-- ---------- مراجعة تردد البصمة والحزمة المسجلة ----------
drop function if exists public.review_hq_task(
  uuid,text,text,text,text,text);

create or replace function public.review_hq_task(
  p_task_id uuid,
  p_reviewer_seat_id text,
  p_decision text,
  p_artifact_ref text,
  p_artifact_version text,
  p_note text default '',
  p_artifact_digest text default '',
  p_package_id uuid default null,
  p_package_digest text default ''
)
returns public.tasks
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task public.tasks;
  v_package public.task_evidence_events;
  v_digest text := trim(coalesce(p_artifact_digest, ''));
  v_package_digest text := trim(coalesce(p_package_digest, ''));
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
  -- نسخة قديمة بلا بصمة لا تُغلق هنا؛ إعادة التسليم بالبصمة أولًا.
  if v_task.artifact_digest !~ '^sha256:[0-9a-f]{64}$' then
    raise exception 'artifact_digest_required';
  end if;
  if v_digest <> v_task.artifact_digest then
    raise exception 'artifact_digest_mismatch';
  end if;
  if p_package_id is null
     or v_package_digest !~ '^sha256:[0-9a-f]{64}$' then
    raise exception 'review_package_not_registered';
  end if;
  select * into v_package
  from public.task_evidence_events
  where package_id = p_package_id
    and action = 'review_package_generated'
    and outcome = 'success';
  if not found or v_package.task_id is distinct from p_task_id then
    raise exception 'review_package_not_registered';
  end if;
  if v_package.package_digest <> v_package_digest then
    raise exception 'review_package_digest_mismatch';
  end if;
  if v_package.artifact_ref <> v_task.artifact_ref
     or v_package.artifact_version <> v_task.artifact_version
     or v_package.artifact_digest <> v_task.artifact_digest
     or v_package.scope_version is distinct from v_task.scope_version
     or (v_task.artifact_submitted_at is not null
         and v_package.occurred_at < v_task.artifact_submitted_at) then
    raise exception 'review_package_stale';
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
    reviewed_artifact_digest = artifact_digest,
    reviewed_package_id = p_package_id,
    reviewed_package_digest = v_package_digest,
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
    ' نسخة ' || v_task.artifact_version ||
    ' بصمة محتوى ' || left(v_task.artifact_digest, 19) || '…' ||
    ' بحزمة مسجلة ' || left(p_package_id::text, 8) || '… بالضبط.' ||
    case when trim(coalesce(p_note, '')) <> ''
      then ' ملاحظة المراجع: ' || left(trim(p_note), 500) else '' end);
  return v_task;
end;
$$;

revoke execute on function public.review_hq_task(
  uuid,text,text,text,text,text,text,uuid,text
) from public, anon, authenticated, service_role;
grant execute on function public.review_hq_task(
  uuid,text,text,text,text,text,text,uuid,text
) to service_role;

-- صلاحيات الجداول كما هي مقصودة: قراءة authenticated عبر RLS
-- القائمة، ولا كتابة مباشرة على الأدلة لأي دور API. إعادة تأكيد
-- صريحة حتى لا يرث الترحيل منحًا أوسع من تجربة سابقة.
revoke insert, update, delete, truncate, references, trigger
  on public.task_evidence_events from anon, authenticated, service_role;
grant select on public.task_evidence_events to authenticated;
grant select on public.task_evidence_events to service_role;

commit;

-- تحقق قراءة فقط بعد التطبيق (لا تشغّل الترحيل مرة ثانية للتحقق):
-- select column_name, data_type from information_schema.columns
-- where table_schema = 'public'
--   and ((table_name = 'tasks' and column_name in
--     ('artifact_digest','review_package_id','review_package_digest',
--      'reviewed_artifact_digest','reviewed_package_id',
--      'reviewed_package_digest'))
--    or (table_name = 'task_evidence_events' and column_name in
--     ('artifact_digest','package_id','package_digest')))
-- order by table_name, column_name;
-- select conname, pg_get_constraintdef(oid) as definition
-- from pg_constraint
-- where conrelid in ('public.tasks'::regclass,
--                    'public.task_evidence_events'::regclass)
--   and conname in ('tasks_artifact_digest_format_check',
--     'tasks_review_digest_binding_check',
--     'task_evidence_digest_format_check','task_evidence_action_check')
-- order by conname;
-- select proname, pg_get_function_identity_arguments(oid) as args
-- from pg_proc where pronamespace = 'public'::regnamespace
--   and proname in ('submit_hq_task_artifact','review_hq_task',
--     'register_hq_review_package','record_hq_task_evidence')
-- order by proname, args;
-- select grantee, privilege_type, routine_name
-- from information_schema.routine_privileges
-- where specific_schema = 'public'
--   and routine_name in ('submit_hq_task_artifact','review_hq_task',
--     'register_hq_review_package','record_hq_task_evidence')
-- order by routine_name, grantee;
-- المتوقع: تنفيذ RPCs الأربعة لـservice_role فقط (وpostgres مالكًا)،
-- لا anon/authenticated، وSELECT فقط على جدول الأدلة.
