-- ربط العضو بالعضو (2026-12-24): منشن عضو لعضو موصول يخلق تسليمًا
-- حقيقيًا يصحّيه، بحد 12 ردًا للجلسة، وملخص واحد عند الانتهاء،
-- وإيقاف بيد Ali. آمن لإعادة التشغيل على مشروع ai-team-hq فقط.

create table if not exists public.agent_sessions (
  id uuid primary key default gen_random_uuid(),
  project_id text not null references public.projects(id) on delete cascade,
  status text not null default 'active'
    check (status in ('active','ended','stopped')),
  exchange_count int not null default 0 check (exchange_count >= 0),
  created_at timestamptz not null default now(),
  ended_at timestamptz
);
create index if not exists agent_sessions_room_status_idx
  on public.agent_sessions(project_id, status, created_at desc);

alter table public.messages
  add column if not exists agent_session_id uuid references public.agent_sessions(id) on delete set null,
  add column if not exists agent_exchange int not null default 0;
alter table public.message_deliveries
  add column if not exists agent_session_id uuid references public.agent_sessions(id) on delete set null,
  add column if not exists exchange_no int not null default 0;

alter table public.agent_sessions enable row level security;
drop policy if exists agent_sessions_authenticated_select on public.agent_sessions;
create policy agent_sessions_authenticated_select
  on public.agent_sessions for select to authenticated using (true);
drop policy if exists agent_sessions_authenticated_update on public.agent_sessions;
create policy agent_sessions_authenticated_update
  on public.agent_sessions for update to authenticated
  using (true) with check (status in ('active','ended','stopped'));
revoke all on public.agent_sessions from anon;
grant select, update on public.agent_sessions to authenticated;
grant select, insert, update, delete on public.agent_sessions to service_role;

create or replace function public.create_message_deliveries()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session uuid;
  v_status text;
  v_recipients text[];
  v_summary_id uuid;
begin
  -- رسالة Ali: تسليم لكل مستلم كما كان، بلا جلسة أعضاء.
  if new.sender_type = 'ali' then
    insert into public.message_deliveries (message_id, seat_id, status, adapter, exchange_no)
    select new.id, s.id,
      case when s.connection_status = 'connected' then 'pending' else 'unconnected' end,
      case
        when s.connection_status <> 'connected' then 'none'
        when s.id = 'muse' then 'muse-bridge'
        when s.id = 'gemini' then 'gemini-api'
        when s.method = 'chat' then 'muse-bridge'
        when s.method = 'api' then 'api'
        when s.method = 'email' then 'email'
        when s.method = 'files' then 'file-bridge'
        else 'browser-relay'
      end, 0
    from (select distinct unnest(new.recipients) as recipient_id) r
    join public.seats s on s.id = r.recipient_id
    on conflict (message_id, seat_id) do nothing;
    return new;
  end if;

  if new.sender_type <> 'agent' then
    return new;
  end if;
  -- رد الملخص نفسه لا يفتح جلسة ولا يولّد تسليمات.
  if new.body like 'ملخص المحادثة:%' then
    return new;
  end if;

  select coalesce(array_agg(distinct r), '{}') into v_recipients
  from unnest(new.recipients) as r
  where r is distinct from new.sender_seat_id;

  v_session := new.agent_session_id;
  if v_session is null and coalesce(array_length(v_recipients, 1), 0) > 0 then
    select id into v_session from public.agent_sessions
    where project_id = new.project_id and status = 'active'
    order by created_at desc limit 1;
    if v_session is null then
      insert into public.agent_sessions (project_id, exchange_count)
      values (new.project_id, new.agent_exchange)
      returning id into v_session;
    end if;
  end if;
  if v_session is null then
    return new;
  end if;

  select status into v_status from public.agent_sessions where id = v_session;
  update public.agent_sessions
  set exchange_count = greatest(exchange_count, new.agent_exchange)
  where id = v_session;

  -- انتهاء الجلسة: بلغت 12 ردًا، أو رد بلا منشن بعد تبادلين على
  -- الأقل، أو أوقفها Ali. عندها ملخص واحد يطلبه النظام من Muse،
  -- ولا تسليمات أعضاء بعدها.
  if v_status = 'stopped'
     or new.agent_exchange >= 12
     or (coalesce(array_length(v_recipients, 1), 0) = 0 and new.agent_exchange >= 2) then
    update public.agent_sessions
    set status = 'ended', ended_at = now()
    where id = v_session and status in ('active','stopped');
    if found then
      insert into public.messages
        (project_id, sender_type, sender_name, body, recipients, mentions,
         routing_status, agent_session_id, agent_exchange)
      values
        (new.project_id, 'system', 'النظام',
         '[طلب ملخص جلسة أعضاء] خلصت محادثة الأعضاء في الغرفة دي بعد '
           || new.agent_exchange || ' رد. اكتب ملخصًا واحدًا قصيرًا يبدأ بـ«ملخص المحادثة:» فيه اتكلموا في إيه وطلعوا بإيه، من غير ما تمنشن أي عضو.',
         array['muse'], array['Muse'], 'طلب ملخص جلسة', v_session, new.agent_exchange)
      returning id into v_summary_id;
      insert into public.message_deliveries
        (message_id, seat_id, status, adapter, agent_session_id, exchange_no)
      values (v_summary_id, 'muse', 'pending', 'muse-bridge', v_session, new.agent_exchange)
      on conflict (message_id, seat_id) do nothing;
    end if;
    return new;
  end if;

  if v_status <> 'active' then
    return new;
  end if;

  insert into public.message_deliveries
    (message_id, seat_id, status, adapter, agent_session_id, exchange_no)
  select new.id, s.id,
    case when s.connection_status = 'connected' then 'pending' else 'unconnected' end,
    case
      when s.connection_status <> 'connected' then 'none'
      when s.id = 'muse' then 'muse-bridge'
      when s.id = 'gemini' then 'gemini-api'
      when s.method = 'chat' then 'muse-bridge'
      when s.method = 'api' then 'api'
      when s.method = 'email' then 'email'
      when s.method = 'files' then 'file-bridge'
      else 'browser-relay'
    end, v_session, new.agent_exchange
  from unnest(v_recipients) as r(recipient_id)
  join public.seats s on s.id = r.recipient_id
  on conflict (message_id, seat_id) do nothing;
  return new;
end;
$$;
revoke execute on function public.create_message_deliveries() from public, anon, authenticated;

drop trigger if exists messages_create_deliveries on public.messages;
create trigger messages_create_deliveries
  after insert on public.messages
  for each row
  when (new.sender_type in ('ali','agent'))
  execute function public.create_message_deliveries();
