-- مقر فريق AI — طلب اقتراح تعديل موجه يدويًا من Ali
-- مكان يدوي واضح فقط: Ali يطلب وقت ما يحب من عضو بعينه اقتراح
-- تعديل واحد. لا جدولة ولا تناوب ولا إيقاع ولا طلب يتبعت من نفسه؛
-- تكرار الطلب قرار Ali كل مرة. رد العضو يذهب أولًا إلى Muse
-- الرئيس للفحص وكتابة رأي صريح، واللي يعدي بس يطلع Ali في
-- «مستنية قرارك» باعتماد/طلب تعديل/رفض. اعتماد Ali لا ينفذ شيئًا
-- تلقائيًا: التحويل لمهمة داخلية، أو مهمة صياغة نطاق تنفيذ تمر
-- ببوابة اقتراحات المهام واعتماد النطاق القائمة، أو قرار ذاكرة
-- غرفة معتمد. اقتراح Muse نفسه لا يفحصه بنفسه ويصل Ali موسومًا
-- «من Muse — بلا فحص رئيس». ChatGPT/Claude يدوي فقط حتى يتصلا.
-- يُلصق مرة واحدة في SQL Editor داخل مشروع ai-team-hq وحده، بعد
-- task-proposals.sql وroom-memory-president-gate.sql. آمن لإعادة
-- التشغيل، ولا يمس مشروع رادار المنح ولا أي سر.

begin;

