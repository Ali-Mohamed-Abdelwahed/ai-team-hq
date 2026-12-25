-- مقر فريق AI — مخطط قاعدة البيانات (Supabase / PostgreSQL)
-- ==========================================================
-- مقر عام يجمع كل الـ AI لكل مشاريع Ali: شات جماعي هو القلب، والمشاريع
-- غرف/قنوات داخله (المجلس العام افتراضيًا، ورادار المنح غرفة واحدة).
-- يُشغَّل مرة واحدة في SQL Editor داخل مشروع Supabase جديد منفصل خاص
-- بالمقر وحده. غرفة «رادار المنح» هنا مجرد غرفة شات/مهام داخل المقر،
-- بلا أي ربط بقاعدة بيانات الرادار أو تعديل عليها. خطوات التنفيذ
-- بالترتيب في supabase/SETUP.md.
-- السكربت آمن لإعادة التشغيل: جداول if not exists، أعمدة ترقية
-- add column if not exists، وبذرة بلا تكرار.
--
-- الأمان:
-- - RLS مفعّل على كل الجداول، ولا سياسة تسمح لغير المسجلين (anon).
-- - السياسات الحالية: أي مستخدم مسجل (authenticated) يقرأ ويكتب.
--   لذلك يجب تعطيل التسجيل العام (Auth > Providers > Email >
--   إيقاف Sign-ups) وإنشاء مستخدم Ali وحده يدويًا.
-- - لقيد أقوى بإيميل Ali فقط، فعّل السطر المعلّق داخل كل سياسة
--   بعد وضع الإيميل الحقيقي، أو أعد إنشاء السياسات به.
-- - لا أسرار هنا: مفتاح Gemini وكلمات مرور البريد لا تدخل قاعدة
--   البيانات ولا الواجهة؛ مكانها أسرار Edge Function على الخادم.

create extension if not exists pgcrypto;

-- ---------- الكراسي / الأعضاء ----------
create table if not exists public.seats (
  id                text primary key,
  name              text not null,
  handle            text not null default '',
  role              text not null,
  department        text not null default '',
  connection_status text not null check (connection_status in ('connected','waiting','browser')),
  connection_label  text not null,
  method            text not null default 'browser'
                    check (method in ('chat','api','email','browser','files')),
  contact           text not null default '',
  color             text not null default '#6d5ba8',
  enabled           boolean not null default true,
  note              text not null default '',
  sort_order        int  not null default 0,
  created_at        timestamptz not null default now()
);
-- ترقية من نسخة الرادار الأولى إن وجدت
alter table public.seats add column if not exists handle     text not null default '';
alter table public.seats add column if not exists department text not null default '';
alter table public.seats add column if not exists method     text not null default 'browser';
alter table public.seats add column if not exists contact    text not null default '';
alter table public.seats add column if not exists color      text not null default '#6d5ba8';
alter table public.seats add column if not exists enabled    boolean not null default true;

