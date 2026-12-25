-- مقر فريق AI — بوابة Muse الرئيس لاقتراحات ذاكرة الغرفة
-- اقتراح الفريق يذهب أولًا لمراجعة Muse: مصدره وتكراره وتعارضه
-- وصياغته وهل يستحق ذاكرة دائمة. لا يصل Ali كطلب قرار إلا بعد
-- تمرير Muse بملحوظة وتوصية مسجلتين، ولا يدخل سياق الأعضاء إلا
-- بعد اعتماد Ali نفسه. اقتراح Muse نفسه لا يراجعه بنفسه: يصل Ali
-- مباشرة موسومًا في الواجهة «من Muse — بلا مراجعة رئيس» لأن Ali
-- هو القرار النهائي. رفض Muse يبقى بسجل شفاف بسبب مسجل.
-- قرار Ali الصريح ليس اقتراحًا ولا ينتظر اعتماد نفسه: يسجله Muse
-- مباشرة approved بمصدر موثق، إما رسالة Ali نفسها في الغرفة بعد
-- تحقق الخادم من مرسلها وغرفتها، أو نقاش Ali مع Muse في الشات
-- الرئيسي باقتباس وصياغة وغرفة صريحة ووسم مصدر مختلف. لا عضو آخر
-- يدّعي قرار Ali، ولا تكرار لنفس رسالة المصدر.
-- يُلصق مرة واحدة في SQL Editor داخل مشروع ai-team-hq وحده.
-- آمن لإعادة التشغيل، ولا يمس مشروع رادار المنح ولا أي سر.

begin;

alter table public.room_memory
  add column if not exists president_review_note text,
  add column if not exists president_recommendation text,
  add column if not exists president_reviewed_by text not null default '',
  add column if not exists president_reviewed_at timestamptz,
  add column if not exists origin text not null default 'team_proposal',
  add column if not exists source_quote text,
  add column if not exists recorded_by text not null default '',
  add column if not exists recorded_at timestamptz;

alter table public.room_memory
  drop constraint if exists room_memory_status_check;
alter table public.room_memory
  drop constraint if exists room_memory_president_review_check;
alter table public.room_memory
  drop constraint if exists room_memory_origin_check;

-- ترحيل الحالات القديمة بصدق تاريخي: proposed من الفريق لم يكن قد
-- مر على بوابة الرئيس فيذهب لمراجعته، وproposed من Muse يذهب Ali
-- بلا ادعاء مراجعة ذاتية. rejected القديم كان رفض Ali من الواجهة
-- وحدها، إذ لم تكن لـClaude وسيلة رفض قبل هذا الترحيل.
update public.room_memory
set status = case
  when status = 'proposed' and proposed_by = 'muse' then 'pending_ali'
  when status = 'proposed' then 'pending_president'
  when status = 'rejected' then 'ali_rejected'
  else status
end
where status in ('proposed', 'rejected');

-- إضافات Ali اليدوية القديمة من النموذج كانت معتمدة فورًا؛ وسمها
-- بمصدرها التاريخي الصادق بدل نسبتها لاقتراح فريق أو قرار ملتقط.
update public.room_memory
set origin = 'ali_manual',
    recorded_by = 'ali',
    recorded_at = coalesce(decided_at, created_at)
where status = 'approved'
  and proposed_by = 'ali'
  and origin = 'team_proposal';

alter table public.room_memory
  alter column status set default 'pending_president';

alter table public.room_memory
  add constraint room_memory_status_check
  check (status in (
    'pending_president',
    'pending_ali',
    'approved',
    'president_rejected',
    'ali_rejected'
  ));

alter table public.room_memory
  add constraint room_memory_president_review_check
  check (
    (
      president_recommendation is null
      or president_recommendation in ('pass', 'reject')
    )
    and (
      president_review_note is null
      or char_length(president_review_note) between 1 and 1000
    )
    and (
      status <> 'pending_president'
      or (
        president_recommendation is null
        and president_reviewed_at is null
        and president_reviewed_by = ''
      )
    )
    and (
      status <> 'pending_ali'
      or (
        (
          proposed_by = 'muse'
          and president_recommendation is null
          and president_reviewed_at is null
          and president_reviewed_by = ''
        )
        or (
          proposed_by <> 'muse'
          and president_recommendation = 'pass'
          and president_reviewed_by = 'muse'
          and president_reviewed_at is not null
          and president_review_note is not null
          and char_length(trim(president_review_note)) >= 10
        )
      )
    )
    and (
      status <> 'president_rejected'
      or (
        proposed_by <> 'muse'
        and president_recommendation = 'reject'
        and president_reviewed_by = 'muse'
        and president_reviewed_at is not null
        and president_review_note is not null
        and char_length(trim(president_review_note)) >= 10
        and decided_at is not null
      )
    )
  );

