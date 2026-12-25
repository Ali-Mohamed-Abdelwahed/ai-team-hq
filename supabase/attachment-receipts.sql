-- مقر فريق AI — سطر الاستلام النظامي لكل مرفق ولكل عضو
-- =====================================================
-- ترحيل منفصل لمشروع ai-team-hq بعد message-attachments.sql.
-- Ali يلصقه مرة واحدة في SQL Editor بعد التحقق الحي من
-- المشروع والبصمة وأول/آخر سطر، ثم تُنشر الجسران والhook
-- والواجهة بالترتيب الموثق في INTEGRATION.md. قبل هذا
-- الترحيل: المرفقات تعمل كما هي بلا سطر استلام، والواجهة
-- الجديدة تعرض «لا سجل استلام نظامي — قبل تفعيل السطر»
-- للصفوف القديمة ولا تخترع نجاحًا.
--
-- الفكرة (فيدباك الفريق 2026-12-25، اعتماد Ali 09:35):
-- سطر مولّد من النظام لا نص يكتبه العضو. لكل رسالة فيها
-- مرفقات ولكل delivery مستقبل: أحداث تسليم لكل مرفق في
-- message_deliveries.attachment_receipts، منفصلة عن حالة
-- الرد في status. الحالات المخزنة صادقة ولا تدّعي رؤية:
--   email_attached          أُرسل كمرفق إيميل (Instinct ١/٢
--                           بعد نجاح إرسال Gmail فعلًا)
--   inline                  أُدرج inline في طلب Gemini
--                           (صورة/PDF/نص بعد تحقق بصمة)
--   declared_not_delivered  مُعلن غير مُسلَّم (Gemini
--                           فيديو/Office بلا مسار محتوى)
--   manifest_only           manifest فقط — لم يستلم الملف
--                           (Antigravity حتى مسار ملف معتمد)
--   downloaded_verified     نزّله Muse وتحقق من البصمة
--   failed                  فشل التسليم بسبب آمن مختصر
-- وبانتظار التسليم/غير متصل مشتقة في العرض من صف التسليم،
-- لا تُخزن. حالة التسليم وحدها لا تعني أن العضو شاهد أو
-- قرأ؛ الإثبات رده بتفصيلة من المحتوى + filename.
--
-- كل حدث: sha256 وfilename وsize_bytes من manifest الرسالة
-- (ينسخها الخادم لا يدّعيها المسجل)، وrecorded_at وقت
-- الخادم، وrecorded_by مصدر النظام، وdetail آمن قصير،
-- وevidence_ref اختياري (مثل معرف رسالة Gmail) بلا روابط
-- موقعة ولا أسرار. الكتابة service_role فقط عبر الجسر
-- المقيد بالكرسي وdispatch-gemini؛ المتصفح يقرأ فقط كما
-- كان، فلا عضو يزور حالة غيره ولا Ali نفسه يكتب سطرًا.
-- صفوف التسليم الجديدة لرسائل مرفقات تبدأ [] (بانتظار)،
-- والقديمة تبقى null (لا سجل قبل التفعيل) بلا تعبئة رجعية
-- كاذبة. فجوة ملف Antigravity نفسها لا تُسد هنا؛ السطر
-- يعلن manifest_only بصدق فقط.

begin;

alter table public.message_deliveries
  add column if not exists attachment_receipts jsonb;

-- تحقق صيغي لكل حدث استلام. صحة البصمة مقابل manifest
-- الرسالة وصلاحية الحالة لكرسي المسجل يفرضهما الجسر/
-- dispatch قبل الكتابة؛ هنا الشكل والحالات والحدود فقط
-- حتى لا يمر JSON مشوه من أي طريق كتابة خادمي آخر.
create or replace function public.hq_attachment_receipts_valid(
  p_receipts jsonb
)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_receipts is null
    or (
      jsonb_typeof(p_receipts) = 'array'
      and jsonb_array_length(p_receipts) <= 3
      and not exists (
        select 1
        from jsonb_array_elements(p_receipts) as item
        where jsonb_typeof(item) <> 'object'
          or coalesce(item->>'sha256', '') !~ '^sha256:[0-9a-f]{64}$'
          or coalesce(length(trim(item->>'filename')), 0)
               not between 1 and 300
          or coalesce(item->>'status', '') not in (
               'email_attached', 'inline', 'declared_not_delivered',
               'manifest_only', 'downloaded_verified', 'failed')
          or coalesce(item->>'recorded_at', '') !~
               '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}'
          or coalesce(length(trim(item->>'recorded_by')), 0)
               not between 1 and 40
          or coalesce(length(item->>'detail'), 0) > 200
          or coalesce(length(item->>'evidence_ref'), 0) > 120
          or (
            item->'size_bytes' is not null
            and jsonb_typeof(item->'size_bytes') <> 'null'
            and (
              jsonb_typeof(item->'size_bytes') <> 'number'
              or (item->>'size_bytes')::numeric
                   not between 1 and 26214400
            )
          )
      )
      and (
        select count(distinct item->>'sha256')
        from jsonb_array_elements(p_receipts) as item
      ) = jsonb_array_length(p_receipts)
    )