-- ---------- الغرف / المشاريع ----------
create table if not exists public.projects (
  id          text primary key,
  name        text not null check (char_length(name) between 1 and 120),
  description text not null default '',
  goal        text not null default '',
  rules       text not null default '',
  status      text not null default 'نشط',
  sort_order  int  not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- ---------- رسائل الشات ----------
create table if not exists public.messages (
  id             uuid primary key default gen_random_uuid(),
  project_id     text not null references public.projects(id) on delete cascade,
  sender_type    text not null check (sender_type in ('ali','agent','system')),
  sender_seat_id text references public.seats(id) on delete set null,
  sender_name    text not null,
  body           text not null check (char_length(body) > 0),
  recipients     text[] not null default '{}',
  mentions       text[] not null default '{}',
  routing_status text not null default '',
  created_at     timestamptz not null default now()
);

-- ---------- المهام ----------
create table if not exists public.tasks (
  id                  uuid primary key default gen_random_uuid(),
  project_id          text references public.projects(id) on delete set null,
  title               text not null check (char_length(title) between 1 and 200),
  description         text not null default '',
  acceptance_criteria text not null default '',
  status              text not null default 'جديدة'
                      check (status in ('جديدة','مسندة','قيد التنفيذ','بانتظار الرد','بانتظار الاعتماد','منجزة')),
  assignee_seat_id    text references public.seats(id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
alter table public.tasks add column if not exists project_id text references public.projects(id) on delete set null;

-- ---------- الردود ----------
create table if not exists public.responses (
  id             uuid primary key default gen_random_uuid(),
  project_id     text references public.projects(id) on delete set null,
  task_id        uuid not null references public.tasks(id) on delete cascade,
  seat_id        text not null references public.seats(id) on delete restrict,
  body           text not null check (char_length(body) > 0),
  status         text not null default 'جديد'
                 check (status in ('جديد','قيد المراجعة','معتمد','مرفوض')),
  merged_to_chat boolean not null default false,
  created_at     timestamptz not null default now(),
  reviewed_at    timestamptz
);
alter table public.responses add column if not exists project_id     text references public.projects(id) on delete set null;
alter table public.responses add column if not exists merged_to_chat boolean not null default false;

-- ---------- القرارات ----------
create table if not exists public.decisions (
  id          uuid primary key default gen_random_uuid(),
  project_id  text references public.projects(id) on delete set null,
  response_id uuid references public.responses(id) on delete set null,
  task_id     uuid references public.tasks(id) on delete set null,
  decision    text not null check (decision in ('approved','rejected','note')),
  note        text not null default '',
  created_by  uuid default auth.uid(),
  created_at  timestamptz not null default now()
);
alter table public.decisions add column if not exists project_id text references public.projects(id) on delete set null;

-- ---------- سجل النشاط ----------
create table if not exists public.activity_log (
  id         bigint generated always as identity primary key,
  project_id text references public.projects(id) on delete set null,
  actor      text not null,
  action     text not null,
  details    text not null default '',
  created_at timestamptz not null default now()
);
alter table public.activity_log add column if not exists project_id text references public.projects(id) on delete set null;


-- ---------- جلسات النقاش والنقد المتبادل ----------
-- بروتوكول 4 جولات يديره Muse الرئيس: اقتراحات مستقلة، نقد متبادل،
-- رد وتعديل، ثم تركيب وقرار عند بوابة اعتماد Ali. الجلسة داخل غرفة،
-- وكل رد مرتبط بالجلسة والجولة والعضو حتى لا تختلط الهويات.
create table if not exists public.discussion_sessions (
  id                   uuid primary key default gen_random_uuid(),
  project_id           text not null references public.projects(id) on delete cascade,
  title                text not null check (char_length(title) between 1 and 200),
  question             text not null default '',
  goal                 text not null default '',
  constraints          text not null default '',
  acceptance_criteria  text not null default '',
  participant_seat_ids text[] not null default '{}',
  red_team_seat_id     text references public.seats(id) on delete set null,
  fact_checker_seat_id text references public.seats(id) on delete set null,
  rounds_total         int not null default 4 check (rounds_total = 4),
  current_round        int not null default 1 check (current_round between 1 and 4),
  status               text not null default 'active'
                       check (status in ('active','synthesis','awaiting_approval','approved','changes_requested','rejected','cancelled')),
  skipped              jsonb not null default '[]'::jsonb,
  synthesis            text not null default '',
  decision             text not null default ''
                       check (decision in ('','approved','changes','rejected')),
  decision_note        text not null default '',
  cancelled_at         timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

create table if not exists public.discussion_replies (
  id         uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.discussion_sessions(id) on delete cascade,
  project_id text not null references public.projects(id) on delete cascade,
  round      int not null check (round between 1 and 4),
  seat_id    text not null references public.seats(id) on delete restrict,
  body       text not null check (char_length(body) > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (session_id, round, seat_id)
);

create index if not exists messages_project_idx   on public.messages(project_id, created_at);
create index if not exists tasks_project_idx      on public.tasks(project_id);
create index if not exists tasks_status_idx       on public.tasks(status);
create index if not exists tasks_assignee_idx     on public.tasks(assignee_seat_id);
create index if not exists responses_task_idx     on public.responses(task_id);
create index if not exists responses_project_idx  on public.responses(project_id);
create index if not exists responses_status_idx   on public.responses(status);
create index if not exists activity_created_idx   on public.activity_log(created_at desc);
create index if not exists discussions_project_idx on public.discussion_sessions(project_id, created_at desc);
create index if not exists discussion_replies_session_idx on public.discussion_replies(session_id, round, created_at);

-- تحديث updated_at تلقائيًا
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists tasks_set_updated_at on public.tasks;
create trigger tasks_set_updated_at
  before update on public.tasks
  for each row execute function public.set_updated_at();

drop trigger if exists projects_set_updated_at on public.projects;
create trigger projects_set_updated_at
  before update on public.projects
  for each row execute function public.set_updated_at();

drop trigger if exists discussion_sessions_set_updated_at on public.discussion_sessions;
create trigger discussion_sessions_set_updated_at
  before update on public.discussion_sessions
  for each row execute function public.set_updated_at();

drop trigger if exists discussion_replies_set_updated_at on public.discussion_replies;
create trigger discussion_replies_set_updated_at
  before update on public.discussion_replies
  for each row execute function public.set_updated_at();

-- ---------- RLS ----------
alter table public.seats        enable row level security;
alter table public.projects     enable row level security;
alter table public.messages     enable row level security;
alter table public.tasks        enable row level security;
alter table public.responses    enable row level security;
alter table public.decisions    enable row level security;
alter table public.activity_log enable row level security;
alter table public.discussion_sessions enable row level security;
alter table public.discussion_replies  enable row level security;

-- سياسة واحدة لكل جدول: المسجلون فقط، قراءة وكتابة.
-- لقيد الإيميل الواحد استبدل شرط using/with check بـ:
--   (auth.jwt() ->> 'email') = 'ضع-إيميل-Ali-هنا'
do $$
declare
  t text;
begin
  foreach t in array array['seats','projects','messages','tasks','responses','decisions','activity_log','discussion_sessions','discussion_replies']
  loop
    execute format('drop policy if exists %I on public.%I', t || '_authenticated_all', t);
    execute format(
      'create policy %I on public.%I for all to authenticated using (true) with check (true)',
      t || '_authenticated_all', t
    );
  end loop;
end;
$$;

-- صلاحيات الجداول صراحة: anon (زائر غير مسجل) لا يملك شيئًا،
-- وauthenticated وحده يقرأ ويكتب، وفوق ذلك تحكمه سياسات RLS أعلاه.
revoke all on public.seats, public.projects, public.messages, public.tasks,
              public.responses, public.decisions, public.activity_log,
              public.discussion_sessions, public.discussion_replies
  from anon;
grant select, insert, update, delete
  on public.seats, public.projects, public.messages, public.tasks,
     public.responses, public.decisions, public.activity_log,
     public.discussion_sessions, public.discussion_replies
  to authenticated;
grant usage, select on sequence public.activity_log_id_seq to authenticated;

-- ---------- بذرة الأعضاء السبعة ----------
insert into public.seats
  (id, name, handle, role, department, connection_status, connection_label, method, color, enabled, note, sort_order) values
  ('muse', 'Muse', 'Muse',
   'الرئيس والمنسق: ينظّم الشغل، يوزّع المهام، ويطلع بالقرار النهائي لAli', 'الإدارة والتنسيق',
   'connected', 'متصل عبر المحادثة', 'chat', '#a855f7', true,
   'يدير المقر ويراجع مخرجات بقية الأعضاء قبل عرضها على Ali.', 1),
  ('gemini', 'Gemini', 'Gemini',
   'باحث ورأي ثانٍ: تحقق من المصادر وبدائل الحلول', 'البحث والشرح',
   'waiting', 'بانتظار مفتاح API مجاني', 'api', '#3b82f6', true,
   'التوصيل المباشر الحقيقي الأول المخطط له، عبر Edge Function على الخادم لا من الواجهة.', 2),
  ('chatgpt', 'ChatGPT', 'ChatGPT',
   'تصميم وتجربة استخدام ونصوص واجهة', 'التصميم',
   'browser', 'عبر المتصفح — بانتظار التفعيل', 'browser', '#14b8a6', true,
   'لا API مجانيًا للحساب المجاني؛ تُسلَّم الحزمة عبر المتصفح بواسطة Muse ويعود الرد إلى الشات.', 3),
  ('claude', 'Claude', 'Claude',
   'مراجعة كود ونقد الحلول', 'المراجعة والنقد',
   'browser', 'عبر المتصفح — بانتظار التفعيل', 'browser', '#f97316', true,
   'يراجع ما ينفذه غيره بعين ناقدة قبل اعتماد Ali.', 4),
  -- يبقى معرّف الحساب الأول القديم "instinct" كما هو حتى لا تنكسر
  -- روابط الرسائل والمهام والردود إن كانت البذرة السابقة زُرعت فعلًا.
  ('instinct', 'Instinct ١', 'instinct1',
   'مهام خارجية وبحث وتنفيذ عبر الإيميل', 'تنفيذ خارجي — حساب ١',
   'browser', 'بريد/متصفح — بانتظار التفعيل', 'email', '#ec4899', true,
   'حساب Instinct الأول، مستقل تمامًا عن الحساب الثاني. تنبيه صلاحيات: صلاحيات هذا الحساب واسعة على جهازه السحابي، فلا تُسلَّم له أسرار ولا صلاحيات واسعة، ومهامه محدودة النطاق ومراجعة، ويُفعَّل وحده بعد اختبار قبول خاص به.', 5),
  ('instinct-2', 'Instinct ٢', 'instinct2',
   'متابعة ومراجعة ومهام موازية', 'متابعة ومراجعة — حساب ٢',
   'browser', 'بريد/متصفح — بانتظار التفعيل', 'email', '#f472b6', true,
   'حساب Instinct الثاني، مستقل تمامًا عن الحساب الأول في البريد والردود والصلاحيات. تنبيه صلاحيات: صلاحيات هذا الحساب واسعة على جهازه السحابي، فلا تُسلَّم له أسرار ولا صلاحيات واسعة، ومهامه محدودة النطاق ومراجعة، ويُفعَّل وحده بعد اختبار قبول خاص به.', 6),
  ('antigravity', 'Antigravity', 'Antigravity',
   'ذراع تنفيذ الكود على كمبيوتر Ali', 'تنفيذ الكود',
   'waiting', 'بانتظار جسر ملفات Tailscale', 'files', '#22c55e', true,
   'يستلم حزمة المهمة ملفًا في فولدر مشترك وينفذ على كود المشروع ويرجع النتيجة.', 7)
on conflict (id) do nothing;

-- ترقية آمنة إن كانت البذرة القديمة بعضو Instinct واحد قد زُرعت فعلًا:
-- نحوّل الصف القديم نفسه إلى «Instinct ١» دون حذف أو تغيير معرّفه،
-- ونحافظ على بريد التواصل وحالة التفعيل وأي تخصيص عدّله Ali؛ لا تُحدَّث
-- إلا القيم الافتراضية القديمة أو الناقصة. أما «Instinct ٢» فيُضاف أعلاه
-- بـ on conflict do nothing، فلا تكرار ولا فقدان عند إعادة التشغيل.
update public.seats
set
  name = case when name = 'Instinct' then 'Instinct ١' else name end,
  handle = case
    when handle is null or handle = '' or lower(handle) = 'instinct' then 'instinct1'
    else handle
  end,
  role = case
    when role = 'عضو إضافي لمهام بحث وتنفيذ جانبية'
      then 'مهام خارجية وبحث وتنفيذ عبر الإيميل'
    else role
  end,
  department = case
    when department = 'تنفيذ جانبي' then 'تنفيذ خارجي — حساب ١'
    else department
  end,
  connection_label = case
    when connection_label is null or connection_label = ''
      then 'بريد/متصفح — بانتظار التفعيل'
    else connection_label
  end,
  method = case when method is null or method = '' then 'email' else method end,
  color = case when color is null or color = '' then '#ec4899' else color end,
  note = case
    when note is null or note = '' or note like 'تنبيه: صلاحياته واسعة%'
      then 'حساب Instinct الأول، مستقل تمامًا عن الحساب الثاني. تنبيه صلاحيات: صلاحيات هذا الحساب واسعة على جهازه السحابي، فلا تُسلَّم له أسرار ولا صلاحيات واسعة، ومهامه محدودة النطاق ومراجعة، ويُفعَّل وحده بعد اختبار قبول خاص به.'
    else note
  end,
  sort_order = 5
where id = 'instinct';

-- إفساح ترتيب العرض للحساب الثاني دون المساس بأي بيانات أخرى.
update public.seats
set sort_order = 7
where id = 'antigravity' and sort_order = 6;

-- ---------- بذرة الغرف ----------
insert into public.projects (id, name, description, goal, rules, status, sort_order) values
  ('general', 'المجلس العام',
   'نقاش عام مع الفريق كله، لا يخص مشروعًا بعينه.',
   'تنسيق الفريق واتخاذ القرارات العامة وتوزيع الشغل على الغرف.',
   'اكتب مرة واحدة وكل عضو يرد من تخصصه. لا تنفيذ خارجي قبل اعتماد Ali.',
   'نشط', 1),
  ('scholarship-radar', 'رادار المنح',
   'أداة عربية لتنظيم المنح الدراسية الموثقة بالمصدر الرسمي وتتبع خطوات التقديم.',
   'إصلاحات تجربة الاستخدام أولًا، ثم نمو وتسويق مسؤول خطوة خطوة.',
   'أداة تنظيم وتنبيهات لا ضمان قبول. معلومة غير منشورة رسميًا تُعلَّم «غير معروفة» ولا تُختلق. لا تعديل على النسخة الحية قبل اعتماد Ali ومراجعة الشكل على الموبايل والكمبيوتر.',
   'نشط', 2),
  ('khalleha-ai', 'خلّيها AI',
   'قناة يوتيوب عن أدوات الذكاء الاصطناعي بتجارب حقيقية لطلاب يتعلمون مهارة تدر دخلًا.',
   'فيديوهات قصيرة وعملية بصوت Ali المصري، بلا فصحى ثقيلة ولا لهجة خليجية.',
   'Ali يسجل التعليق الصوتي بنفسه وينشر بنفسه. النصوص مصرية بسيطة، وكل ادعاء عن أداة يُجرَّب فعلًا قبل قوله.',
   'نشط', 3),
  ('adrenovazone', 'AdreNovaZone',
   'قناة Ali الأهم: علم نفس وتطوير ذات بالعربية.',
   'إطلاق الحلقة الأولى بجودة تليق بها عندما يقرر Ali البدء.',
   'سكريبت الحلقة الأولى نهائي كما هو، ولا إنتاج قبل قرار Ali بالبدء.',
   'مؤجل حاليًا', 4),
  ('freelance', 'العمل الحر والدخل',
   'Upwork وFiverr وفرص الدخل: كتابة عربية وتعليق صوتي مصري وتلخيص محاضرات.',
   'دخل حقيقي متدرج بادعاءات صادقة، دون مبالغة في الخبرة أو المهارات.',
   'لا تقديم على أي وظيفة ولا إرسال لأي عميل قبل موافقة Ali على النص بالضبط. لا تواصل أو دفع خارج المنصات.',
   'نشط', 5),
  ('study', 'الدراسة والامتحانات',
   'مواد علوم وتكنولوجيا الأغذية: مذكرات مرتبة وامتحانات نظرية.',
   'مذكرات مبكرة لكل مادة، ومراجعة سريعة ليلة الامتحان فقط.',
   'المذكرة تُبنى على المحاضرة والتسجيل، وAli يعتمد كل جزء بكلمة «اعتمد» قبل دخوله Word. الدراسة أولوية قبل أي مشروع جانبي.',
   'نشط', 6),
  ('website-linkedin', 'الموقع الشخصي وLinkedIn',
   'الموقع الشخصي على GitHub Pages وحضور LinkedIn المهني.',
   'واجهة صادقة لمهارات AI للشغل الحقيقي من طالب في مصر، تجلب فرصًا دون ادعاءات منفوخة.',
   'لا ادعاء غير موثق، وكل منشور أو تعديل على الموقع يُراجع قبل خروجه.',
   'نشط', 7)
on conflict (id) do nothing;

-- مهام قديمة من نسخة الرادار الأولى بلا غرفة: تنتقل لغرفة الرادار
update public.tasks set project_id = 'scholarship-radar' where project_id is null;

-- ---------- بذرة رسائل الشات ----------
insert into public.messages (project_id, sender_type, sender_seat_id, sender_name, body, routing_status)
select 'general', 'system', null, 'النظام',
       'أهلًا بك في مقر فريق AI يا Ali. اكتب مرة واحدة هنا وكل عضو يرد عليك من تخصصه. اختار مين يشارك في الرد من الشرائح فوق، أو اعمل منشن @all أو @اسم العضو. المشاريع غرف على جنب، والمجلس العام هو الافتراضي. تنبيه صدق: Muse متصل عبر المحادثة، وبقية الأعضاء بانتظار تفعيل طرق توصيلهم واحدًا واحدًا.',
       'إعلان نظام'
where not exists (select 1 from public.messages);

insert into public.messages (project_id, sender_type, sender_seat_id, sender_name, body, routing_status)
select 'general', 'agent', 'muse', 'Muse',
       'أنا الرئيس والمنسق هنا. اكتب اللي محتاجه، وأنا أوزعه على الفريق كلٌّ في تخصصه، وأجمع الردود وأعرض عليك القرار. مفيش تنفيذ أو نشر أو إرسال برا قبل ما تقول «اعتمد».',
       'وصلت'
where (select count(*) from public.messages) = 1;

insert into public.messages (project_id, sender_type, sender_seat_id, sender_name, body, routing_status)
select 'scholarship-radar', 'system', null, 'النظام',
       'دي غرفة رادار المنح. مهامها السبع الحقيقية في قسم المهام، مرتبطة بالغرفة دي بس. لا تعديل على الرادار الحي قبل اعتماد Ali.',
       'إعلان نظام'
where not exists (select 1 from public.messages where project_id = 'scholarship-radar');

-- ---------- بذرة المهام ----------
-- تُزرع كل مهمة فقط إن لم يوجد عنوانها، حتى لا تتكرر عند إعادة التشغيل.
insert into public.tasks (project_id, title, description, acceptance_criteria, status)
select v.project_id, v.title, v.description, v.criteria, 'جديدة'
from (values
  ('scholarship-radar', 'إصلاح البحث بالعربي في الرادار',
   'كلمات عربية مثل «زراعة» و«ألمانيا» و«ماجستير» ترجع صفر نتائج بينما البحث بالإنجليزية يعمل. المطلوب تشخيص السبب واقتراح إصلاح يطابق المصطلحات العربية بحقول المنح (المجال والدولة والدرجة) دون كسر البحث الإنجليزي.',
   'بحث «زراعة» و«ألمانيا» و«ماجستير» يرجع نتائج صحيحة، والبحث بالإنجليزية ما زال يعمل، ولا نتائج وهمية.'),
  ('scholarship-radar', 'رسالة البروفايل الفاضي بدل توافق 20%',
   'المستخدم الذي لم يكمل ملفه الدراسي يرى نسبة توافق 20% بلا معنى. المطلوب استبدالها برسالة واضحة: «أكمل ملفك لترى توافقك» مع زر يقوده لإكمال الملف.',
   'لا نسبة توافق تظهر قبل إكمال الحد الأدنى من الملف، والرسالة مفهومة من أول قراءة على الموبايل والكمبيوتر.'),
  ('scholarship-radar', 'قائمة انتظار بالإيميل لمن لا يملك كود دعوة',
   'الرادار الآن بالدعوات فقط، ومن لا يملك كودًا يشعر أن الباب مغلق. المطلوب نموذج بسيط يترك فيه الزائر إيميله لقائمة الانتظار مع رسالة تأكيد واضحة، دون أي وعد بموعد.',
   'النموذج يعمل، يرفض الإيميلات غير الصالحة، لا يكرر نفس الإيميل، ونصه لا يعد بشيء غير مؤكد.'),
  ('scholarship-radar', 'تدفق «خصص ملفك الدراسي» ثم ترشيح المناسب فقط',
   'صفحة أو تبويب مستقل يكمل فيه الطالب ملفه الدراسي أولًا، وبعدها يرشح له الرادار المنح المناسبة لملفه فقط بدل عرض الكل. هذا هو التعديل الأكبر في ملاحظات التجربة.',
   'تدفق واضح من خطوات قصيرة، الترشيحات تتغير فعليًا بحسب الملف، ومن لا يناسبه شيء يرى تفسيرًا صادقًا لا صفحة فارغة.'),
  ('scholarship-radar', 'تبويب لكل نوع منحة وصفحة رئيسية مختصرة',
   'تنظيم المنح في تبويبات بحسب النوع واختصار الصفحة الرئيسية حتى يصل الزائر لما يهمه بسرعة، مع بقاء شكل الموبايل بنفس ترتيب الكمبيوتر.',
   'الوصول لأي نوع منحة في نقرتين على الأكثر، والصفحة الرئيسية أقصر دون فقدان أي معلومة مهمة.'),
  ('scholarship-radar', 'مقارنة التمويل بالعربي وصفحة «من نحن»',
   'سطور التمويل في صفحة المقارنة تظهر بالإنجليزية ويجب تعريبها، مع صفحة «من نحن» قصيرة تحكي قصة الرادار بصدق: أداة تنظيم وتنبيهات بمصادر رسمية، لا وعود قبول.',
   'لا نص إنجليزي في مقارنة التمويل، وصفحة «من نحن» قصيرة وصادقة بلا ادعاءات مضمونة.'),
  ('scholarship-radar', 'خطة تسويق الرادار',
   'خطة عملية لجلب أول مستخدمين حقيقيين للرادار بعد إصلاحات التجربة، بلا ميزانية إعلانات، وبوعود صادقة لا تتجاوز ما يقدمه المنتج فعلًا.',
   'قنوات محددة ورسائل جاهزة وجدول أسبوعي قابل للتنفيذ بطاقة طالب، ومؤشر نجاح واحد واضح لكل قناة.'),
  ('khalleha-ai', 'فيديو 2 لقناة خلّيها AI (مهمة مقترحة)',
   'موضوعه المخطط: ChatGPT للمذاكرة بطرق عملية للطالب. المطلوب سكريبت مصري بسيط وتصور بصري وعنوان ووصف، وAli يسجل بصوته وينشر بنفسه.',
   'سكريبت جاهز للتسجيل بصوت Ali، كل طريقة مجربة فعلًا، وعنوان ووصف وصورة مصغرة مقترحة.'),
  ('adrenovazone', 'الحلقة الأولى AdreNovaZone (مهمة مقترحة)',
   'السكريبت نهائي كما هو (نحو 18–20 دقيقة). عندما يقرر Ali البدء نتفق على تحسينات الجودة والإنتاج دون تغيير جوهر الحلقة.',
   'خطة إنتاج متفق عليها مع Ali، والسكريبت يبقى كما اعتمده.'),
  ('freelance', 'مراجعة جيجز Fiverr وتجهيز عينات أصلية (مهمة مقترحة)',
   'مسودات جيجز جاهزة وغير منشورة. المطلوب مراجعتها مع Ali وتجهيز عينات أصلية من صنع الإنسان قبل أي نشر، بادعاءات صادقة فقط.',
   'كل جيج مراجع مع Ali، عينات أصلية جاهزة، ولا نشر قبل موافقته الصريحة.'),
  ('study', 'مذكرات المواد النظرية مبكرًا (مهمة مقترحة)',
   'تجهيز مذكرات المواد النظرية على مهل، مادة مادة، حتى تبقى ليلة الامتحان مراجعة سريعة فقط.',
   'مذكرة كل مادة معتمدة من Ali جزءًا جزءًا قبل دخولها Word، وخطة توزيع جهد لا تفتح جبهات جانبية.')
) as v(project_id, title, description, criteria)
where not exists (select 1 from public.tasks t where t.title = v.title);

insert into public.activity_log (project_id, actor, action, details)
select 'general', 'Muse', 'إنشاء المقر',
       'بُني مقر فريق AI العام: شات جماعي هو القلب، والمشاريع غرف داخله، وكل الكراسي أولًا ثم التوصيل واحدًا واحدًا. لا تنفيذ خارجي قبل اعتماد Ali.'
where not exists (select 1 from public.activity_log);

-- ---------- البث اللحظي لرسائل الشات (Realtime) ----------
-- إعادة تشغيل هذا الملف تفعّل ظهور أي رسالة جديدة/معدلة/محذوفة في
-- public.messages داخل صفحة المقر فورًا دون تحديث يدوي. الإضافة
-- محروسة بفحص pg_publication_tables فلا خطأ ولا تكرار عند إعادة
-- التشغيل، وRLS أعلاه يبقى كما هو ويحكم من تصله الأحداث (المسجلون
-- فقط، وanon مسحوب الصلاحيات). هذا بث لرسائل المقر المسجلة فقط،
-- ولا يعني أن أي عضو خارجي متصل أو سيرد تلقائيًا.
alter table public.messages replica identity full;

do $$
begin
  if not exists (
    select 1 from pg_publication where pubname = 'supabase_realtime'
  ) then
    create publication supabase_realtime for table public.messages;
  elsif not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'messages'
  ) then
    alter publication supabase_realtime add table public.messages;
  end if;
end;
$$;

-- ---------- طابور تسليم الرسائل للأعضاء (message_deliveries) ----------
-- المنشن وحده لا ينبّه أحدًا: كل رسالة من Ali تُنشئ صف تسليم لكل
-- مستلم (recipients موسّعة أصلًا، فـ @all تصل هنا سبعة معرّفات)،
-- وحالة الصف هي الدليل الوحيد على التنبيه والرد:
--   pending     في الطابور لعضو موصول فعليًا وطريقه مفعّل
--   notified    سُلّمت فعلًا لطريق العضو (إيميل قُبل، حزمة فُتحت...)
--   processing  العضو/الخادم يجهّز الرد الآن
--   replied     ردّه سُجّل في messages وreply_message_id يشير إليه
--   failed      فشلت محاولة، والسبب الآمن في last_error
--   skipped     تُخطّي عمدًا بقرار موثق
--   unconnected العضو غير موصول بعد: لم يصله أي تنبيه، ولا يُترك
--               «pending» كاذبًا إلى الأبد
-- العضو يُعد موصولًا فقط حين seats.connection_status = 'connected'،
-- وهو ما لا يُضبط إلا بعد تفعيل طريقه ونجاح اختبار قبوله. لذلك
-- Gemini يبقى unconnected حتى تُنشر دالة dispatch-gemini ويُضبط
-- سرّها ويُقلب كرسيه إلى connected بSQL موثق في SETUP.md.
-- الكتابة في هذا الجدول للخادم فقط: الواجهة تقرأ ولا تكتب، فلا
-- يستطيع متصفح ادعاء «تم التنبيه» أو «رد» دون دليل.
create table if not exists public.message_deliveries (
  id               uuid primary key default gen_random_uuid(),
  message_id       uuid not null references public.messages(id) on delete cascade,
  seat_id          text not null references public.seats(id) on delete cascade,
  status           text not null default 'pending'
                   check (status in ('pending','notified','processing','replied','failed','skipped','unconnected')),
  adapter          text not null default 'none'
                   check (adapter in ('none','muse-bridge','gemini-api','browser-relay','email','file-bridge','api')),
  attempts         int  not null default 0 check (attempts >= 0),
  last_error       text not null default '',
  notified_at      timestamptz,
  replied_at       timestamptz,
  reply_message_id uuid references public.messages(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (message_id, seat_id)
);

create index if not exists message_deliveries_message_idx
  on public.message_deliveries(message_id);
create index if not exists message_deliveries_queue_idx
  on public.message_deliveries(seat_id, status, created_at);

drop trigger if exists message_deliveries_set_updated_at on public.message_deliveries;
create trigger message_deliveries_set_updated_at
  before update on public.message_deliveries
  for each row execute function public.set_updated_at();

-- RLS: المسجل يقرأ فقط، وanon لا شيء. الإدخال من التريجر أدناه
-- (security definer) والتحديث من دوال الخادم بمفتاح service_role
-- الذي يتجاوز RLS؛ لا سياسة كتابة للمتصفح عمدًا.
alter table public.message_deliveries enable row level security;
drop policy if exists message_deliveries_authenticated_select on public.message_deliveries;
create policy message_deliveries_authenticated_select
  on public.message_deliveries for select to authenticated using (true);
revoke all on public.message_deliveries from anon;
revoke insert, update, delete on public.message_deliveries from authenticated;
grant select on public.message_deliveries to authenticated;

-- إنشاء صفوف التسليم عند إدخال رسالة Ali فقط. المعرّفات غير
-- الصالحة تُتجاهل بالربط مع seats، والتكرار يمنعه القيد الفريد مع
-- on conflict do nothing، فرسائل النظام والردود لا تولّد تسليمات
-- ولا حلقات. security definer لأن المتصفح لا يملك كتابة هنا.
create or replace function public.create_message_deliveries()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.message_deliveries (message_id, seat_id, status, adapter)
  select
    new.id,
    s.id,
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
    end
  from (select distinct unnest(new.recipients) as recipient_id) r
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
  when (new.sender_type = 'ali')
  execute function public.create_message_deliveries();

-- لا تعبئة رجعية لرسائل قديمة: حالتها التاريخية غير موثقة، وصفوف
-- «pending» لها الآن ستكون ادعاءً كاذبًا. إن أراد Ali يومًا تعبئة
-- آخر رسائله فقط بعد مراجعتها، يفك تعليق الكتلة التالية بنفسه:
-- insert into public.message_deliveries (message_id, seat_id, status, adapter)
-- select m.id, s.id,
--        case when s.connection_status = 'connected' then 'pending' else 'unconnected' end,
--        case when s.connection_status = 'connected' then 'browser-relay' else 'none' end
-- from public.messages m
-- cross join lateral unnest(m.recipients) as r(recipient_id)
-- join public.seats s on s.id = r.recipient_id
-- where m.sender_type = 'ali' and m.created_at > now() - interval '1 day'
-- on conflict (message_id, seat_id) do nothing;

-- بث لحظي لحالات التسليم حتى تتحدث الشرائح تحت الرسالة فورًا.
alter table public.message_deliveries replica identity full;
do $$
begin
  if not exists (
    select 1 from pg_publication where pubname = 'supabase_realtime'
  ) then
    create publication supabase_realtime for table public.message_deliveries;
  elsif not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'message_deliveries'
  ) then
    alter publication supabase_realtime add table public.message_deliveries;
  end if;
end;
$$;

-- دوال Edge (جسر Muse وGemini) تعمل بمفتاح الخادم service_role،
-- وتجاوز RLS لا يغني عن صلاحيات الجدول نفسها. من دون هذه المنح
-- يرجع PostgREST خطأ 42501 permission denied (ثبت حيًا 2026-12-24).
grant select, insert, update, delete on public.message_deliveries to service_role;
grant select, insert, update, delete on public.messages to service_role;
grant select on public.projects to service_role;
grant select, insert, update, delete on public.seats to service_role;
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
  -- الأقل، أو أوقفها Ali. الجلسة تنتهي بصمت: لا ملخص تلقائي ولا
  -- رسالة نظام ولا تسليمات أعضاء بعدها (قرار Ali 2026-12-24؛
  -- التقرير عن المحادثة يُطلب يدويًا بزر «طلب تقرير»).
  if v_status = 'stopped'
     or new.agent_exchange >= 12
     or (coalesce(array_length(v_recipients, 1), 0) = 0 and new.agent_exchange >= 2) then
    update public.agent_sessions
    set status = 'ended', ended_at = now()
    where id = v_session and status in ('active','stopped');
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


-- ---------- ذاكرة الغرفة الموثقة ----------
-- جدول ذاكرة الغرفة من supabase/room-memory.sql (الملف المنفصل هو ما
-- يلصقه Ali مرة واحدة في مشروع قائم، وفي آخره إلغاء الملخص التلقائي؛
-- دالة التسليم أعلاه في هذا المخطط محدثة أصلًا بلا ملخص تلقائي).

create table if not exists public.room_memory (
  id                uuid primary key default gen_random_uuid(),
  project_id        text not null references public.projects(id) on delete cascade,
  kind              text not null check (kind in ('decision', 'fact', 'open_question')),
  body              text not null check (char_length(body) between 1 and 1000),
  source_message_id uuid references public.messages(id) on delete set null,
  status            text not null default 'proposed'
                    check (status in ('proposed', 'approved', 'rejected')),
  proposed_by       text not null default '',
  created_at        timestamptz not null default now(),
  decided_at        timestamptz
);

create index if not exists room_memory_project_status_idx
  on public.room_memory (project_id, status, created_at desc);

alter table public.room_memory enable row level security;

drop policy if exists room_memory_authenticated_all on public.room_memory;
create policy room_memory_authenticated_all
  on public.room_memory for all to authenticated
  using (true) with check (true);

revoke all on public.room_memory from anon;
grant select, insert, update, delete on public.room_memory to authenticated;
grant select, insert, update, delete on public.room_memory to service_role;

-- اختياري لاحقًا لو حبيت ذاكرة الغرفة تتحدث لحظيًا في الواجهة:
-- alter publication supabase_realtime add table public.room_memory;
-- (الواجهة الحالية تعيد التحميل عند فتح التبويب وتبديل الغرفة، فليس لازمًا.)


-- ---------- اعتماد المهمة الواحدة والاستلام والمراجعة ----------
-- نفس supabase/task-approvals.sql حرفيًا حتى يعكس المخطط الكامل
-- الحالة النهائية للمشاريع الجديدة ولإعادة التشغيل على مشروع قائم.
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

-- ---------- سجل أدلة المهام الخام بالتواقيت ----------
-- نفس supabase/task-evidence.sql حرفيًا حتى يعكس المخطط الكامل
-- جدول الأدلة append-only وRPC التسجيل وtriggers النطاق/الاعتماد.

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

-- =====================================================================
-- نفس supabase/antigravity-task-executor.sql حرفيًا حتى يعكس المخطط الكامل
-- اكتشاف واستلام Antigravity المتخصص بعد الاعتماد والأدلة.
-- =====================================================================
-- مقر فريق AI — Antigravity منفذ بطاقات مهام معتمدة عبر مراقب الجهاز
-- =====================================================================
-- ترحيل idempotent لمشروع ai-team-hq بعد تطبيق task-approvals.sql
-- وtask-evidence.sql. لا يُطبق تلقائيًا؛ Ali يشغله مرة واحدة في
-- SQL Editor بعد التحقق من بصمة النسخة المراجعة والمشروع الصحيح.
--
-- النموذج الأمني:
-- - الاكتشاف والاستلام المتخصص لكرسي antigravity وحده، والجسر يفرض
--   سر ANTIGRAVITY_BRIDGE_SECRET المنفصل قبل أي RPC. سر عائلة
--   Muse/Instinct لا يفتح هذا المسار.
-- - لا مهمة إلا مسندة صراحة إلى antigravity، تنفيذية، معتمدة من Ali
--   لنسخة نطاقها الحالية، بمراجع مستقل محدد، وفولدر قراءة/تعديل،
--   وبلا أي فعل خارجي. الفعل الخارجي المعتمد لعضو آخر لا يحوّل
--   Antigravity إلى منفذ خارجي هنا.
-- - المراقب يتحقق محليًا أن workspace_path هو الفولدر المعتمد في
--   إعدادات الجهاز، ثم يرسل توقعه؛ RPC الاستلام يقارن داخل قفل الصف
--   نسخة النطاق والفولدر والوصول ونص scope_files حرفيًا، فلا سباق
--   بين فحص المراقب وتعديل البطاقة.
-- - scope_files لمهام Antigravity قائمة آلية صارمة: مسار نسبي دقيق
--   في كل سطر أو مفصول بفاصلة منقوطة، أو مجلد نسبي ينتهي بـ /**.
--   لا مسارات مطلقة ولا .. ولا wildcards أخرى ولا أسماء أسرار.
-- - لا دالة هنا تنفذ ملفات أو أوامر أو فعلًا خارجيًا؛ الدوال اكتشاف
--   واستلام ذري فقط. التنفيذ المحلي وفحص البصمات في مراقب الجهاز،
--   والتسليم يمر بـsubmit_hq_task_artifact القائم وlease/claim_version.
-- - anon/authenticated: لا تنفيذ لهذه RPCs. service_role وحده،
--   والجسر الخادمي هو من يثبت كرسي Antigravity بسره قبل النداء.

begin;

create index if not exists tasks_antigravity_executor_idx
  on public.tasks(assignee_seat_id, approval_status, created_at)
  where assignee_seat_id = 'antigravity';

-- تطبيع مقارنة مسارات ويندوز فقط: حالة الأحرف واتجاه الشرطة والشرطة
-- الأخيرة لا تصنع فولدرًا مختلفًا. لا يحل روابط أو اختصارات؛ المراقب
-- المحلي يقارن المسار المطلق المعتمد في إعداداته قبل النداء.
create or replace function public.hq_normalize_windows_path(p_path text)
returns text
language sql
immutable
set search_path = public
as $$
  select regexp_replace(
           regexp_replace(
             lower(trim(coalesce(p_path, ''))),
             '/', '\', 'g'),
           '\\+$', '');
$$;

revoke execute on function public.hq_normalize_windows_path(text)
  from public, anon, authenticated, service_role;

-- قواعد scope_files الآلية لمهام Antigravity. النص الحر مثل
-- «index.html فقط» مرفوض هنا عمدًا؛ البطاقة القابلة للتنفيذ الآلي
-- يجب أن تسمي ملفاتها بصيغة قابلة للتحقق قبل الاستلام وبعده.
create or replace function public.hq_antigravity_scope_files_valid(p_scope_files text)
returns boolean
language plpgsql
immutable
set search_path = public
as $$
declare
  v_entry text;
  v_base text;
  v_count int := 0;
begin
  if coalesce(trim(p_scope_files), '') = '' then
    return false;
  end if;

  foreach v_entry in array regexp_split_to_array(p_scope_files, E'[\n;]+')
  loop
    v_entry := trim(replace(v_entry, '\', '/'));
    if v_entry = '' then
      continue;
    end if;
    v_count := v_count + 1;
    if v_count > 100 or char_length(v_entry) > 300 then
      return false;
    end if;
    -- لا مطلق ولا UNC ولا قرص ولا صعود ولا مقاطع فارغة/نقطية.
    if v_entry ~ '[[:space:]]'
       or v_entry like '/%'
       or v_entry like '//%'
       or v_entry ~ '^[A-Za-z]:'
       or v_entry like '%//%'
       or ('/' || v_entry || '/') like '%/../%'
       or ('/' || v_entry || '/') like '%/./%' then
      return false;
    end if;
    v_base := v_entry;
    if right(v_entry, 3) = '/**' then
      v_base := left(v_entry, length(v_entry) - 3);
      if v_base = '' or v_base like '%*%' then
        return false;
      end if;
    elsif v_entry like '%*%' then
      return false;
    end if;
    -- لا أسرار حتى لو كتبتها البطاقة واعتمدها Ali بالخطأ؛ توسيع
    -- النطاق لملف سر يحتاج مسارًا آخر غير منفذ الجهاز الآلي.
    if lower(v_base) ~ '(^|/)(\.env(\..*)?|credentials?(\..*)?|.*secret.*|.*\.pem|.*\.key|id_rsa.*|id_ed25519.*|\.ssh(/.*)?|\.git(/.*)?)$' then
      return false;
    end if;
  end loop;

  return v_count between 1 and 100;
end;
$$;

revoke execute on function public.hq_antigravity_scope_files_valid(text)
  from public, anon, authenticated, service_role;

-- اكتشاف مرشحين فقط، بلا حجز وبلا تغيير حالة. يرجع حتى خمس مهام
-- مسندة إلى Antigravity ومعتمدة لنسختها الحالية وغير مغلقة وغير
-- منتظرة مراجعة، حتى يستطيع المراقب تخطي مرشح محجوب محليًا وفحص
-- الذي بعده. مهمة بفعل خارجي أو scope_files حر تظهر مرشحة عمدًا
-- ليحاول المراقب الاستلام المتخصص فيُرفض ويسجل الجسر الرفض، بدل
-- اختفائها صامتة. قفل حي لأي منفذ يخفيها حتى ينتهي lease.
create or replace function public.next_hq_tasks_for_antigravity(
  p_limit int default 5
)
returns setof public.tasks
language sql
security definer
set search_path = public
as $$
  select t.*
  from public.tasks t
  where t.assignee_seat_id = 'antigravity'
    and t.scope_kind = 'execution'
    and t.approval_status = 'approved'
    and t.approved_scope_version = t.scope_version
    and t.status not in ('منجزة', 'مرفوضة')
    and t.review_status not in ('pending', 'go')
    and t.workspace_access in ('read', 'edit')
    and trim(t.workspace_path) <> ''
    and t.reviewer_seat_id is not null
    and t.reviewer_seat_id <> 'antigravity'
    and (
      t.claimed_by_seat_id is null
      or t.claim_expires_at is null
      or t.claim_expires_at <= now()
    )
  order by t.created_at asc, t.id asc
  limit greatest(1, least(5, coalesce(p_limit, 5)));
$$;

revoke execute on function public.next_hq_tasks_for_antigravity(int)
  from public, anon, authenticated, service_role;
grant execute on function public.next_hq_tasks_for_antigravity(int)
  to service_role;

-- استلام ذري متخصص. كل الفحوص والتحديث داخل قفل صف واحد، وتوقع
-- المراقب لنسخة النطاق والفولدر والوصول وscope_files جزء من الفحص،
-- فأي تعديل بطاقة بعد اكتشاف المرشح يرفض الاستلام بدل تنفيذ نطاق
-- لم يفحصه المراقب محليًا.
create or replace function public.claim_hq_task_for_antigravity(
  p_task_id uuid,
  p_lease_seconds int,
  p_expected_scope_version int,
  p_expected_workspace_path text,
  p_expected_workspace_access text,
  p_expected_scope_files text
)
returns public.tasks
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task public.tasks;
  v_lease int := greatest(60, least(86400, coalesce(p_lease_seconds, 3600)));
  v_workspace text;
begin
  if not exists (select 1 from public.seats where id = 'antigravity') then
    raise exception 'seat_not_found';
  end if;

  select * into v_task from public.tasks where id = p_task_id for update;
  if not found then raise exception 'task_not_found'; end if;
  if v_task.status in ('منجزة', 'مرفوضة') then
    raise exception 'task_closed';
  end if;
  if v_task.assignee_seat_id is distinct from 'antigravity' then
    raise exception 'task_not_assigned_to_antigravity';
  end if;
  if v_task.scope_kind <> 'execution' then
    raise exception 'antigravity_execution_scope_required';
  end if;
  if v_task.approval_status <> 'approved'
     or v_task.approved_scope_version is distinct from v_task.scope_version then
    raise exception 'task_not_approved';
  end if;
  if p_expected_scope_version is distinct from v_task.scope_version then
    raise exception 'antigravity_scope_changed';
  end if;
  if trim(coalesce(v_task.external_actions, '')) <> '' then
    raise exception 'antigravity_external_action_not_supported';
  end if;
  if v_task.workspace_access not in ('read', 'edit')
     or trim(coalesce(v_task.workspace_path, '')) = '' then
    raise exception 'antigravity_workspace_access_required';
  end if;
  v_workspace := public.hq_normalize_windows_path(v_task.workspace_path);
  -- مسار قرص مطلق غير جذر وغير UNC؛ مطابقة الفولدر المعتمد في
  -- إعدادات الجهاز يفرضها المراقب، وهنا تُقارن بتوقعه المرسل.
  if v_workspace !~ '^[a-z]:\\[^\\].*'
     or v_workspace like '\\%' then
    raise exception 'antigravity_workspace_path_invalid';
  end if;
  if v_workspace is distinct from
       public.hq_normalize_windows_path(p_expected_workspace_path) then
    raise exception 'antigravity_workspace_mismatch';
  end if;
  if p_expected_workspace_access is distinct from v_task.workspace_access
     or coalesce(p_expected_scope_files, '') is distinct from v_task.scope_files then
    raise exception 'antigravity_scope_changed';
  end if;
  if not public.hq_antigravity_scope_files_valid(v_task.scope_files) then
    raise exception 'antigravity_scope_files_invalid';
  end if;
  if v_task.reviewer_seat_id is null then
    raise exception 'antigravity_reviewer_required';
  end if;
  if v_task.reviewer_seat_id = 'antigravity' then
    raise exception 'reviewer_is_executor';
  end if;
  if v_task.review_status in ('pending', 'go') then
    raise exception 'task_already_submitted';
  end if;
  if v_task.claimed_by_seat_id is not null
     and v_task.claim_expires_at > now() then
    raise exception 'task_already_claimed';
  end if;

  update public.tasks set
    claimed_by_seat_id = 'antigravity',
    claim_version = claim_version + 1,
    claimed_at = now(),
    claim_expires_at = now() + make_interval(secs => v_lease),
    status = 'قيد التنفيذ'
  where id = p_task_id
  returning * into v_task;

  perform public.hq_log_task_activity(
    v_task.project_id, 'antigravity', 'استلام مهمة Antigravity',
    'استلم «' || v_task.title || '» بقفل lease حتى ' ||
    to_char(v_task.claim_expires_at, 'YYYY-MM-DD HH24:MI:SS TZ') ||
    '، نسخة قفل ' || v_task.claim_version ||
    '، ضمن نسخة النطاق المعتمدة ' || v_task.scope_version ||
    ' وفولدر البطاقة ووصولها وملفاتها فقط، وبلا فعل خارجي.');
  return v_task;
end;
$$;

revoke execute on function public.claim_hq_task_for_antigravity(
  uuid, int, int, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.claim_hq_task_for_antigravity(
  uuid, int, int, text, text, text
) to service_role;

commit;

-- تحقق قرائي بعد التطبيق (لا يغير بيانات):
-- 1) الدوال الأربع وبصمات أجسامها عند الشك في لصق ناقص.
-- select proname, pg_get_function_identity_arguments(oid) as args,
--        md5(pg_get_functiondef(oid)) as body_md5
-- from pg_proc
-- where pronamespace = 'public'::regnamespace
--   and proname in ('hq_normalize_windows_path',
--     'hq_antigravity_scope_files_valid',
--     'next_hq_tasks_for_antigravity',
--     'claim_hq_task_for_antigravity')
-- order by proname;
-- 2) تنفيذ الاكتشاف والاستلام لـservice_role فقط، ولا anon/authenticated.
-- select grantee, privilege_type, routine_name
-- from information_schema.routine_privileges
-- where specific_schema = 'public'
--   and routine_name in ('next_hq_tasks_for_antigravity',
--     'claim_hq_task_for_antigravity')
-- order by routine_name, grantee, privilege_type;
-- 3) فهرس مرشحي Antigravity.
-- select indexname, indexdef from pg_indexes
-- where schemaname = 'public'
--   and indexname = 'tasks_antigravity_executor_idx';

-- ===== اقتراح مهمة من العضو ببوابة رئيس قبل Ali =====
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
  select encode(sha256(convert_to(jsonb_build_object(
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
  )::text, 'UTF8')), 'hex');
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

-- =====================================================================
-- supabase/artifact-digest-review-package.sql (حرفيًا، آخر ترحيل)
-- =====================================================================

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
