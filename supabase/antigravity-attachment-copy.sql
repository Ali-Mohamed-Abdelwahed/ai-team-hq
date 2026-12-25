-- مقر فريق AI — إضافة حالة file_copied_verified فقط
-- =====================================================
-- ترحيل ضيق لمشروع ai-team-hq القائم، بعد
-- attachment-receipts.sql. يضيف قيمة واحدة فقط
-- ('file_copied_verified') إلى قائمة حالات
-- hq_attachment_receipts_valid حتى يستطيع الجسر تسجيل أن
-- نسخة أصل متحقق من بصمتها وُضعت داخل نطاق Antigravity
-- المعتمد. الحالة وصف قناة نسخ فقط: لا تعني أن Antigravity
-- فتح الملف أو رآه أو قرأه؛ إثبات القراءة تفصيلة محتوى في
-- رده مع اسم الملف والبصمة.
--
-- النطاق حرفيًا: إعادة تعريف دالة التحقق نفسها
-- (create or replace) بجسم attachment-receipts.sql الحالي
-- مضافًا إليه الحالة الجديدة، وإعادة تأكيد صلاحيات تنفيذها
-- نفسها. لا جدول جديد، لا عمود، لا قيد جديد (القيد القائم
-- message_deliveries_attachment_receipts_check يستدعي
-- الدالة نفسها فيلتقط القيمة الجديدة)، لا سياسة وصول،
-- ولا أي تغيير في التخزين أو صلاحيات الكتابة. توسيع قائمة
-- القيم فقط: كل صف قائم يبقى صالحًا كما هو، وmanifest_only
-- التاريخية لا تُرقّى ولا تُمس.
--
-- idempotent: تشغيله مرة ثانية يعيد تعريف الدالة نفسها
-- بالنتيجة نفسها. لا يُشغَّل إلا باعتماد Ali على لقطة
-- التفعيل الدقيقة، في مشروع ai-team-hq وحده بعد التحقق من
-- اسم المشروع وبصمة هذا الملف وأول/آخر سطر؛ وجود الملف في
-- المستودع ليس تفعيلًا ولا إذن نسخ أو منشن.
--
-- تركيبات جديدة: attachment-receipts.sql وschema.sql
-- يحملان الحالة أصلًا، فهذا الملف للتركيبات القائمة فقط
-- ولا يلزم بعد تركيب جديد من schema.sql.

begin;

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
               'manifest_only', 'downloaded_verified',
               'file_copied_verified', 'failed')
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

commit;

-- تحقق قراءة فقط بعد التطبيق (لا تشغّل الترحيل مرة ثانية
-- لمجرد التحقق):
-- select public.hq_attachment_receipts_valid(
--   '[{"sha256":"sha256:0000000000000000000000000000000000000000000000000000000000000000",
--      "filename":"check.png","size_bytes":1,
--      "status":"file_copied_verified",
--      "recorded_at":"2026-12-25T00:00","recorded_by":"check",
--      "detail":""}]'::jsonb) as file_copied_verified_allowed;
-- المتوقع: true. وأي حالة خارج القائمة تبقى false كما كانت.
--
-- تراجع: إبقاء الحالة في القائمة بلا استخدام آمن ولا يكسر
-- شيئًا. لا تُحذف من القائمة إن وُجدت receipts تاريخية بها،
-- وإلا انكسرت كتابة تلك الصفوف عند أي تحديث لاحق؛ الحذف
-- لا يكون إلا بعد إثبات صفر صف يحملها وبقرار Ali صريح:
-- select count(*) from public.message_deliveries
-- where attachment_receipts @>
--   '[{"status":"file_copied_verified"}]'::jsonb;
-- سطر الاستلام وصف قناة تسليم فقط، لا ادعاء رؤية أو قراءة.
