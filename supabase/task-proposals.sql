-- مقر فريق AI — اقتراح مهمة من العضو ببوابة رئيس قبل Ali
-- =====================================================================
-- ترحيل idempotent لمشروع ai-team-hq بعد task-approvals.sql
-- وtask-evidence.sql. لا يُطبق تلقائيًا من هذا الملف؛ Ali يشغله
-- مرة واحدة في SQL Editor بعد التحقق من بصمة النسخة المراجعة.
--
-- سير العمل الملزم:
-- 1) عضو متصل يقترح عبر جسر كرسيه فقط. الاقتراح ليس مهمة،
--    ولا قابلًا للاستلام، ولا يظهر في «مستني اعتمادك» عند Ali.
-- 2) تحقق آلي صارم من الاكتمال والصيغ والتعارضات القابلة
--    للبرمجة. لا يدّعي التحقق أن الهدف مهم أو الأولوية صحيحة.
-- 3) الرئيس Muse يراجع قائمة معايير كاملة مربوطة بنسخة
--    الاقتراح وبصمة SHA-256 لمحتواه: تمرير لAli، أو طلب تعديل،
--    أو رفض، بأسباب. إن كان المقترح Muse أو تعارض الرئيس مع
--    المنفذ/مراجع النتيجة، يختار النظام نائب بوابة مستقلًا متصلًا
--    عبر الجسر؛ لا مراجعة ذاتية ولا تمرير صامت بلا مراجعة.
-- 4) بعد التمرير فقط يظهر الاقتراح عند Ali في صندوق منفصل
--    «اقتراحات مستنية مراجعتك». اعتماد Ali هنا هو اعتماد المهمة
--    الواحدة نفسه إن كان النطاق تنفيذيًا، ويحوّل الاقتراح ذريًا
--    وidempotently إلى بطاقة مهمة واحدة بنفس النطاق والنسخة.
-- 5) تعديل الاقتراح يرفع نسخته ويغير بصمته ويبطل تمرير الرئيس
--    وقرار Ali السابقين ويعيده لمراجعة الرئيس. لا allow-always.
-- 6) لا فعل خارجي أثناء الاقتراح أو مراجعة الرئيس أو قرار Ali؛
--    الفعل الخارجي إن وجد يبقى وصفًا في البطاقة حتى اعتماد Ali،
--    وتنفيذه لاحقًا خارج هذه الدوال وبنطاق البطاقة فقط.
--
-- الأمان والهوية:
-- - anon: لا شيء.
-- - authenticated (Ali، والتسجيل العام مغلق): قراءة الاقتراحات
--   وأدلتها، وقراره عبر RPC فقط؛ لا كتابة متصفح مباشرة.
-- - service_role: قراءة الجدولين وتنفيذ RPCs الجسر فقط؛ لا insert
--   أو update أو delete مباشر على جدولي الاقتراحات والأدلة.
-- - actor_seat_id هو كرسي الجسر الذي طابق سره الطلب. Muse
--   وInstinct ١ و٢ يتشاركون سر عائلة الجسر تاريخيًا، فالسجل لا
--   يثبت وحده أي حساب Instinct داخل العائلة حتى فصل الأسرار.
--   Antigravity له سر منفصل. لذلك استقلال نائب البوابة داخل
--   عائلة Muse/Instinct استقلال كراسي وسير عمل، لا إثبات
--   تشفيري كامل لهوية الحساب.
-- - سجل الأدلة append-only داخلي، لا توقيع تشفيري مستقل، ولا
--   أسرار أو أجسام رسائل فيه؛ summary وصف آمن قصير مولّد من
--   الفعل والنتيجة والنسخة والبصمة.

begin;

create extension if not exists pgcrypto;

