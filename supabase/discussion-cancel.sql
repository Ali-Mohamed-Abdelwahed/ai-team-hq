-- مقر فريق AI — إلغاء جلسة نقاش من Ali مع حفظ الردود السابقة
-- يشغّله Ali مرة واحدة في مشروع ai-team-hq فقط بعد التحقق من المشروع
-- والبصمة وأول/آخر سطر. الملف idempotent: إعادة تشغيله لا تلغي جلسة
-- ولا تمسح ردًا، لكن لا حاجة لإعادته لمجرد التحقق.
-- النموذج الحالي قبل هذا الملف: status لا يقبل cancelled، ولا cancelled_at،
-- وauthenticated له CRUD مباشر على جدولي النقاش تحت RLS (نموذج مالك واحد
-- والتسجيل العام مغلق). هذا الملف يضيف الحالة والوقت وRPC إلغاء ذرية
-- وحراس قاعدة بيانات تمنع الرد أو التقدم بعد الإلغاء حتى لو جاء الطلب
-- من واجهة قديمة. لا deliveries مرتبطة بجلسات النقاش في النموذج الحالي:
-- الحزم يدوية والردود تُلصق في الخيط، فلا طابور تنبيه يُنشأ بسبب الجلسة.

begin;

alter table public.discussion_sessions
  add column if not exists cancelled_at timestamptz;

-- قيد الحالة الأصلي inline واسمه المتوقع discussion_sessions_status_check،
-- لكن لا نفترض الاسم: نحذف أي قيد CHECK قديم يعرّف حالات الجلسة، ثم
-- نضيف القيد المسمى بالحالات كلها ومعها cancelled. عند إعادة التشغيل
-- يحذف هذا القيد نفسه ويعيد إنشاءه بالقائمة نفسها.
do $$
declare
  c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.discussion_sessions'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%status%'
      and pg_get_constraintdef(oid) ilike '%awaiting_approval%'
  loop
    execute format(
      'alter table public.discussion_sessions drop constraint %I',
      c.conname
    );
  end loop;
end;
$$;

alter table public.discussion_sessions
  add constraint discussion_sessions_status_check
  check (status in (
    'active', 'synthesis', 'awaiting_approval', 'changes_requested',
    'approved', 'rejected', 'cancelled'
  ));

alter table public.discussion_sessions
  drop constraint if exists discussion_sessions_cancelled_at_check;
alter table public.discussion_sessions
  add constraint discussion_sessions_cancelled_at_check
  check (status <> 'cancelled' or cancelled_at is not null);

-- حارس انتقالات الجلسة: الإلغاء نهائي. بعد cancelled لا عودة لحالة
-- نشطة ولا فتح جولة ولا تعديل تركيب/تخطي/قرار، ووقت الإلغاء الأصلي
-- يبقى كما هو. الجلسة المعتمدة أو المرفوضة منتهية أصلًا فلا تُلغى.
create or replace function public.hq_guard_discussion_session_cancel()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.status = 'cancelled' then
    if new.status <> 'cancelled'
       or new.current_round <> old.current_round
       or new.skipped is distinct from old.skipped
       or new.synthesis is distinct from old.synthesis
       or new.decision is distinct from old.decision
       or new.decision_note is distinct from old.decision_note then
      raise exception 'discussion_cancelled' using errcode = 'P0001';
    end if;
    new.cancelled_at := old.cancelled_at;
  elsif new.status = 'cancelled' then
    if old.status in ('approved', 'rejected') then
      raise exception 'discussion_not_cancellable' using errcode = 'P0001';
    end if;
    new.cancelled_at := coalesce(new.cancelled_at, now());
  else
    new.cancelled_at := null;
  end if;
  return new;
end;
$$;

drop trigger if exists discussion_sessions_cancel_guard
  on public.discussion_sessions;
create trigger discussion_sessions_cancel_guard
  before update on public.discussion_sessions
  for each row execute function public.hq_guard_discussion_session_cancel();

