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
                       check (status in ('active','synthesis','awaiting_approval','approved','changes_requested','rejected')),
  skipped              jsonb not null default '[]'::jsonb,
  synthesis            text not null default '',
  decision             text not null default ''
                       check (decision in ('','approved','changes','rejected')),
  decision_note        text not null default '',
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