-- ---------- جدول الاقتراحات: ليس جدول مهام ولا قابل للاستلام ----------
create table if not exists public.task_proposals (
  id uuid primary key default gen_random_uuid(),
  client_request_id text not null default '',
  project_id text not null references public.projects(id) on delete restrict,
  proposer_seat_id text not null references public.seats(id) on delete restrict,
  title text not null,
  goal text not null,
  why_now text not null,
  description text not null,
  acceptance_criteria text not null,
  scope_kind text not null default 'internal',
  workspace_path text not null default '',
  workspace_access text not null default 'none',
  scope_files text not null default '',
  external_action_mode text not null,
  external_actions text not null default '',
  expected_result text not null,
  artifact_plan text not null,
  executor_seat_id text not null references public.seats(id) on delete restrict,
  reviewer_seat_id text not null references public.seats(id) on delete restrict,
  risks text not null,
  permissions_needed text not null,
  cost_estimate text not null,
  time_estimate text not null,
  dependencies text not null,
  evidence_sources text not null,
  unknowns text not null,
  stop_conditions text not null,
  no_allow_always_ack boolean not null default false,
  status text not null default 'awaiting_president',
  proposal_version int not null default 1,
  content_hash text not null,
  duplicate_fingerprint text not null,
  automated_checks jsonb not null default '[]'::jsonb,
  gate_reviewer_seat_id text not null references public.seats(id) on delete restrict,
  president_decision text not null default '',
  president_checklist jsonb not null default '[]'::jsonb,
  president_note text not null default '',
  president_reviewed_version int,
  president_reviewed_hash text not null default '',
  president_reviewed_at timestamptz,
  ali_decision text not null default '',
  ali_note text not null default '',
  ali_reviewed_version int,
  ali_reviewed_hash text not null default '',
  ali_decided_at timestamptz,
  converted_task_id uuid,
  converted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ربط التحويل في الاتجاهين بعد وجود الجدولين: اقتراح واحد لا
-- ينتج إلا مهمة واحدة، ومهمة مولدة من اقتراح تشير لمصدرها.
alter table public.tasks
  add column if not exists source_proposal_id uuid
    references public.task_proposals(id) on delete restrict;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'task_proposals_converted_task_fk'
  ) then
    alter table public.task_proposals
      add constraint task_proposals_converted_task_fk
      foreign key (converted_task_id) references public.tasks(id)
      on delete restrict;
  end if;

  if not exists (select 1 from pg_constraint where conname = 'task_proposals_status_check') then
    alter table public.task_proposals add constraint task_proposals_status_check
      check (status in (
        'awaiting_president','president_changes_requested','president_rejected',
        'awaiting_ali','ali_changes_requested','ali_rejected',
        'approved_task_created'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'task_proposals_scope_check') then
    alter table public.task_proposals add constraint task_proposals_scope_check
      check (
        scope_kind in ('internal','execution')
        and workspace_access in ('none','read','edit')
        and external_action_mode in ('none','declared')
        and (workspace_access = 'none' and workspace_path = ''
             or workspace_access in ('read','edit')
                and char_length(trim(workspace_path)) > 0
                and char_length(trim(scope_files)) > 0)
        and (external_action_mode = 'none' and external_actions = ''
             or external_action_mode = 'declared'
                and char_length(trim(external_actions)) >= 20)
        and (scope_kind = 'execution'
             or (workspace_path = '' and workspace_access = 'none'
                 and external_action_mode = 'none' and external_actions = ''))
      );
  end if;
  if not exists (select 1 from pg_constraint where conname = 'task_proposals_people_check') then
    alter table public.task_proposals add constraint task_proposals_people_check
      check (
        executor_seat_id <> reviewer_seat_id
        and gate_reviewer_seat_id <> proposer_seat_id
        and gate_reviewer_seat_id <> executor_seat_id
        and gate_reviewer_seat_id <> reviewer_seat_id
      );
  end if;
  if not exists (select 1 from pg_constraint where conname = 'task_proposals_version_hash_check') then
    alter table public.task_proposals add constraint task_proposals_version_hash_check
      check (
        proposal_version >= 1
        and content_hash ~ '^[0-9a-f]{64}$'
        and (president_reviewed_hash = ''
             or president_reviewed_hash ~ '^[0-9a-f]{64}$')
        and (ali_reviewed_hash = '' or ali_reviewed_hash ~ '^[0-9a-f]{64}$')
      );
  end if;
  if not exists (select 1 from pg_constraint where conname = 'task_proposals_decisions_check') then
    alter table public.task_proposals add constraint task_proposals_decisions_check
      check (
        president_decision in ('','pass','changes','reject')
        and ali_decision in ('','approve','changes','reject')
        and no_allow_always_ack = true
        and (status <> 'awaiting_ali'
             or (president_decision = 'pass'
                 and president_reviewed_version = proposal_version
                 and president_reviewed_hash = content_hash))
        and (status <> 'approved_task_created'
             or (ali_decision = 'approve'
                 and ali_reviewed_version = proposal_version
                 and ali_reviewed_hash = content_hash
                 and converted_task_id is not null
                 and converted_at is not null))
      );
  end if;
  if not exists (select 1 from pg_constraint where conname = 'task_proposals_lengths_check') then
    alter table public.task_proposals add constraint task_proposals_lengths_check
      check (
        char_length(client_request_id) <= 120
        and char_length(title) between 8 and 200
        and char_length(goal) between 20 and 2000
        and char_length(why_now) between 15 and 2000
        and char_length(description) between 30 and 6000
        and char_length(acceptance_criteria) between 30 and 4000
        and char_length(workspace_path) <= 500
        and char_length(scope_files) <= 2000
        and char_length(external_actions) <= 2000
        and char_length(expected_result) between 15 and 2000
        and char_length(artifact_plan) between 20 and 2000
        and char_length(risks) between 20 and 3000
        and char_length(permissions_needed) between 8 and 2000
        and char_length(cost_estimate) between 3 and 500
        and char_length(time_estimate) between 3 and 500
        and char_length(dependencies) between 5 and 2000
        and char_length(evidence_sources) between 15 and 4000
        and char_length(unknowns) between 8 and 3000
        and char_length(stop_conditions) between 20 and 3000
        and char_length(president_note) <= 4000
        and char_length(ali_note) <= 4000
        and jsonb_typeof(automated_checks) = 'array'
        and jsonb_typeof(president_checklist) = 'array'
      );
  end if;
end;
$$;

create unique index if not exists task_proposals_client_request_uidx
  on public.task_proposals(proposer_seat_id, client_request_id)
  where client_request_id <> '';
create unique index if not exists task_proposals_active_fingerprint_uidx
  on public.task_proposals(duplicate_fingerprint)
  where status in (
    'awaiting_president','president_changes_requested','awaiting_ali',
    'ali_changes_requested','approved_task_created');
create unique index if not exists task_proposals_converted_task_uidx
  on public.task_proposals(converted_task_id)
  where converted_task_id is not null;
create unique index if not exists tasks_source_proposal_uidx
  on public.tasks(source_proposal_id)
  where source_proposal_id is not null;
create index if not exists task_proposals_status_idx
  on public.task_proposals(status, created_at);
create index if not exists task_proposals_gate_idx
  on public.task_proposals(gate_reviewer_seat_id, status, created_at);
create index if not exists task_proposals_proposer_idx
  on public.task_proposals(proposer_seat_id, created_at desc);
create index if not exists task_proposals_project_idx
  on public.task_proposals(project_id, created_at desc);

drop trigger if exists task_proposals_set_updated_at on public.task_proposals;
create trigger task_proposals_set_updated_at
  before update on public.task_proposals
  for each row execute function public.set_updated_at();

-- ---------- سجل أدلة الاقتراحات الخام، append-only ----------
create table if not exists public.task_proposal_evidence_events (
  id uuid primary key default gen_random_uuid(),
  proposal_id uuid references public.task_proposals(id) on delete restrict,
  attempted_proposal_id text not null,
  project_id text,
  actor_seat_id text not null default '',
  actor_label text not null default '',
  action text not null,
  outcome text not null,
  error_code text not null default '',
  decision text not null default '',
  proposal_version int,
  content_hash text not null default '',
  converted_task_id uuid references public.tasks(id) on delete restrict,
  summary text not null default '',
  occurred_at timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'task_proposal_evidence_action_check') then
    alter table public.task_proposal_evidence_events
      add constraint task_proposal_evidence_action_check
      check (action in (
        'create','edit','automated_validation','president_review',
        'ali_decision','convert'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'task_proposal_evidence_outcome_check') then
    alter table public.task_proposal_evidence_events
      add constraint task_proposal_evidence_outcome_check
      check (outcome in ('success','rejected'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'task_proposal_evidence_error_check') then
    alter table public.task_proposal_evidence_events
      add constraint task_proposal_evidence_error_check
      check (
        (outcome = 'success' and error_code = '')
        or (outcome = 'rejected'
            and char_length(trim(error_code)) between 1 and 120));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'task_proposal_evidence_decision_check') then
    alter table public.task_proposal_evidence_events
      add constraint task_proposal_evidence_decision_check
      check (decision in ('','pass','changes','reject','approve'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'task_proposal_evidence_lengths_check') then
    alter table public.task_proposal_evidence_events
      add constraint task_proposal_evidence_lengths_check
      check (
        char_length(attempted_proposal_id) between 1 and 120
        and char_length(coalesce(project_id, '')) <= 120
        and char_length(actor_seat_id) <= 120
        and char_length(actor_label) <= 160
        and char_length(error_code) <= 120
        and (proposal_version is null or proposal_version >= 1)
        and (content_hash = '' or content_hash ~ '^[0-9a-f]{64}$')
        and char_length(summary) <= 500
      );
  end if;
end;
$$;

create index if not exists task_proposal_evidence_proposal_time_idx
  on public.task_proposal_evidence_events(proposal_id, occurred_at, id);
create index if not exists task_proposal_evidence_attempted_time_idx
  on public.task_proposal_evidence_events(attempted_proposal_id, occurred_at, id);
create index if not exists task_proposal_evidence_actor_time_idx
  on public.task_proposal_evidence_events(actor_seat_id, occurred_at, id);

create or replace function public.hq_task_proposal_evidence_append_only()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'task_proposal_evidence_append_only';
end;
$$;

drop trigger if exists task_proposal_evidence_no_update
  on public.task_proposal_evidence_events;
create trigger task_proposal_evidence_no_update
  before update on public.task_proposal_evidence_events
  for each row execute function public.hq_task_proposal_evidence_append_only();
drop trigger if exists task_proposal_evidence_no_delete
  on public.task_proposal_evidence_events;
create trigger task_proposal_evidence_no_delete
  before delete on public.task_proposal_evidence_events
  for each row execute function public.hq_task_proposal_evidence_append_only();

-- ---------- RLS والصلاحيات: قراءة فقط وكتابة عبر RPC ----------
alter table public.task_proposals enable row level security;
alter table public.task_proposal_evidence_events enable row level security;
drop policy if exists task_proposals_authenticated_select on public.task_proposals;
create policy task_proposals_authenticated_select
  on public.task_proposals for select to authenticated using (true);
drop policy if exists task_proposal_evidence_authenticated_select
  on public.task_proposal_evidence_events;
create policy task_proposal_evidence_authenticated_select
  on public.task_proposal_evidence_events
  for select to authenticated using (true);

revoke all on public.task_proposals
  from public, anon, authenticated, service_role;
revoke all on public.task_proposal_evidence_events
  from public, anon, authenticated, service_role;
grant select on public.task_proposals to authenticated, service_role;
grant select on public.task_proposal_evidence_events
  to authenticated, service_role;
revoke insert, update, delete, truncate, references, trigger
  on public.task_proposals from anon, authenticated, service_role;
revoke insert, update, delete, truncate, references, trigger
  on public.task_proposal_evidence_events
  from anon, authenticated, service_role;

-- ---------- دوال مساعدة: تطبيع وبصمة واختيار نائب البوابة ----------
create or replace function public.hq_proposal_normalize_text(p_text text)
returns text
language sql
immutable
set search_path = public
as $$
  select trim(regexp_replace(
    translate(lower(coalesce(p_text, '')),
      'إأآٱىة٠١٢٣٤٥٦٧٨٩',
      'اااايه0123456789'),
    '[^0-9a-zء-ي]+', ' ', 'g'));
$$;

create or replace function public.hq_proposal_fingerprint(
  p_project_id text,
  p_title text,
  p_executor_seat_id text,
  p_scope_files text,
  p_external_actions text
)
returns text
language sql
immutable
set search_path = public
as $$
  select concat_ws('|',
    coalesce(p_project_id, ''),
    public.hq_proposal_normalize_text(p_title),
    coalesce(p_executor_seat_id, ''),
    public.hq_proposal_normalize_text(p_scope_files),
    public.hq_proposal_normalize_text(p_external_actions));
$$;

create or replace function public.hq_proposal_content_hash(
  p_proposer_seat_id text,
  p_project_id text,
  p_title text,
  p_goal text,
  p_why_now text,
  p_description text,
  p_acceptance_criteria text,
  p_scope_kind text,
  p_workspace_path text,
  p_workspace_access text,
  p_scope_files text,
  p_external_action_mode text,
  p_external_actions text,
  p_expected_result text,
  p_artifact_plan text,
  p_executor_seat_id text,
  p_reviewer_seat_id text,
  p_gate_reviewer_seat_id text,
  p_risks text,
  p_permissions_needed text,
  p_cost_estimate text,
  p_time_estimate text,
  p_dependencies text,
  p_evidence_sources text,
  p_unknowns text,
  p_stop_conditions text,
  p_no_allow_always_ack boolean
)
returns text
language sql
immutable
set search_path = public
as $$
  select encode(digest(convert_to(jsonb_build_object(
    'proposer_seat_id', p_proposer_seat_id,
    'project_id', p_project_id,
    'title', p_title,
    'goal', p_goal,
    'why_now', p_why_now,
    'description', p_description,
    'acceptance_criteria', p_acceptance_criteria,
    'scope_kind', p_scope_kind,
    'workspace_path', p_workspace_path,
    'workspace_access', p_workspace_access,
    'scope_files', p_scope_files,
    'external_action_mode', p_external_action_mode,
    'external_actions', p_external_actions,
    'expected_result', p_expected_result,
    'artifact_plan', p_artifact_plan,
    'executor_seat_id', p_executor_seat_id,
    'reviewer_seat_id', p_reviewer_seat_id,
    'gate_reviewer_seat_id', p_gate_reviewer_seat_id,
    'risks', p_risks,
    'permissions_needed', p_permissions_needed,
    'cost_estimate', p_cost_estimate,
    'time_estimate', p_time_estimate,
    'dependencies', p_dependencies,
    'evidence_sources', p_evidence_sources,
    'unknowns', p_unknowns,
    'stop_conditions', p_stop_conditions,
    'no_allow_always_ack', p_no_allow_always_ack
  )::text, 'UTF8'), 'sha256'), 'hex');
$$;

create or replace function public.hq_choose_proposal_gate_reviewer(
  p_proposer_seat_id text,
  p_executor_seat_id text,
  p_reviewer_seat_id text
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_candidate text;
begin
  foreach v_candidate in array array['muse','instinct','instinct-2','antigravity']
  loop
    if v_candidate in (p_proposer_seat_id, p_executor_seat_id, p_reviewer_seat_id) then
      continue;
    end if;
    if exists (
      select 1 from public.seats
      where id = v_candidate
        and enabled = true
        and connection_status = 'connected'
    ) then
      return v_candidate;
    end if;
  end loop;
  return null;
end;
$$;

create or replace function public.hq_proposal_secret_like(p_text text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(p_text, '') ~*
    '(-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----|AIza[0-9A-Za-z_-]{20,}|sb_(secret|publishable)_[0-9A-Za-z_-]{12,}|sk-(proj-)?[0-9A-Za-z_-]{20,}|eyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}|Bearer[[:space:]]+[0-9A-Za-z._~+/-]{16,}|(password|passwd|api[_ -]?key|access[_ -]?token|secret)[[:space:]]*[:=][[:space:]]*\S{6,}|(كلمة[[:space:]]*السر|كلمة[[:space:]]*المرور|مفتاح[[:space:]]*API|توكن)[[:space:]]*[:=][[:space:]]*\S{6,})';
$$;

create or replace function public.hq_proposal_placeholder_like(p_text text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(p_text, '') ~*
    '(^|[[:space:]])(todo|tbd|placeholder|لاحقًا|لاحقا|غير معروف|مش معروف|هنشوف|يُحدد لاحقًا)([[:space:]]|$|[.،:؛])';
$$;

-- ---------- التحقق الآلي الخادمي: صيغ وتعـارضات فقط، لا حكم معنوي ----------
create or replace function public.hq_validate_task_proposal(
  p_exclude_proposal_id uuid,
  p_proposer_seat_id text,
  p_project_id text,
  p_title text,
  p_goal text,
  p_why_now text,
  p_description text,
  p_acceptance_criteria text,
  p_scope_kind text,
  p_workspace_path text,
  p_workspace_access text,
  p_scope_files text,
  p_external_action_mode text,
  p_external_actions text,
  p_expected_result text,
  p_artifact_plan text,
  p_executor_seat_id text,
  p_reviewer_seat_id text,
  p_risks text,
  p_permissions_needed text,
  p_cost_estimate text,
  p_time_estimate text,
  p_dependencies text,
  p_evidence_sources text,
  p_unknowns text,
  p_stop_conditions text,
  p_no_allow_always_ack boolean
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_gate text;
  v_fingerprint text;
  v_hash text;
  v_criteria_lines int;
  v_all_text text;
begin
  if char_length(trim(coalesce(p_title, ''))) < 8
     or char_length(trim(coalesce(p_goal, ''))) < 20
     or char_length(trim(coalesce(p_why_now, ''))) < 15
     or char_length(trim(coalesce(p_description, ''))) < 30
     or public.hq_proposal_placeholder_like(
          concat_ws(' ', p_title, p_goal, p_why_now, p_description)) then
    raise exception 'proposal_goal_why_now_invalid';
  end if;
  if not exists (select 1 from public.projects where id = p_project_id) then
    raise exception 'proposal_room_invalid';
  end if;
  if p_scope_kind not in ('internal','execution')
     or (p_scope_kind = 'internal' and (
          coalesce(p_workspace_path, '') <> ''
          or p_workspace_access <> 'none'
          or p_external_action_mode <> 'none'
          or coalesce(p_external_actions, '') <> ''))
     or (p_scope_kind = 'execution'
         and char_length(trim(coalesce(p_scope_files, ''))) < 5
         and p_external_action_mode <> 'declared') then
    raise exception 'proposal_scope_exact_invalid';
  end if;
  if p_workspace_access not in ('none','read','edit')
     or (p_workspace_access = 'none' and coalesce(p_workspace_path, '') <> '')
     or (p_workspace_access in ('read','edit') and (
          char_length(trim(coalesce(p_workspace_path, ''))) < 3
          or char_length(trim(coalesce(p_scope_files, ''))) < 5)) then
    raise exception 'proposal_workspace_access_files_invalid';
  end if;
  if p_external_action_mode not in ('none','declared')
     or (p_external_action_mode = 'none'
         and coalesce(p_external_actions, '') <> '')
     or (p_external_action_mode = 'declared'
         and char_length(trim(coalesce(p_external_actions, ''))) < 20) then
    raise exception 'proposal_external_action_explicit_invalid';
  end if;
  -- منفذ Antigravity عند بوابة الاقتراح نفسها: تنفيذ بفولدر وread/edit
  -- وscope_files آلي صارم وبلا فعل خارجي، حتى لا يعتمد Ali بطاقة
  -- سيرفضها المنفذ. لا يلغي هذا فحص الجهاز لاحقًا: فولدر إعدادات
  -- الجهاز وpreflight الذري والبصمات وحظر الفعل الخارجي قائمة عند
  -- التنفيذ، واعتماد الاقتراح لا يضيف فولدرًا لإعدادات الجهاز.
  -- يعتمد على hq_antigravity_scope_files_valid من
  -- antigravity-task-executor.sql، فيُطبق ذلك الترحيل قبل هذا.
  if p_executor_seat_id = 'antigravity'
     and (p_scope_kind <> 'execution'
          or p_workspace_access not in ('read','edit')
          or char_length(trim(coalesce(p_workspace_path, ''))) < 3
          or p_external_action_mode <> 'none'
          or coalesce(p_external_actions, '') <> ''
          or not public.hq_antigravity_scope_files_valid(p_scope_files)) then
    raise exception 'proposal_scope_exact_invalid';
  end if;
  if char_length(trim(coalesce(p_expected_result, ''))) < 15
     or char_length(trim(coalesce(p_artifact_plan, ''))) < 20
     or coalesce(p_artifact_plan, '') !~*
        '(artifact|مرجع|نسخة|بصمة|hash|sha|تقرير|ملف|رابط|اختبار|commit|version)' then
    raise exception 'proposal_artifact_verifiable_invalid';
  end if;
  select count(*) into v_criteria_lines
  from regexp_split_to_table(coalesce(p_acceptance_criteria, ''), E'\n|؛|;') line
  where trim(line) <> '';
  if char_length(trim(coalesce(p_acceptance_criteria, ''))) < 30
     or v_criteria_lines < 2
     or coalesce(p_acceptance_criteria, '') !~*
        '([0-9٠-٩%]|GO|NO-GO|pass|fail|اختبار|ناجح|فاشل|صفر|كل[[:space:]]|جميع|على الأقل|لا يزيد|لا يقل)' then
    raise exception 'proposal_acceptance_measurable_invalid';
  end if;
  if p_executor_seat_id = p_reviewer_seat_id then
    raise exception 'proposal_reviewer_is_executor';
  end if;
  if not exists (
       select 1 from public.seats
       where id = p_proposer_seat_id and enabled = true
         and connection_status = 'connected')
     or not exists (
       select 1 from public.seats
       where id = p_executor_seat_id and enabled = true
         and connection_status = 'connected')
     or not exists (
       select 1 from public.seats
       where id = p_reviewer_seat_id and enabled = true
         and connection_status = 'connected') then
    raise exception 'proposal_seat_not_connected';
  end if;
  v_gate := public.hq_choose_proposal_gate_reviewer(
    p_proposer_seat_id, p_executor_seat_id, p_reviewer_seat_id);
  if v_gate is null then
    raise exception 'proposal_no_independent_gate_reviewer';
  end if;
  if char_length(trim(coalesce(p_risks, ''))) < 20
     or char_length(trim(coalesce(p_permissions_needed, ''))) < 8
     or char_length(trim(coalesce(p_unknowns, ''))) < 8
     or public.hq_proposal_placeholder_like(
          concat_ws(' ', p_risks, p_permissions_needed, p_unknowns)) then
    raise exception 'proposal_risks_permissions_invalid';
  end if;
  if char_length(trim(coalesce(p_cost_estimate, ''))) < 3
     or coalesce(p_cost_estimate, '') !~* '([0-9٠-٩]|مجاني|صفر|لا تكلفة|بدون تكلفة)'
     or coalesce(p_time_estimate, '') !~ '[0-9٠-٩]'
     or coalesce(p_time_estimate, '') !~*
        '(دقيقة|دقائق|ساعة|ساعات|يوم|أيام|minute|hour|day)'
     or char_length(trim(coalesce(p_dependencies, ''))) < 5 then
    raise exception 'proposal_cost_time_dependencies_invalid';
  end if;

  v_fingerprint := public.hq_proposal_fingerprint(
    p_project_id, p_title, p_executor_seat_id,
    p_scope_files, p_external_actions);
  if exists (
       select 1 from public.task_proposals proposal
       where proposal.duplicate_fingerprint = v_fingerprint
         and proposal.status in (
           'awaiting_president','president_changes_requested','awaiting_ali',
           'ali_changes_requested','approved_task_created')
         and (p_exclude_proposal_id is null
              or proposal.id <> p_exclude_proposal_id))
     or exists (
       select 1 from public.tasks task
       where task.project_id = p_project_id
         and task.status not in ('منجزة','مرفوضة')
         and task.assignee_seat_id = p_executor_seat_id
         and public.hq_proposal_normalize_text(task.title)
             = public.hq_proposal_normalize_text(p_title)) then
    raise exception 'proposal_duplicate_existing';
  end if;
  if char_length(trim(coalesce(p_evidence_sources, ''))) < 15
     or (p_external_action_mode = 'declared'
         and coalesce(p_evidence_sources, '') !~*
           '(https?://|مصدر|رسمي|دليل|source|official)') then
    raise exception 'proposal_evidence_sources_invalid';
  end if;
  v_all_text := concat_ws(E'\n',
    p_title, p_goal, p_why_now, p_description, p_acceptance_criteria,
    p_workspace_path, p_scope_files, p_external_actions, p_expected_result,
    p_artifact_plan, p_risks, p_permissions_needed, p_cost_estimate,
    p_time_estimate, p_dependencies, p_evidence_sources, p_unknowns,
    p_stop_conditions);
  if public.hq_proposal_secret_like(v_all_text) then
    raise exception 'proposal_secret_detected';
  end if;
  if char_length(trim(coalesce(p_stop_conditions, ''))) < 20
     or coalesce(p_stop_conditions, '') !~*
        '(توقف|إيقاف|ارجع|لا تكمل|stop|halt|abort)' then
    raise exception 'proposal_stop_conditions_invalid';
  end if;
  if coalesce(p_no_allow_always_ack, false) <> true
     or concat_ws(E'\n', p_description, p_scope_files,
          p_external_actions, p_stop_conditions)
        ~* '(^|[^لا][[:space:]])(allow[[:space:]]+always|سماح[[:space:]]+دائم|اعتماد[[:space:]]+دائم)' then
    raise exception 'proposal_no_allow_always_invalid';
  end if;

  v_hash := public.hq_proposal_content_hash(
    p_proposer_seat_id, p_project_id, p_title, p_goal, p_why_now,
    p_description, p_acceptance_criteria, p_scope_kind, p_workspace_path,
    p_workspace_access, p_scope_files, p_external_action_mode,
    p_external_actions, p_expected_result, p_artifact_plan,
    p_executor_seat_id, p_reviewer_seat_id, v_gate, p_risks,
    p_permissions_needed, p_cost_estimate, p_time_estimate, p_dependencies,
    p_evidence_sources, p_unknowns, p_stop_conditions,
    p_no_allow_always_ack);

  return jsonb_build_object(
    'gate_reviewer_seat_id', v_gate,
    'duplicate_fingerprint', v_fingerprint,
    'content_hash', v_hash,
    'automated_checks', jsonb_build_array(
      jsonb_build_object('key','goal_why_now','label','هدف واضح ولماذا الآن',
        'status','needs_president','detail','الحقول مكتملة صيغيًا؛ الجودة والأولوية حكم الرئيس.'),
      jsonb_build_object('key','room_fit','label','الغرفة / المشروع الصحيح',
        'status','needs_president','detail','الغرفة موجودة؛ ملاءمتها حكم الرئيس.'),
      jsonb_build_object('key','scope_exact','label','نطاق دقيق وحدود صريحة',
        'status','needs_president','detail','لا تعارض صيغي في النطاق؛ كفاية الحدود حكم الرئيس.'),
      jsonb_build_object('key','workspace_access_files','label','الفولدر والوصول والملفات',
        'status','needs_president','detail','الفولدر والوصول والملفات متسقة صيغيًا؛ أمانها حكم الرئيس.'),
      jsonb_build_object('key','external_action_explicit','label','الفعل الخارجي مصرح أو منفي',
        'status','needs_president','detail','الفعل الخارجي مصرح بوجهته أو منفي صراحة؛ لا تنفيذ أثناء الاقتراح.'),
      jsonb_build_object('key','artifact_verifiable','label','نتيجة وartifact قابلان للتحقق',
        'status','needs_president','detail','خطة artifact تسمي مرجعًا/نسخة قابلة للفحص؛ كفايتها حكم الرئيس.'),
      jsonb_build_object('key','acceptance_measurable','label','معايير قبول قابلة للقياس',
        'status','needs_president','detail','المعايير متعددة وفيها حد قابل للقياس؛ كفايتها حكم الرئيس.'),
      jsonb_build_object('key','executor_reviewer_independent','label','منفذ ومراجع مستقل ومتصلان',
        'status','needs_president','detail','الكراسي متصلة ومفعّلة ومراجع النتيجة غير المنفذ ومراجع البوابة مستقل بالكرسي.'),
      jsonb_build_object('key','risks_permissions','label','المخاطر والصلاحيات',
        'status','needs_president','detail','المخاطر والصلاحيات وغير المثبت مكتوبة؛ قبولها حكم الرئيس.'),
      jsonb_build_object('key','cost_time_dependencies','label','التكلفة والوقت والاعتماديات',
        'status','needs_president','detail','التكلفة والوقت والاعتماديات بصيغ صريحة؛ واقعيتها حكم الرئيس.'),
      jsonb_build_object('key','duplicate_checked','label','عدم تكرار مهمة أو اقتراح قائم',
        'status','needs_president','detail','لا تكرار مطابق آليًا؛ التكرار القريب والمعنوي حكم الرئيس.'),
      jsonb_build_object('key','evidence_sources','label','أدلة أو مصادر خام عند الحاجة',
        'status','needs_president','detail','الأدلة/المصادر مكتوبة؛ كفايتها وصدقها حكم الرئيس.'),
      jsonb_build_object('key','no_secrets','label','لا أسرار في الاقتراح',
        'status','pass','detail','لا نمط سر معروف؛ صيغة غريبة قد لا يلتقطها الفحص.'),
      jsonb_build_object('key','stop_conditions','label','شروط إيقاف واضحة',
        'status','needs_president','detail','شروط الإيقاف تسمي التوقف والرجوع؛ كفايتها حكم الرئيس.'),
      jsonb_build_object('key','no_allow_always','label','لا allow-always',
        'status','pass','detail','إقرار صريح باعتماد المهمة ونطاقها ونسختها فقط.')
    ));
end;
$$;

-- ---------- كتابة الأدلة الداخلية ومسجلا المحاولات المرفوضة ----------
create or replace function public.hq_log_task_proposal_evidence(
  p_proposal_id uuid,
  p_attempted_proposal_id text,
  p_project_id text,
  p_actor_seat_id text,
  p_actor_label text,
  p_action text,
  p_outcome text,
  p_error_code text,
  p_decision text,
  p_proposal_version int,
  p_content_hash text,
  p_converted_task_id uuid,
  p_summary text
)
returns public.task_proposal_evidence_events
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event public.task_proposal_evidence_events;
  v_label text := trim(coalesce(p_actor_label, ''));
begin
  if v_label = '' and coalesce(p_actor_seat_id, '') <> '' then
    select name into v_label from public.seats where id = p_actor_seat_id;
  end if;
  insert into public.task_proposal_evidence_events(
    proposal_id, attempted_proposal_id, project_id, actor_seat_id,
    actor_label, action, outcome, error_code, decision,
    proposal_version, content_hash, converted_task_id, summary)
  values (
    p_proposal_id,
    left(coalesce(nullif(trim(p_attempted_proposal_id), ''), 'unknown'), 120),
    nullif(left(trim(coalesce(p_project_id, '')), 120), ''),
    left(trim(coalesce(p_actor_seat_id, '')), 120),
    left(coalesce(v_label, ''), 160),
    p_action, p_outcome,
    left(trim(coalesce(p_error_code, '')), 120),
    coalesce(p_decision, ''),
    p_proposal_version,
    coalesce(p_content_hash, ''),
    p_converted_task_id,
    left(trim(coalesce(p_summary, '')), 500))
  returning * into v_event;
  return v_event;
end;
$$;

-- الجسر يسجل محاولة مرفوضة بعد rollback دالة العملية الأصلية.
-- لا يقبل summary حرًا طويلًا ولا أسرارًا؛ الجسر يولّد وصفًا آمنًا.
create or replace function public.record_hq_task_proposal_evidence(
  p_attempted_proposal_id text,
  p_actor_seat_id text,
  p_action text,
  p_outcome text,
  p_error_code text default '',
  p_decision text default '',
  p_proposal_version int default null,
  p_content_hash text default '',
  p_summary text default ''
)
returns public.task_proposal_evidence_events
language plpgsql
security definer
set search_path = public
as $$
declare
  v_proposal public.task_proposals;
  v_proposal_id uuid;
begin
  if p_action not in ('create','edit','automated_validation',
                      'president_review','ali_decision','convert')
     or p_outcome not in ('success','rejected')
     or coalesce(p_decision, '') not in ('','pass','changes','reject','approve')
     or char_length(trim(coalesce(p_attempted_proposal_id, ''))) not between 1 and 120
     or char_length(trim(coalesce(p_summary, ''))) > 500
     or public.hq_proposal_secret_like(coalesce(p_summary, ''))
     or (coalesce(p_content_hash, '') <> ''
         and p_content_hash !~ '^[0-9a-f]{64}$') then
    raise exception 'proposal_evidence_input_invalid';
  end if;
  if coalesce(p_actor_seat_id, '') <> ''
     and not exists (select 1 from public.seats where id = p_actor_seat_id) then
    raise exception 'proposal_evidence_actor_invalid';
  end if;
  begin
    v_proposal_id := p_attempted_proposal_id::uuid;
  exception when invalid_text_representation then
    v_proposal_id := null;
  end;
  if v_proposal_id is not null then
    select * into v_proposal from public.task_proposals where id = v_proposal_id;
    if not found then v_proposal_id := null; end if;
  end if;
  return public.hq_log_task_proposal_evidence(
    v_proposal_id, p_attempted_proposal_id,
    case when v_proposal_id is null then null else v_proposal.project_id end,
    coalesce(p_actor_seat_id, ''), '', p_action, p_outcome,
    coalesce(p_error_code, ''), coalesce(p_decision, ''),
    coalesce(p_proposal_version,
      case when v_proposal_id is null then null else v_proposal.proposal_version end),
    coalesce(nullif(p_content_hash, ''),
      case when v_proposal_id is null then '' else v_proposal.content_hash end),
    case when v_proposal_id is null then null else v_proposal.converted_task_id end,
    coalesce(nullif(trim(p_summary), ''),
      'محاولة ' || p_action || ' انتهت بـ' || p_outcome || '.'));
end;
$$;

-- قرار Ali المرفوض يرتد مع RPC القرار، فالواجهة تسجله بنداء
-- مقيد منفصل: فعل وقرار Ali فقط، كود من قائمة، وsummary خادمي.
create or replace function public.record_hq_task_proposal_ali_attempt(
  p_proposal_id uuid,
  p_decision text,
  p_error_code text,
  p_expected_version int default null,
  p_expected_hash text default ''
)
returns public.task_proposal_evidence_events
language plpgsql
security definer
set search_path = public
as $$
declare
  v_proposal public.task_proposals;
begin
  if auth.uid() is null then
    raise exception 'proposal_ali_authentication_required';
  end if;
  if p_decision not in ('approve','changes','reject')
     or p_error_code not in (
       'proposal_not_awaiting_ali','proposal_version_mismatch',
       'proposal_president_pass_mismatch','proposal_decision_note_required',
       'proposal_already_converted','proposal_not_found')
     or (coalesce(p_expected_hash, '') <> ''
         and p_expected_hash !~ '^[0-9a-f]{64}$') then
    raise exception 'proposal_evidence_input_invalid';
  end if;
  select * into v_proposal from public.task_proposals where id = p_proposal_id;
  if not found then
    raise exception 'proposal_not_found';
  end if;
  return public.hq_log_task_proposal_evidence(
    v_proposal.id, v_proposal.id::text, v_proposal.project_id,
    '', 'Ali', 'ali_decision', 'rejected', p_error_code, p_decision,
    coalesce(p_expected_version, v_proposal.proposal_version),
    coalesce(nullif(p_expected_hash, ''), v_proposal.content_hash),
    v_proposal.converted_task_id,
    'قرار Ali على الاقتراح رُفض خادميًا بالكود ' || p_error_code ||
    '؛ لم تُنشأ مهمة ولم يتغير النطاق.');
end;
$$;

-- ---------- إنشاء اقتراح عبر جسر كرسي المقترح فقط ----------
create or replace function public.create_hq_task_proposal(
  p_proposer_seat_id text,
  p_client_request_id text,
  p_project_id text,
  p_title text,
  p_goal text,
  p_why_now text,
  p_description text,
  p_acceptance_criteria text,
  p_scope_kind text,
  p_workspace_path text,
  p_workspace_access text,
  p_scope_files text,
  p_external_action_mode text,
  p_external_actions text,
  p_expected_result text,
  p_artifact_plan text,
  p_executor_seat_id text,
  p_reviewer_seat_id text,
  p_risks text,
  p_permissions_needed text,
  p_cost_estimate text,
  p_time_estimate text,
  p_dependencies text,
  p_evidence_sources text,
  p_unknowns text,
  p_stop_conditions text,
  p_no_allow_always_ack boolean
)
returns public.task_proposals
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing public.task_proposals;
  v_proposal public.task_proposals;
  v_validation jsonb;
  v_client_request_id text := left(trim(coalesce(p_client_request_id, '')), 120);
  v_scope_kind text := coalesce(nullif(trim(coalesce(p_scope_kind, '')), ''), 'internal');
  v_workspace_access text := coalesce(
    nullif(trim(coalesce(p_workspace_access, '')), ''), 'none');
  v_external_mode text := trim(coalesce(p_external_action_mode, ''));
begin
  if v_external_mode = '' and trim(coalesce(p_external_actions, '')) <> '' then
    v_external_mode := 'declared';
  end if;

  if v_client_request_id <> '' then
    select * into v_existing from public.task_proposals
    where proposer_seat_id = p_proposer_seat_id
      and client_request_id = v_client_request_id;
    if found then
      if v_existing.project_id = trim(p_project_id)
         and v_existing.title = trim(p_title)
         and v_existing.goal = trim(p_goal)
         and v_existing.why_now = trim(p_why_now)
         and v_existing.description = trim(p_description)
         and v_existing.acceptance_criteria = trim(p_acceptance_criteria)
         and v_existing.scope_kind = v_scope_kind
         and v_existing.workspace_path = trim(coalesce(p_workspace_path, ''))
         and v_existing.workspace_access = v_workspace_access
         and v_existing.scope_files = trim(coalesce(p_scope_files, ''))
         and v_existing.external_action_mode = v_external_mode
         and v_existing.external_actions = trim(coalesce(p_external_actions, ''))
         and v_existing.expected_result = trim(p_expected_result)
         and v_existing.artifact_plan = trim(p_artifact_plan)
         and v_existing.executor_seat_id = trim(p_executor_seat_id)
         and v_existing.reviewer_seat_id = trim(p_reviewer_seat_id)
         and v_existing.risks = trim(p_risks)
         and v_existing.permissions_needed = trim(p_permissions_needed)
         and v_existing.cost_estimate = trim(p_cost_estimate)
         and v_existing.time_estimate = trim(p_time_estimate)
         and v_existing.dependencies = trim(p_dependencies)
         and v_existing.evidence_sources = trim(p_evidence_sources)
         and v_existing.unknowns = trim(p_unknowns)
         and v_existing.stop_conditions = trim(p_stop_conditions)
         and v_existing.no_allow_always_ack = coalesce(p_no_allow_always_ack, false) then
        return v_existing;
      end if;
      raise exception 'proposal_client_request_conflict';
    end if;
  end if;

  v_validation := public.hq_validate_task_proposal(
    null, p_proposer_seat_id, trim(p_project_id), trim(p_title),
    trim(p_goal), trim(p_why_now), trim(p_description),
    trim(p_acceptance_criteria), v_scope_kind,
    trim(coalesce(p_workspace_path, '')), v_workspace_access,
    trim(coalesce(p_scope_files, '')), v_external_mode,
    trim(coalesce(p_external_actions, '')), trim(p_expected_result),
    trim(p_artifact_plan), trim(p_executor_seat_id),
    trim(p_reviewer_seat_id), trim(p_risks), trim(p_permissions_needed),
    trim(p_cost_estimate), trim(p_time_estimate), trim(p_dependencies),
    trim(p_evidence_sources), trim(p_unknowns), trim(p_stop_conditions),
    coalesce(p_no_allow_always_ack, false));

  begin
    insert into public.task_proposals(
      client_request_id, project_id, proposer_seat_id, title, goal, why_now,
      description, acceptance_criteria, scope_kind, workspace_path,
      workspace_access, scope_files, external_action_mode, external_actions,
      expected_result, artifact_plan, executor_seat_id, reviewer_seat_id,
      risks, permissions_needed, cost_estimate, time_estimate, dependencies,
      evidence_sources, unknowns, stop_conditions, no_allow_always_ack,
      status, proposal_version, content_hash, duplicate_fingerprint,
      automated_checks, gate_reviewer_seat_id)
    values (
      v_client_request_id, trim(p_project_id), p_proposer_seat_id,
      trim(p_title), trim(p_goal), trim(p_why_now), trim(p_description),
      trim(p_acceptance_criteria), v_scope_kind,
      trim(coalesce(p_workspace_path, '')), v_workspace_access,
      trim(coalesce(p_scope_files, '')), v_external_mode,
      trim(coalesce(p_external_actions, '')), trim(p_expected_result),
      trim(p_artifact_plan), trim(p_executor_seat_id),
      trim(p_reviewer_seat_id), trim(p_risks), trim(p_permissions_needed),
      trim(p_cost_estimate), trim(p_time_estimate), trim(p_dependencies),
      trim(p_evidence_sources), trim(p_unknowns), trim(p_stop_conditions),
      coalesce(p_no_allow_always_ack, false),
      'awaiting_president', 1, v_validation->>'content_hash',
      v_validation->>'duplicate_fingerprint',
      v_validation->'automated_checks',
      v_validation->>'gate_reviewer_seat_id')
    returning * into v_proposal;
  exception when unique_violation then
    raise exception 'proposal_duplicate_existing';
  end;

  perform public.hq_log_task_proposal_evidence(
    v_proposal.id, v_proposal.id::text, v_proposal.project_id,
    p_proposer_seat_id, '', 'automated_validation', 'success', '', '',
    v_proposal.proposal_version, v_proposal.content_hash, null,
    'التحقق الآلي نجح صيغيًا؛ الحكم المعنوي والأولوية والمخاطر للرئيس. مرجح البوابة: ' ||
    v_proposal.gate_reviewer_seat_id || '.');
  perform public.hq_log_task_proposal_evidence(
    v_proposal.id, v_proposal.id::text, v_proposal.project_id,
    p_proposer_seat_id, '', 'create', 'success', '', '',
    v_proposal.proposal_version, v_proposal.content_hash, null,
    'أُنشئ اقتراح بانتظار الرئيس؛ ليس مهمة ولا يظهر عند Ali قبل التمرير.');
  return v_proposal;
end;
$$;

-- ---------- تعديل المقترح: نسخة جديدة وتمريران سابقان باطلان ----------
create or replace function public.update_hq_task_proposal(
  p_proposer_seat_id text,
  p_proposal_id uuid,
  p_expected_version int,
  p_expected_hash text,
  p_project_id text,
  p_title text,
  p_goal text,
  p_why_now text,
  p_description text,
  p_acceptance_criteria text,
  p_scope_kind text,
  p_workspace_path text,
  p_workspace_access text,
  p_scope_files text,
  p_external_action_mode text,
  p_external_actions text,
  p_expected_result text,
  p_artifact_plan text,
  p_executor_seat_id text,
  p_reviewer_seat_id text,
  p_risks text,
  p_permissions_needed text,
  p_cost_estimate text,
  p_time_estimate text,
  p_dependencies text,
  p_evidence_sources text,
  p_unknowns text,
  p_stop_conditions text,
  p_no_allow_always_ack boolean
)
returns public.task_proposals
language plpgsql
security definer
set search_path = public
as $$
declare
  v_proposal public.task_proposals;
  v_validation jsonb;
  v_scope_kind text := coalesce(nullif(trim(coalesce(p_scope_kind, '')), ''), 'internal');
  v_workspace_access text := coalesce(
    nullif(trim(coalesce(p_workspace_access, '')), ''), 'none');
  v_external_mode text := trim(coalesce(p_external_action_mode, ''));
begin
  if v_external_mode = '' and trim(coalesce(p_external_actions, '')) <> '' then
    v_external_mode := 'declared';
  end if;
  select * into v_proposal from public.task_proposals
  where id = p_proposal_id for update;
  if not found then raise exception 'proposal_not_found'; end if;
  if v_proposal.proposer_seat_id <> p_proposer_seat_id then
    raise exception 'proposal_not_proposer';
  end if;
  if v_proposal.status = 'approved_task_created' then
    raise exception 'proposal_already_converted';
  end if;

  -- إعادة إرسال نفس المحتوى بعد نجاح تعديل سابق idempotent.
  if v_proposal.project_id = trim(p_project_id)
     and v_proposal.title = trim(p_title)
     and v_proposal.goal = trim(p_goal)
     and v_proposal.why_now = trim(p_why_now)
     and v_proposal.description = trim(p_description)
     and v_proposal.acceptance_criteria = trim(p_acceptance_criteria)
     and v_proposal.scope_kind = v_scope_kind
     and v_proposal.workspace_path = trim(coalesce(p_workspace_path, ''))
     and v_proposal.workspace_access = v_workspace_access
     and v_proposal.scope_files = trim(coalesce(p_scope_files, ''))
     and v_proposal.external_action_mode = v_external_mode
     and v_proposal.external_actions = trim(coalesce(p_external_actions, ''))
     and v_proposal.expected_result = trim(p_expected_result)
     and v_proposal.artifact_plan = trim(p_artifact_plan)
     and v_proposal.executor_seat_id = trim(p_executor_seat_id)
     and v_proposal.reviewer_seat_id = trim(p_reviewer_seat_id)
     and v_proposal.risks = trim(p_risks)
     and v_proposal.permissions_needed = trim(p_permissions_needed)
     and v_proposal.cost_estimate = trim(p_cost_estimate)
     and v_proposal.time_estimate = trim(p_time_estimate)
     and v_proposal.dependencies = trim(p_dependencies)
     and v_proposal.evidence_sources = trim(p_evidence_sources)
     and v_proposal.unknowns = trim(p_unknowns)
     and v_proposal.stop_conditions = trim(p_stop_conditions)
     and v_proposal.no_allow_always_ack = coalesce(p_no_allow_always_ack, false) then
    return v_proposal;
  end if;
  if p_expected_version is distinct from v_proposal.proposal_version
     or coalesce(p_expected_hash, '') <> v_proposal.content_hash then
    raise exception 'proposal_version_mismatch';
  end if;

  v_validation := public.hq_validate_task_proposal(
    v_proposal.id, p_proposer_seat_id, trim(p_project_id), trim(p_title),
    trim(p_goal), trim(p_why_now), trim(p_description),
    trim(p_acceptance_criteria), v_scope_kind,
    trim(coalesce(p_workspace_path, '')), v_workspace_access,
    trim(coalesce(p_scope_files, '')), v_external_mode,
    trim(coalesce(p_external_actions, '')), trim(p_expected_result),
    trim(p_artifact_plan), trim(p_executor_seat_id),
    trim(p_reviewer_seat_id), trim(p_risks), trim(p_permissions_needed),
    trim(p_cost_estimate), trim(p_time_estimate), trim(p_dependencies),
    trim(p_evidence_sources), trim(p_unknowns), trim(p_stop_conditions),
    coalesce(p_no_allow_always_ack, false));

  begin
    update public.task_proposals set
      project_id = trim(p_project_id),
      title = trim(p_title), goal = trim(p_goal), why_now = trim(p_why_now),
      description = trim(p_description),
      acceptance_criteria = trim(p_acceptance_criteria),
      scope_kind = v_scope_kind,
      workspace_path = trim(coalesce(p_workspace_path, '')),
      workspace_access = v_workspace_access,
      scope_files = trim(coalesce(p_scope_files, '')),
      external_action_mode = v_external_mode,
      external_actions = trim(coalesce(p_external_actions, '')),
      expected_result = trim(p_expected_result),
      artifact_plan = trim(p_artifact_plan),
      executor_seat_id = trim(p_executor_seat_id),
      reviewer_seat_id = trim(p_reviewer_seat_id),
      risks = trim(p_risks),
      permissions_needed = trim(p_permissions_needed),
      cost_estimate = trim(p_cost_estimate),
      time_estimate = trim(p_time_estimate),
      dependencies = trim(p_dependencies),
      evidence_sources = trim(p_evidence_sources),
      unknowns = trim(p_unknowns),
      stop_conditions = trim(p_stop_conditions),
      no_allow_always_ack = coalesce(p_no_allow_always_ack, false),
      status = 'awaiting_president',
      proposal_version = proposal_version + 1,
      content_hash = v_validation->>'content_hash',
      duplicate_fingerprint = v_validation->>'duplicate_fingerprint',
      automated_checks = v_validation->'automated_checks',
      gate_reviewer_seat_id = v_validation->>'gate_reviewer_seat_id',
      president_decision = '', president_checklist = '[]'::jsonb,
      president_note = '', president_reviewed_version = null,
      president_reviewed_hash = '', president_reviewed_at = null,
      ali_decision = '', ali_note = '', ali_reviewed_version = null,
      ali_reviewed_hash = '', ali_decided_at = null,
      converted_task_id = null, converted_at = null
    where id = v_proposal.id
    returning * into v_proposal;
  exception when unique_violation then
    raise exception 'proposal_duplicate_existing';
  end;

  perform public.hq_log_task_proposal_evidence(
    v_proposal.id, v_proposal.id::text, v_proposal.project_id,
    p_proposer_seat_id, '', 'automated_validation', 'success', '', '',
    v_proposal.proposal_version, v_proposal.content_hash, null,
    'التحقق الآلي للنسخة المعدلة نجح صيغيًا؛ الحكم المعنوي للرئيس.');
  perform public.hq_log_task_proposal_evidence(
    v_proposal.id, v_proposal.id::text, v_proposal.project_id,
    p_proposer_seat_id, '', 'edit', 'success', '', '',
    v_proposal.proposal_version, v_proposal.content_hash, null,
    'عُدل الاقتراح إلى نسخة وبصمة جديدتين؛ تمرير الرئيس وقرار Ali السابقان باطلان وعاد لمراجعة الرئيس.');
  return v_proposal;
end;
$$;

-- ---------- مراجعة الرئيس/النائب: قائمة كاملة ونسخة وبصمة دقيقتان ----------
create or replace function public.review_hq_task_proposal(
  p_gate_reviewer_seat_id text,
  p_proposal_id uuid,
  p_decision text,
  p_expected_version int,
  p_expected_hash text,
  p_checklist jsonb,
  p_note text default ''
)
returns public.task_proposals
language plpgsql
security definer
set search_path = public
as $$
declare
  v_proposal public.task_proposals;
  v_keys text[] := array[
    'goal_why_now','room_fit','scope_exact','workspace_access_files',
    'external_action_explicit','artifact_verifiable','acceptance_measurable',
    'executor_reviewer_independent','risks_permissions',
    'cost_time_dependencies','duplicate_checked','evidence_sources',
    'no_secrets','stop_conditions','no_allow_always'];
  v_distinct_keys int;
  v_all_valid boolean;
  v_any_fail boolean;
begin
  if p_decision not in ('pass','changes','reject') then
    raise exception 'proposal_president_decision_invalid';
  end if;
  select * into v_proposal from public.task_proposals
  where id = p_proposal_id for update;
  if not found then raise exception 'proposal_not_found'; end if;
  if p_gate_reviewer_seat_id = v_proposal.proposer_seat_id then
    raise exception 'proposal_self_review_forbidden';
  end if;
  if p_gate_reviewer_seat_id in (
       v_proposal.executor_seat_id, v_proposal.reviewer_seat_id) then
    raise exception 'proposal_gate_reviewer_conflict';
  end if;
  if p_gate_reviewer_seat_id <> v_proposal.gate_reviewer_seat_id then
    raise exception 'proposal_gate_reviewer_mismatch';
  end if;
  if v_proposal.status <> 'awaiting_president' then
    raise exception 'proposal_not_awaiting_president';
  end if;
  if p_expected_version is distinct from v_proposal.proposal_version
     or coalesce(p_expected_hash, '') <> v_proposal.content_hash then
    raise exception 'proposal_version_mismatch';
  end if;
  if jsonb_typeof(coalesce(p_checklist, 'null'::jsonb)) <> 'array'
     or jsonb_array_length(p_checklist) <> 15 then
    raise exception 'proposal_president_checklist_incomplete';
  end if;
  select
    count(distinct item->>'key') filter (where item->>'key' = any(v_keys)),
    bool_and(
      item->>'key' = any(v_keys)
      and item->>'verdict' in ('pass','fail','na')
      and char_length(trim(coalesce(item->>'note', ''))) between 3 and 2000),
    bool_or(item->>'verdict' = 'fail')
  into v_distinct_keys, v_all_valid, v_any_fail
  from jsonb_array_elements(p_checklist) item;
  if v_distinct_keys <> 15 or coalesce(v_all_valid, false) <> true then
    raise exception 'proposal_president_checklist_incomplete';
  end if;
  if p_decision = 'pass' and coalesce(v_any_fail, false) then
    raise exception 'proposal_president_cannot_pass_failed_criterion';
  end if;
  if p_decision in ('changes','reject')
     and (coalesce(v_any_fail, false) <> true
          or char_length(trim(coalesce(p_note, ''))) < 10) then
    raise exception 'proposal_president_reason_required';
  end if;
  if p_decision = 'pass'
     and char_length(trim(coalesce(p_note, ''))) < 3 then
    raise exception 'proposal_president_reason_required';
  end if;
  if public.hq_proposal_secret_like(
       coalesce(p_note, '') || ' ' || p_checklist::text) then
    raise exception 'proposal_secret_detected';
  end if;

  update public.task_proposals set
    status = case p_decision
      when 'pass' then 'awaiting_ali'
      when 'changes' then 'president_changes_requested'
      else 'president_rejected' end,
    president_decision = p_decision,
    president_checklist = p_checklist,
    president_note = left(trim(coalesce(p_note, '')), 4000),
    president_reviewed_version = proposal_version,
    president_reviewed_hash = content_hash,
    president_reviewed_at = now(),
    ali_decision = '', ali_note = '', ali_reviewed_version = null,
    ali_reviewed_hash = '', ali_decided_at = null
  where id = v_proposal.id
  returning * into v_proposal;

  perform public.hq_log_task_proposal_evidence(
    v_proposal.id, v_proposal.id::text, v_proposal.project_id,
    p_gate_reviewer_seat_id, '', 'president_review', 'success', '',
    p_decision, v_proposal.proposal_version, v_proposal.content_hash, null,
    case p_decision
      when 'pass' then 'مراجع البوابة مرر النسخة والبصمة الدقيقتين إلى Ali بقائمة معايير كاملة؛ التمرير ليس اعتماد تنفيذ.'
      when 'changes' then 'مراجع البوابة طلب تعديلًا بأسباب مسجلة؛ الاقتراح لم يصل إلى Ali.'
      else 'مراجع البوابة رفض الاقتراح بأسباب مسجلة؛ الاقتراح لم يصل إلى Ali.'
    end);
  return v_proposal;
end;
$$;

-- ---------- قرار Ali: اعتماد واحد يحوّل ذريًا إلى مهمة واحدة ----------
create or replace function public.decide_hq_task_proposal(
  p_proposal_id uuid,
  p_decision text,
  p_expected_version int,
  p_expected_hash text,
  p_note text default ''
)
returns public.task_proposals
language plpgsql
security definer
set search_path = public
as $$
declare
  v_proposal public.task_proposals;
  v_task public.tasks;
  v_task_id uuid;
begin
  if auth.uid() is null then
    raise exception 'proposal_ali_authentication_required';
  end if;
  if p_decision not in ('approve','changes','reject') then
    raise exception 'proposal_ali_decision_invalid';
  end if;
  select * into v_proposal from public.task_proposals
  where id = p_proposal_id for update;
  if not found then raise exception 'proposal_not_found'; end if;

  -- ضغطة اعتماد مكررة على نفس النسخة والبصمة ترجع نفس المهمة.
  if v_proposal.status = 'approved_task_created'
     and p_decision = 'approve'
     and p_expected_version = v_proposal.proposal_version
     and coalesce(p_expected_hash, '') = v_proposal.content_hash
     and v_proposal.converted_task_id is not null then
    perform public.hq_log_task_proposal_evidence(
      v_proposal.id, v_proposal.id::text, v_proposal.project_id,
      '', 'Ali', 'ali_decision', 'success', '', 'approve',
      v_proposal.proposal_version, v_proposal.content_hash,
      v_proposal.converted_task_id,
      'إعادة اعتماد Ali على نفس النسخة والبصمة؛ أُعيدت المهمة الموجودة ولم تُنشأ نسخة ثانية.');
    perform public.hq_log_task_proposal_evidence(
      v_proposal.id, v_proposal.id::text, v_proposal.project_id,
      '', 'Ali', 'convert', 'success', '', 'approve',
      v_proposal.proposal_version, v_proposal.content_hash,
      v_proposal.converted_task_id,
      'تحويل idempotent: نفس بطاقة المهمة السابقة، بلا بطاقة جديدة.');
    return v_proposal;
  end if;

  if v_proposal.status <> 'awaiting_ali' then
    raise exception 'proposal_not_awaiting_ali';
  end if;
  if v_proposal.president_decision <> 'pass'
     or v_proposal.president_reviewed_version <> v_proposal.proposal_version
     or v_proposal.president_reviewed_hash <> v_proposal.content_hash then
    raise exception 'proposal_president_pass_mismatch';
  end if;
  if p_expected_version is distinct from v_proposal.proposal_version
     or coalesce(p_expected_hash, '') <> v_proposal.content_hash then
    raise exception 'proposal_version_mismatch';
  end if;
  if p_decision in ('changes','reject')
     and char_length(trim(coalesce(p_note, ''))) < 10 then
    raise exception 'proposal_decision_note_required';
  end if;
  if public.hq_proposal_secret_like(coalesce(p_note, '')) then
    raise exception 'proposal_secret_detected';
  end if;

  if p_decision in ('changes','reject') then
    update public.task_proposals set
      status = case p_decision
        when 'changes' then 'ali_changes_requested'
        else 'ali_rejected' end,
      ali_decision = p_decision,
      ali_note = left(trim(p_note), 4000),
      ali_reviewed_version = proposal_version,
      ali_reviewed_hash = content_hash,
      ali_decided_at = now()
    where id = v_proposal.id
    returning * into v_proposal;
    perform public.hq_log_task_proposal_evidence(
      v_proposal.id, v_proposal.id::text, v_proposal.project_id,
      '', 'Ali', 'ali_decision', 'success', '', p_decision,
      v_proposal.proposal_version, v_proposal.content_hash, null,
      case p_decision
        when 'changes' then 'Ali طلب تعديل الاقتراح بأسباب مسجلة؛ لم تُنشأ مهمة، وأي تعديل يعيد مراجعة الرئيس.'
        else 'Ali رفض الاقتراح بأسباب مسجلة؛ لم تُنشأ مهمة.'
      end);
    return v_proposal;
  end if;

  select * into v_task from public.tasks
  where source_proposal_id = v_proposal.id;
  if found then
    v_task_id := v_task.id;
  else
    insert into public.tasks(
      project_id, title, description, status, assignee_seat_id,
      acceptance_criteria, scope_kind, workspace_path, workspace_access,
      scope_files, external_actions, expected_result, reviewer_seat_id,
      scope_version, approval_status, approved_scope_version,
      approval_note, approval_decided_at, source_proposal_id)
    values (
      v_proposal.project_id, v_proposal.title,
      concat_ws(E'\n\n',
        'الهدف: ' || v_proposal.goal,
        'لماذا الآن: ' || v_proposal.why_now,
        v_proposal.description,
        'خطة artifact: ' || v_proposal.artifact_plan,
        'المخاطر: ' || v_proposal.risks,
        'الصلاحيات المطلوبة: ' || v_proposal.permissions_needed,
        'التكلفة: ' || v_proposal.cost_estimate ||
          ' — الوقت: ' || v_proposal.time_estimate,
        'الاعتماديات: ' || v_proposal.dependencies,
        'الأدلة/المصادر: ' || v_proposal.evidence_sources,
        'ما لم يُثبت بعد: ' || v_proposal.unknowns,
        'شروط الإيقاف: ' || v_proposal.stop_conditions),
      'مسندة', v_proposal.executor_seat_id,
      v_proposal.acceptance_criteria, v_proposal.scope_kind,
      v_proposal.workspace_path, v_proposal.workspace_access,
      v_proposal.scope_files, v_proposal.external_actions,
      v_proposal.expected_result, v_proposal.reviewer_seat_id,
      1,
      case when v_proposal.scope_kind = 'execution'
        then 'approved' else 'not_required' end,
      case when v_proposal.scope_kind = 'execution' then 1 else null end,
      'اعتماد Ali لاقتراح ' || v_proposal.id::text ||
        ' نسخة ' || v_proposal.proposal_version::text ||
        ' بصمة ' || v_proposal.content_hash ||
        ' بعد تمرير مراجع البوابة ' || v_proposal.gate_reviewer_seat_id ||
        '. اعتماد هذه المهمة ونطاقها ونسختها فقط؛ لا allow-always.',
      now(), v_proposal.id)
    returning * into v_task;
    v_task_id := v_task.id;
    insert into public.activity_log(project_id, actor, action, details)
    values (
      v_proposal.project_id, 'Ali', 'قرار اعتماد اقتراح',
      'اعتمد Ali اقتراح «' || v_proposal.title || '» نسخة ' ||
      v_proposal.proposal_version::text ||
      ' وحُوّل إلى بطاقة مهمة واحدة بنفس النطاق.');
  end if;

  update public.task_proposals set
    status = 'approved_task_created',
    ali_decision = 'approve',
    ali_note = left(trim(coalesce(p_note, '')), 4000),
    ali_reviewed_version = proposal_version,
    ali_reviewed_hash = content_hash,
    ali_decided_at = now(),
    converted_task_id = v_task_id,
    converted_at = coalesce(converted_at, now())
  where id = v_proposal.id
  returning * into v_proposal;

  perform public.hq_log_task_proposal_evidence(
    v_proposal.id, v_proposal.id::text, v_proposal.project_id,
    '', 'Ali', 'ali_decision', 'success', '', 'approve',
    v_proposal.proposal_version, v_proposal.content_hash, v_task_id,
    'Ali اعتمد الاقتراح كتاسك؛ هذا هو اعتماد المهمة الواحدة نفسه للنطاق والنسخة، بلا خطوة اعتماد مكررة.');
  perform public.hq_log_task_proposal_evidence(
    v_proposal.id, v_proposal.id::text, v_proposal.project_id,
    '', 'Ali', 'convert', 'success', '', 'approve',
    v_proposal.proposal_version, v_proposal.content_hash, v_task_id,
    'حُوّل الاقتراح ذريًا إلى بطاقة مهمة واحدة بنفس النطاق؛ إعادة الاعتماد ترجع نفس البطاقة.');
  return v_proposal;
end;
$$;

-- ---------- صلاحيات تنفيذ الدوال: أقل ما يمكن ----------
revoke all on function public.hq_proposal_normalize_text(text)
  from public, anon, authenticated, service_role;
revoke all on function public.hq_proposal_fingerprint(text,text,text,text,text)
  from public, anon, authenticated, service_role;
revoke all on function public.hq_proposal_content_hash(
  text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,
  text,text,text,text,text,text,text,text,text,text,text,boolean)
  from public, anon, authenticated, service_role;
revoke all on function public.hq_choose_proposal_gate_reviewer(text,text,text)
  from public, anon, authenticated, service_role;
revoke all on function public.hq_proposal_secret_like(text)
  from public, anon, authenticated, service_role;
revoke all on function public.hq_proposal_placeholder_like(text)
  from public, anon, authenticated, service_role;
revoke all on function public.hq_validate_task_proposal(
  uuid,text,text,text,text,text,text,text,text,text,text,text,text,text,text,
  text,text,text,text,text,text,text,text,text,text,text,boolean)
  from public, anon, authenticated, service_role;
revoke all on function public.hq_log_task_proposal_evidence(
  uuid,text,text,text,text,text,text,text,text,int,text,uuid,text)
  from public, anon, authenticated, service_role;
revoke all on function public.hq_task_proposal_evidence_append_only()
  from public, anon, authenticated, service_role;

revoke all on function public.create_hq_task_proposal(
  text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,
  text,text,text,text,text,text,text,text,text,text,text,boolean)
  from public, anon, authenticated;
grant execute on function public.create_hq_task_proposal(
  text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,
  text,text,text,text,text,text,text,text,text,text,text,boolean)
  to service_role;

revoke all on function public.update_hq_task_proposal(
  text,uuid,int,text,text,text,text,text,text,text,text,text,text,text,text,
  text,text,text,text,text,text,text,text,text,text,text,text,text,boolean)
  from public, anon, authenticated;
grant execute on function public.update_hq_task_proposal(
  text,uuid,int,text,text,text,text,text,text,text,text,text,text,text,text,
  text,text,text,text,text,text,text,text,text,text,text,text,text,boolean)
  to service_role;

revoke all on function public.review_hq_task_proposal(
  text,uuid,text,int,text,jsonb,text)
  from public, anon, authenticated;
grant execute on function public.review_hq_task_proposal(
  text,uuid,text,int,text,jsonb,text)
  to service_role;

revoke all on function public.record_hq_task_proposal_evidence(
  text,text,text,text,text,text,int,text,text)
  from public, anon, authenticated;
grant execute on function public.record_hq_task_proposal_evidence(
  text,text,text,text,text,text,int,text,text)
  to service_role;

revoke all on function public.decide_hq_task_proposal(
  uuid,text,int,text,text)
  from public, anon, service_role;
grant execute on function public.decide_hq_task_proposal(
  uuid,text,int,text,text)
  to authenticated;

revoke all on function public.record_hq_task_proposal_ali_attempt(
  uuid,text,text,int,text)
  from public, anon, service_role;
grant execute on function public.record_hq_task_proposal_ali_attempt(
  uuid,text,text,int,text)
  to authenticated;

commit;

-- تحقق قراءة فقط بعد التطبيق (لا تشغّل الترحيل مرة ثانية لمجرد التحقق):
-- select proname, pg_get_function_identity_arguments(oid) as args
-- from pg_proc where pronamespace = 'public'::regnamespace
--   and proname like '%task_proposal%' order by proname;
-- select tablename, policyname, cmd, roles from pg_policies
-- where schemaname = 'public'
--   and tablename in ('task_proposals','task_proposal_evidence_events')
-- order by tablename;
-- select table_name, grantee, privilege_type
-- from information_schema.table_privileges
-- where table_schema = 'public'
--   and table_name in ('task_proposals','task_proposal_evidence_events')
-- order by table_name, grantee, privilege_type;
-- المتوقع: authenticated وservice_role لهما SELECT فقط على الجدولين،
-- وanon لا شيء؛ الكتابة عبر RPCs أعلاه فقط.