-- حارس الردود: قفل صف الجلسة يرتب سباق «رد جديد» مع «إلغاء»؛ من
-- يصل أولًا يكمل، والثاني يرى الحالة النهائية. بعد الإلغاء لا إنشاء
-- رد ولا تحديث رد قديم، والردود الموجودة تبقى كما هي للقراءة.
create or replace function public.hq_guard_discussion_reply_cancel()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_status text;
begin
  select status into v_status
  from public.discussion_sessions
  where id = new.session_id
  for update;

  if not found then
    raise exception 'discussion_not_found' using errcode = 'P0001';
  end if;
  if v_status = 'cancelled' then
    raise exception 'discussion_cancelled' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists discussion_replies_cancel_guard
  on public.discussion_replies;
create trigger discussion_replies_cancel_guard
  before insert or update on public.discussion_replies
  for each row execute function public.hq_guard_discussion_reply_cancel();

-- RPC الإلغاء التي تستدعيها واجهة Ali المسجلة. القفل على صف الجلسة
-- يجعل الإلغاء المكرر آمنًا: الثاني يرجع الصف الملغي نفسه بوقته
-- الأصلي بلا تحديث جديد. security definer مع فحص auth.uid() صراحة،
-- والتنفيذ authenticated فقط؛ anon وservice_role لا تنفيذ لهما.
create or replace function public.cancel_hq_discussion_session(
  p_session_id uuid
)
returns public.discussion_sessions
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.discussion_sessions%rowtype;
begin
  if auth.uid() is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;

  select * into v_row
  from public.discussion_sessions
  where id = p_session_id
  for update;

  if not found then
    raise exception 'discussion_not_found' using errcode = 'P0001';
  end if;
  if v_row.status = 'cancelled' then
    return v_row;
  end if;
  if v_row.status in ('approved', 'rejected') then
    raise exception 'discussion_not_cancellable' using errcode = 'P0001';
  end if;

  update public.discussion_sessions
  set status = 'cancelled',
      cancelled_at = coalesce(cancelled_at, now())
  where id = p_session_id
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.hq_guard_discussion_session_cancel()
  from public, anon, authenticated, service_role;
revoke all on function public.hq_guard_discussion_reply_cancel()
  from public, anon, authenticated, service_role;
revoke all on function public.cancel_hq_discussion_session(uuid)
  from public, anon, service_role;
grant execute on function public.cancel_hq_discussion_session(uuid)
  to authenticated;

commit;

-- تحقق قراءة فقط بعد التطبيق (لا تشغّل الترحيل مرة ثانية لمجرد التحقق):
-- select column_name, data_type from information_schema.columns
-- where table_schema = 'public' and table_name = 'discussion_sessions'
--   and column_name = 'cancelled_at';
-- select conname, pg_get_constraintdef(oid) as definition
-- from pg_constraint
-- where conrelid = 'public.discussion_sessions'::regclass
--   and conname in ('discussion_sessions_status_check',
--                   'discussion_sessions_cancelled_at_check')
-- order by conname;
-- select proname, pg_get_function_identity_arguments(oid) as args
-- from pg_proc where pronamespace = 'public'::regnamespace
--   and proname in ('cancel_hq_discussion_session',
--                   'hq_guard_discussion_session_cancel',
--                   'hq_guard_discussion_reply_cancel')
-- order by proname;
-- select grantee, privilege_type, routine_name
-- from information_schema.routine_privileges
-- where specific_schema = 'public'
--   and routine_name = 'cancel_hq_discussion_session'
-- order by grantee, privilege_type;
-- select tgname, tgfoid::regproc as function_name
-- from pg_trigger
-- where tgrelid in ('public.discussion_sessions'::regclass,
--                   'public.discussion_replies'::regclass)
--   and not tgisinternal
-- order by tgname;
-- المتوقع: cancelled_at موجود، قيد الحالة يشمل cancelled، تنفيذ RPC
-- لـauthenticated فقط، وحارسا الجلسة والردود موجودان.