$$;
-- دالة تحقق نقية بلا قراءة بيانات؛ قيد CHECK يُقيَّم عند
-- كتابة service_role، وauthenticated لا يكتب أصلًا لكن
-- EXECUTE له غير ضار ويبقي القيد قابلًا للتقييم بأي جلسة.
revoke all on function public.hq_attachment_receipts_valid(jsonb)
  from public, anon;
grant execute on function public.hq_attachment_receipts_valid(jsonb)
  to authenticated, service_role;

alter table public.message_deliveries
  drop constraint if exists message_deliveries_attachment_receipts_check;
alter table public.message_deliveries
  add constraint message_deliveries_attachment_receipts_check check (
    public.hq_attachment_receipts_valid(attachment_receipts)
  );

-- تهيئة صفوف التسليم الجديدة لرسائل فيها مرفقات إلى []
-- حتى تعرض الواجهة «بانتظار التسليم» بصدق، بينما تبقى
-- الصفوف القديمة null فتظهر «لا سجل استلام نظامي — قبل
-- تفعيل السطر». يشمل مرفقات الشات (has_attachments) وحزم
-- بصرية في جسم الرسالة (visual/attachment manifest).
create or replace function public.init_attachment_receipts()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.attachment_receipts is null and exists (
    select 1 from public.messages m
    where m.id = new.message_id
      and (
        m.has_attachments
        or m.body like '%attachment_manifest_json:%'
        or m.body like '%visual_manifest_json:%'
      )
  ) then
    new.attachment_receipts := '[]'::jsonb;
  end if;
  return new;
end;
$$;
revoke execute on function public.init_attachment_receipts()
  from public, anon, authenticated;

drop trigger if exists message_deliveries_init_attachment_receipts
  on public.message_deliveries;
create trigger message_deliveries_init_attachment_receipts
  before insert on public.message_deliveries
  for each row
  execute function public.init_attachment_receipts();

-- إعادة تأكيد حدود الكتابة (idempotent): المسجل يقرأ فقط،
-- وanon لا شيء، وservice_role وحده يكتب عبر الجسر المقيد
-- بالكرسي وdispatch-gemini. لا سياسة كتابة للمتصفح عمدًا.
alter table public.message_deliveries enable row level security;
revoke all on public.message_deliveries from anon;
revoke insert, update, delete on public.message_deliveries
  from authenticated;
grant select on public.message_deliveries to authenticated;
grant select, insert, update, delete
  on public.message_deliveries to service_role;

commit;

-- تحقق قراءة فقط بعد التطبيق (لا تشغّل الترحيل مرة ثانية):
-- select column_name, data_type from information_schema.columns
-- where table_schema = 'public'
--   and table_name = 'message_deliveries'
--   and column_name = 'attachment_receipts';
-- select conname from pg_constraint
-- where conname = 'message_deliveries_attachment_receipts_check';
-- select tgname from pg_trigger
-- where tgname = 'message_deliveries_init_attachment_receipts'
--   and not tgisinternal;
-- select count(*) filter (where attachment_receipts is null)
--          as old_rows_no_record,
--        count(*) filter (where attachment_receipts = '[]'::jsonb)
--          as new_rows_pending
-- from public.message_deliveries;
-- المتوقع: عمود attachment_receipts من نوع jsonb، والقيد
-- والtrigger موجودان، والصفوف القديمة null بلا تعبئة رجعية.
--
-- تراجع يدوي عند الحاجة فقط (يحذف سجلات الاستلام كلها):
-- drop trigger if exists message_deliveries_init_attachment_receipts
--   on public.message_deliveries;
-- drop function if exists public.init_attachment_receipts();
-- alter table public.message_deliveries
--   drop constraint if exists
--     message_deliveries_attachment_receipts_check;
-- alter table public.message_deliveries
--   drop column if exists attachment_receipts;
-- drop function if exists public.hq_attachment_receipts_valid(jsonb);
-- سطر الاستلام وصف قناة تسليم فقط، لا ادعاء رؤية أو قراءة.
