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