create table if not exists public.suggestion_requests (
  id uuid primary key default gen_random_uuid(),
  member_seat_id text not null references public.seats(id) on delete restrict,
  project_id text not null references public.projects(id) on delete restrict,
  topic text not null,
  reason text not null default '',
  constraints_text text not null default '',
  kind text not null default 'internal_task',
  due_at timestamptz,
  manual boolean not null default false,
  created_by text not null default 'ali',
  request_message_id uuid references public.messages(id) on delete set null,
  status text not null default 'awaiting_member',
  reply_problem text not null default '',
  reply_change text not null default '',
  reply_benefit text not null default '',
  reply_cost_risk text not null default '',
  reply_evidence text not null default '',
  reply_needs text not null default '',
  reply_version int not null default 0,
  reply_source_message_id uuid references public.messages(id) on delete set null,
  replied_at timestamptz,
  president_decision text not null default '',
  president_recommendation text not null default '',
  president_note text not null default '',
  president_improved_text text not null default '',
  president_checks jsonb not null default '{}'::jsonb,
  president_reviewed_at timestamptz,
  ali_decision text not null default '',
  ali_note text not null default '',
  ali_decided_at timestamptz,
  converted_task_id uuid references public.tasks(id) on delete restrict,
  converted_memory_id uuid references public.room_memory(id) on delete restrict,
  converted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.suggestion_requests
  drop constraint if exists suggestion_requests_state_check;
alter table public.suggestion_requests
  add constraint suggestion_requests_state_check check (
    status in (
      'awaiting_member', 'awaiting_president',
      'president_changes_requested', 'president_rejected',
      'awaiting_ali', 'ali_changes_requested', 'ali_rejected',
      'approved')
    and kind in ('internal_task', 'execution_task', 'room_memory', 'process_ui')
    and created_by in ('ali', 'muse')
    and char_length(trim(topic)) between 8 and 300
    and char_length(reason) <= 1000
    and char_length(constraints_text) <= 1000
    and reply_version >= 0
    and char_length(reply_problem) <= 2000
    and char_length(reply_change) <= 3000
    and char_length(reply_benefit) <= 2000
    and char_length(reply_cost_risk) <= 2000
    and char_length(reply_evidence) <= 3000
    and char_length(reply_needs) <= 2000
    and president_decision in ('', 'pass', 'changes', 'reject')
    and president_recommendation in ('', 'approve', 'changes', 'reject')
    and char_length(president_note) <= 3000
    and char_length(president_improved_text) <= 3000
    and jsonb_typeof(president_checks) = 'object'
    and ali_decision in ('', 'approve', 'changes', 'reject')
    and char_length(ali_note) <= 2000
    and (
      status <> 'awaiting_president'
      or (reply_version >= 1 and member_seat_id <> 'muse')
    )
    and (
      status <> 'awaiting_ali'
      or (
        reply_version >= 1
        and (
          member_seat_id = 'muse'
          or (
            president_decision = 'pass'
            and president_recommendation in ('approve', 'changes')
            and char_length(trim(president_note)) >= 15
            and president_reviewed_at is not null
          )
        )
      )
    )
    and (
      status <> 'president_rejected'
      or (
        president_decision = 'reject'
        and president_recommendation = 'reject'
        and char_length(trim(president_note)) >= 15
        and president_reviewed_at is not null
      )
    )
    and (
      status <> 'approved'
      or (ali_decision = 'approve' and ali_decided_at is not null)
    )
    and (
      converted_at is null
      or (
        status = 'approved'
        and (
          (kind = 'room_memory'
            and converted_memory_id is not null
            and converted_task_id is null)
          or (kind <> 'room_memory'
            and converted_task_id is not null
            and converted_memory_id is null)
        )
      )
    )
  );

create index if not exists suggestion_requests_status_idx
  on public.suggestion_requests (status, created_at desc);
create index if not exists suggestion_requests_member_idx
  on public.suggestion_requests (member_seat_id, status, created_at desc);
create index if not exists suggestion_requests_project_idx
  on public.suggestion_requests (project_id, created_at desc);

drop trigger if exists suggestion_requests_set_updated_at
  on public.suggestion_requests;
create trigger suggestion_requests_set_updated_at
  before update on public.suggestion_requests
  for each row execute function public.set_updated_at();

alter table public.suggestion_requests enable row level security;
drop policy if exists suggestion_requests_authenticated_select
  on public.suggestion_requests;
create policy suggestion_requests_authenticated_select
  on public.suggestion_requests for select to authenticated using (true);
revoke all on public.suggestion_requests
  from public, anon, authenticated, service_role;
grant select on public.suggestion_requests to authenticated, service_role;

create or replace function public.hq_suggestion_secret_like(p_text text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(p_text, '') ~*
    '(-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----|AIza[0-9A-Za-z_-]{20,}|sb_(secret|publishable)_[0-9A-Za-z_-]{12,}|sk-(proj-)?[0-9A-Za-z_-]{20,}|eyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}|Bearer[[:space:]]+[0-9A-Za-z._~+/-]{16,}|(password|passwd|api[_ -]?key|access[_ -]?token|secret)[[:space:]]*[:=][[:space:]]*\S{6,}|(كلمة[[:space:]]*السر|كلمة[[:space:]]*المرور|مفتاح[[:space:]]*API|توكن)[[:space:]]*[:=][[:space:]]*\S{6,})';
$$;

-- إنشاء يدوي فقط: Ali من جلسته، أو Muse من الجسر بطلب Ali في
-- الشات الرئيسي. لا مصدر دوري في هذا التصميم أصلًا.
create or replace function public.create_hq_suggestion_request(
  p_member_seat_id text,
  p_project_id text,
  p_topic text,
  p_reason text default '',
  p_constraints text default '',
  p_kind text default 'internal_task',
  p_due_at timestamptz default null,
  p_created_by text default 'ali'
)
returns public.suggestion_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v_seat public.seats;
  v_request public.suggestion_requests;
  v_role text := coalesce(auth.role(), '');
begin
  if v_role = 'authenticated' and p_created_by <> 'ali' then
    raise exception 'suggestion_created_by_mismatch';
  end if;
  if v_role = 'service_role' and p_created_by <> 'muse' then
    raise exception 'suggestion_created_by_mismatch';
  end if;
  if v_role not in ('authenticated', 'service_role') then
    raise exception 'suggestion_authentication_required';
  end if;
  select * into v_seat from public.seats where id = p_member_seat_id;
  if not found or v_seat.enabled <> true then
    raise exception 'suggestion_member_invalid';
  end if;
  if v_seat.connection_status <> 'connected'
     and p_member_seat_id not in ('chatgpt', 'claude') then
    raise exception 'suggestion_member_not_connected';
  end if;
  if not exists (select 1 from public.projects where id = p_project_id) then
    raise exception 'suggestion_room_invalid';
  end if;
  if p_kind not in ('internal_task', 'execution_task', 'room_memory', 'process_ui')
     or char_length(trim(coalesce(p_topic, ''))) not between 8 and 300
     or char_length(coalesce(p_reason, '')) > 1000
     or char_length(coalesce(p_constraints, '')) > 1000 then
    raise exception 'suggestion_request_invalid';
  end if;
  if public.hq_suggestion_secret_like(
       concat_ws(E'\n', p_topic, p_reason, p_constraints)) then
    raise exception 'suggestion_secret_detected';
  end if;
  insert into public.suggestion_requests (
    member_seat_id, project_id, topic, reason, constraints_text,
    kind, due_at, manual, created_by)
  values (
    p_member_seat_id, p_project_id, trim(p_topic),
    trim(coalesce(p_reason, '')), trim(coalesce(p_constraints, '')),
    p_kind, p_due_at,
    v_seat.connection_status <> 'connected',
    p_created_by)
  returning * into v_request;
  return v_request;
end;
$$;

create or replace function public.link_hq_suggestion_request_message(
  p_request_id uuid,
  p_message_id uuid
)
returns public.suggestion_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request public.suggestion_requests;
  v_message public.messages;
begin
  if coalesce(auth.role(), '') not in ('authenticated', 'service_role') then
    raise exception 'suggestion_authentication_required';
  end if;
  select * into v_request from public.suggestion_requests
  where id = p_request_id for update;
  if not found then raise exception 'suggestion_not_found'; end if;
  select * into v_message from public.messages where id = p_message_id;
  if not found
     or v_message.project_id <> v_request.project_id
     or not (
       v_message.sender_type = 'ali'
       or (v_message.sender_type = 'agent'
           and v_message.sender_seat_id = 'muse')
     )
     or position(v_request.id::text in v_message.body) = 0 then
    raise exception 'suggestion_request_message_invalid';
  end if;
  update public.suggestion_requests
  set request_message_id = p_message_id
  where id = p_request_id
  returning * into v_request;
  return v_request;
end;
$$;

-- رد العضو عبر الجسر فقط، وكرسي الرد لازم يكون العضو المطلوب
-- نفسه. إن قُدمت رسالة مصدر يتحقق الخادم أن مرسلها العضو وفي
-- نفس الغرفة وتحمل علامة الطلب؛ لا رد على طلب عضو آخر.
create or replace function public.submit_hq_suggestion_reply(
  p_request_id uuid,
  p_member_seat_id text,
  p_problem text,
  p_change text,
  p_benefit text,
  p_cost_risk text,
  p_evidence text,
  p_needs text,
  p_source_message_id uuid default null
)
returns public.suggestion_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request public.suggestion_requests;
  v_message public.messages;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'suggestion_reply_bridge_only';
  end if;
  select * into v_request from public.suggestion_requests
  where id = p_request_id for update;
  if not found then raise exception 'suggestion_not_found'; end if;
  if v_request.member_seat_id <> p_member_seat_id then
    raise exception 'suggestion_reply_wrong_member';
  end if;
  if v_request.status not in (
       'awaiting_member', 'president_changes_requested',
       'ali_changes_requested') then
    raise exception 'suggestion_not_awaiting_member';
  end if;
  if char_length(trim(coalesce(p_problem, ''))) not between 15 and 2000
     or char_length(trim(coalesce(p_change, ''))) not between 15 and 3000
     or char_length(trim(coalesce(p_benefit, ''))) not between 10 and 2000
     or char_length(trim(coalesce(p_cost_risk, ''))) not between 10 and 2000
     or char_length(trim(coalesce(p_evidence, ''))) not between 10 and 3000
     or char_length(trim(coalesce(p_needs, ''))) not between 5 and 2000 then
    raise exception 'suggestion_reply_invalid';
  end if;
  if public.hq_suggestion_secret_like(concat_ws(E'\n',
       p_problem, p_change, p_benefit, p_cost_risk, p_evidence, p_needs)) then
    raise exception 'suggestion_secret_detected';
  end if;
  if p_source_message_id is not null then
    select * into v_message from public.messages
    where id = p_source_message_id;
    if not found
       or v_message.sender_type <> 'agent'
       or v_message.sender_seat_id <> p_member_seat_id
       or v_message.project_id <> v_request.project_id
       or position(v_request.id::text in v_message.body) = 0 then
      raise exception 'suggestion_reply_source_invalid';
    end if;
  end if;
  update public.suggestion_requests set
    reply_problem = trim(p_problem),
    reply_change = trim(p_change),
    reply_benefit = trim(p_benefit),
    reply_cost_risk = trim(p_cost_risk),
    reply_evidence = trim(p_evidence),
    reply_needs = trim(p_needs),
    reply_version = reply_version + 1,
    reply_source_message_id = p_source_message_id,
    replied_at = now(),
    president_decision = '',
    president_recommendation = '',
    president_note = '',
    president_improved_text = '',
    president_checks = '{}'::jsonb,
    president_reviewed_at = null,
    ali_decision = '',
    ali_note = '',
    ali_decided_at = null,
    status = case when p_member_seat_id = 'muse'
      then 'awaiting_ali' else 'awaiting_president' end
  where id = p_request_id
  returning * into v_request;
  return v_request;
end;
$$;

-- فحص Muse الرئيس وحده عبر الجسر. لا فحص ذاتي لاقتراح Muse،
-- ولا تمرير لAli وفحص من الستة فاشل، ولا رأي بلا نص صريح.
create or replace function public.review_hq_suggestion_request(
  p_request_id uuid,
  p_decision text,
  p_recommendation text,
  p_note text,
  p_improved_text text default '',
  p_checks jsonb default '{}'::jsonb
)
returns public.suggestion_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request public.suggestion_requests;
  v_key text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'suggestion_review_bridge_only';
  end if;
  select * into v_request from public.suggestion_requests
  where id = p_request_id for update;
  if not found then raise exception 'suggestion_not_found'; end if;
  if v_request.member_seat_id = 'muse' then
    raise exception 'suggestion_self_review_forbidden';
  end if;
  if v_request.status <> 'awaiting_president' then
    raise exception 'suggestion_not_awaiting_president';
  end if;
  if p_decision not in ('pass', 'changes', 'reject')
     or char_length(trim(coalesce(p_note, ''))) not between 15 and 3000
     or char_length(coalesce(p_improved_text, '')) > 3000
     or jsonb_typeof(coalesce(p_checks, '{}'::jsonb)) <> 'object' then
    raise exception 'suggestion_review_invalid';
  end if;
  foreach v_key in array array[
    'clarity', 'feasibility', 'cost_risk',
    'duplicate_conflict', 'evidence', 'worth_ali_time']
  loop
    if coalesce(p_checks->>v_key, '') not in ('pass', 'fail') then
      raise exception 'suggestion_review_check_missing';
    end if;
    if p_decision = 'pass' and p_checks->>v_key = 'fail' then
      raise exception 'suggestion_cannot_pass_failed_check';
    end if;
  end loop;
  if p_decision = 'pass'
     and p_recommendation not in ('approve', 'changes') then
    raise exception 'suggestion_recommendation_invalid';
  end if;
  if p_decision = 'pass' and p_recommendation = 'changes'
     and char_length(trim(coalesce(p_improved_text, ''))) < 15 then
    raise exception 'suggestion_improved_text_required';
  end if;
  if public.hq_suggestion_secret_like(
       concat_ws(E'\n', p_note, p_improved_text)) then
    raise exception 'suggestion_secret_detected';
  end if;
  update public.suggestion_requests set
    president_decision = p_decision,
    president_recommendation = case
      when p_decision = 'pass' then p_recommendation
      when p_decision = 'reject' then 'reject'
      else 'changes' end,
    president_note = trim(p_note),
    president_improved_text = trim(coalesce(p_improved_text, '')),
    president_checks = p_checks,
    president_reviewed_at = now(),
    status = case p_decision
      when 'pass' then 'awaiting_ali'
      when 'changes' then 'president_changes_requested'
      else 'president_rejected' end
  where id = p_request_id
  returning * into v_request;
  return v_request;
end;
$$;

-- قرار Ali وحده من جلسته، وعلى نسخة الرد المعروضة عليه فقط.
create or replace function public.decide_hq_suggestion_request(
  p_request_id uuid,
  p_decision text,
  p_note text default '',
  p_expected_reply_version int default null
)
returns public.suggestion_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request public.suggestion_requests;
begin
  if coalesce(auth.role(), '') <> 'authenticated' or auth.uid() is null then
    raise exception 'suggestion_ali_authentication_required';
  end if;
  select * into v_request from public.suggestion_requests
  where id = p_request_id for update;
  if not found then raise exception 'suggestion_not_found'; end if;
  if v_request.status = 'approved' and p_decision = 'approve'
     and p_expected_reply_version = v_request.reply_version then
    return v_request;
  end if;
  if v_request.status <> 'awaiting_ali' then
    raise exception 'suggestion_not_awaiting_ali';
  end if;
  if p_expected_reply_version is distinct from v_request.reply_version then
    raise exception 'suggestion_reply_version_mismatch';
  end if;
  if p_decision not in ('approve', 'changes', 'reject')
     or char_length(coalesce(p_note, '')) > 2000
     or (p_decision = 'changes'
         and char_length(trim(coalesce(p_note, ''))) < 5) then
    raise exception 'suggestion_ali_decision_invalid';
  end if;
  if public.hq_suggestion_secret_like(coalesce(p_note, '')) then
    raise exception 'suggestion_secret_detected';
  end if;
  update public.suggestion_requests set
    ali_decision = p_decision,
    ali_note = trim(coalesce(p_note, '')),
    ali_decided_at = now(),
    status = case p_decision
      when 'approve' then 'approved'
      when 'changes' then 'ali_changes_requested'
      else 'ali_rejected' end
  where id = p_request_id
  returning * into v_request;
  return v_request;
end;
$$;

-- ربط التحويل بعد اعتماد Ali فقط. الاعتماد نفسه لا ينفذ؛ الواجهة
-- تنشئ مهمة داخلية/مهمة صياغة نطاق أو قرار ذاكرة ثم تربطه هنا.
create or replace function public.mark_hq_suggestion_converted(
  p_request_id uuid,
  p_converted_task_id uuid default null,
  p_converted_memory_id uuid default null
)
returns public.suggestion_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request public.suggestion_requests;
begin
  if coalesce(auth.role(), '') <> 'authenticated' or auth.uid() is null then
    raise exception 'suggestion_ali_authentication_required';
  end if;
  select * into v_request from public.suggestion_requests
  where id = p_request_id for update;
  if not found then raise exception 'suggestion_not_found'; end if;
  if v_request.converted_at is not null then
    if v_request.converted_task_id is not distinct from p_converted_task_id
       and v_request.converted_memory_id is not distinct from p_converted_memory_id then
      return v_request;
    end if;
    raise exception 'suggestion_already_converted';
  end if;
  if v_request.status <> 'approved' then
    raise exception 'suggestion_not_approved';
  end if;
  if (v_request.kind = 'room_memory'
        and (p_converted_memory_id is null or p_converted_task_id is not null))
     or (v_request.kind <> 'room_memory'
        and (p_converted_task_id is null or p_converted_memory_id is not null)) then
    raise exception 'suggestion_conversion_kind_mismatch';
  end if;
  update public.suggestion_requests set
    converted_task_id = p_converted_task_id,
    converted_memory_id = p_converted_memory_id,
    converted_at = now()
  where id = p_request_id
  returning * into v_request;
  return v_request;
end;
$$;

revoke execute on function public.create_hq_suggestion_request(
  text, text, text, text, text, text, timestamptz, text)
  from public, anon, authenticated, service_role;
revoke execute on function public.link_hq_suggestion_request_message(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke execute on function public.submit_hq_suggestion_reply(
  uuid, text, text, text, text, text, text, text, uuid)
  from public, anon, authenticated, service_role;
revoke execute on function public.review_hq_suggestion_request(
  uuid, text, text, text, text, jsonb)
  from public, anon, authenticated, service_role;
revoke execute on function public.decide_hq_suggestion_request(
  uuid, text, text, int)
  from public, anon, authenticated, service_role;
revoke execute on function public.mark_hq_suggestion_converted(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

grant execute on function public.create_hq_suggestion_request(
  text, text, text, text, text, text, timestamptz, text)
  to authenticated, service_role;
grant execute on function public.link_hq_suggestion_request_message(uuid, uuid)
  to authenticated, service_role;
grant execute on function public.submit_hq_suggestion_reply(
  uuid, text, text, text, text, text, text, text, uuid)
  to service_role;
grant execute on function public.review_hq_suggestion_request(
  uuid, text, text, text, text, jsonb)
  to service_role;
grant execute on function public.decide_hq_suggestion_request(
  uuid, text, text, int)
  to authenticated;
grant execute on function public.mark_hq_suggestion_converted(uuid, uuid, uuid)
  to authenticated;

commit;

-- تحقق قراءة فقط بعد التطبيق (لا تشغّل الترحيل مرة ثانية):
-- select status, count(*) from public.suggestion_requests
-- group by status order by status;
-- select column_name, data_type from information_schema.columns
-- where table_schema = 'public' and table_name = 'suggestion_requests'
-- order by ordinal_position;
-- select proname from pg_proc
-- where pronamespace = 'public'::regnamespace
--   and proname like '%suggestion%'
-- order by proname;
-- المتوقع: جدول suggestion_requests وست دوال RPC، ولا جدول أو
-- إعداد دوري، ولا حالة awaiting_ali لغير Muse بلا فحص Muse.
--
-- تراجع يدوي عند الحاجة فقط (يفقد طلبات الاقتراح وسجل فحصها):
-- drop function if exists public.mark_hq_suggestion_converted(uuid, uuid, uuid);
-- drop function if exists public.decide_hq_suggestion_request(uuid, text, text, int);
-- drop function if exists public.review_hq_suggestion_request(uuid, text, text, text, text, jsonb);
-- drop function if exists public.submit_hq_suggestion_reply(uuid, text, text, text, text, text, text, text, uuid);
-- drop function if exists public.link_hq_suggestion_request_message(uuid, uuid);
-- drop function if exists public.create_hq_suggestion_request(text, text, text, text, text, text, timestamptz, text);
-- drop table if exists public.suggestion_requests;
-- drop function if exists public.hq_suggestion_secret_like(text);
-- طلب الاقتراح يدوي من Ali فقط، وفحص Muse قبل قرار Ali، ولا تنفيذ تلقائي من الاعتماد.