alter table public.room_memory
  add constraint room_memory_origin_check
  check (
    origin in (
      'team_proposal',
      'ali_room_message',
      'ali_main_chat',
      'ali_manual'
    )
    and (
      source_quote is null
      or char_length(source_quote) between 1 and 1000
    )
    and (
      origin <> 'ali_room_message'
      or (
        kind = 'decision'
        and status = 'approved'
        and proposed_by = 'ali'
        and source_message_id is not null
        and recorded_by = 'muse'
        and recorded_at is not null
        and decided_at is not null
      )
    )
    and (
      origin <> 'ali_main_chat'
      or (
        kind = 'decision'
        and status = 'approved'
        and proposed_by = 'ali'
        and source_message_id is null
        and source_quote is not null
        and char_length(trim(source_quote)) >= 10
        and recorded_by = 'muse'
        and recorded_at is not null
        and decided_at is not null
      )
    )
    and (
      origin <> 'ali_manual'
      or (
        status = 'approved'
        and proposed_by = 'ali'
        and recorded_by = 'ali'
        and recorded_at is not null
      )
    )
  );

-- رسالة Ali الواحدة لا تولد قرار ذاكرة مكررًا عند إعادة المحاولة.
create unique index if not exists room_memory_ali_source_message_uidx
  on public.room_memory (source_message_id)
  where origin = 'ali_room_message'
    and source_message_id is not null;

create index if not exists room_memory_project_status_idx
  on public.room_memory (project_id, status, created_at desc);

alter table public.room_memory enable row level security;
revoke all on public.room_memory from anon;
grant select, insert, update, delete on public.room_memory to authenticated;
grant select, insert, update, delete on public.room_memory to service_role;

commit;

-- تحقق قراءة فقط بعد التطبيق (لا تشغّل الترحيل مرة ثانية):
-- select status, count(*) from public.room_memory group by status order by status;
-- select column_name, data_type from information_schema.columns
-- where table_schema = 'public' and table_name = 'room_memory'
--   and (column_name like 'president_%'
--     or column_name in ('origin', 'source_quote', 'recorded_by', 'recorded_at'))
-- order by column_name;
-- select conname from pg_constraint
-- where conrelid = 'public.room_memory'::regclass
--   and conname in (
--     'room_memory_status_check',
--     'room_memory_president_review_check',
--     'room_memory_origin_check'
--   ) order by conname;
-- select indexname from pg_indexes
-- where schemaname = 'public'
--   and indexname = 'room_memory_ali_source_message_uidx';
-- المتوقع: لا proposed/rejected قديمة، وأعمدة president_* وأعمدة
-- origin/source_quote/recorded_by/recorded_at موجودة، والقيود
-- الثلاثة وفهرس منع تكرار رسالة مصدر Ali موجودة. pending_ali من
-- غير Muse لا يوجد إلا بملحوظة تمرير Muse ووقتها،
-- وpresident_rejected بسبب مسجل، وقرار Ali المباشر approved بمصدره.
--
-- تراجع يدوي عند الحاجة فقط (يفقد تمييز مرحلة المراجعة وملحوظاتها):
-- update public.room_memory set status = 'proposed'
-- where status in ('pending_president', 'pending_ali');
-- update public.room_memory set status = 'rejected'
-- where status in ('president_rejected', 'ali_rejected');
-- drop index if exists public.room_memory_ali_source_message_uidx;
-- alter table public.room_memory
--   drop constraint if exists room_memory_origin_check;
-- alter table public.room_memory
--   drop constraint if exists room_memory_president_review_check;
-- alter table public.room_memory
--   drop constraint if exists room_memory_status_check;
-- alter table public.room_memory
--   alter column status set default 'proposed';
-- alter table public.room_memory
--   add constraint room_memory_status_check
--   check (status in ('proposed', 'approved', 'rejected'));
-- alter table public.room_memory
--   drop column if exists recorded_at,
--   drop column if exists recorded_by,
--   drop column if exists source_quote,
--   drop column if exists origin,
--   drop column if exists president_reviewed_at,
--   drop column if exists president_reviewed_by,
--   drop column if exists president_recommendation,
--   drop column if exists president_review_note;
-- بوابة الرئيس لا تعتمد اقتراح فريق؛ قرار Ali الصريح يسجل مباشرة، واعتماده وحده يدخل الاقتراحات سياق الأعضاء.
