-- مقر فريق AI — مرفقات شات عامة (صور/فيديو/ملفات)
-- =====================================================
-- ترحيل منفصل لمشروع ai-team-hq بعد visual-evidence.sql
-- (bucket الخاص hq-visual-evidence وسياسات المالك مطبقة حيًا).
-- Ali يلصقه مرة واحدة في SQL Editor بعد التحقق الحي من
-- المشروع والبصمة وأول/آخر سطر، ثم تُنشر الواجهة والجسران.
-- قبل هذا الترحيل: الرسالة النصية وحدها تعمل كما هي، ورسالة
-- المرفقات تفشل صراحة في الواجهة ولا تُرسل ناقصة وتبقى
-- المسودة والمعاينات؛ لا رسالة تدّعي مرفقًا بلا أعمدته.
--
-- طلب Ali 2026-12-25 08:56/08:57: مكان واضح لرفع الصور
-- والفيديوهات والملفات داخل الشات نفسه. الحدود: حتى 3
-- مرفقات وإجمالي 25MB للرسالة (حتى تصلح مرفق Gmail)؛ صورة
-- PNG/JPG ≤5MB، فيديو MP4/WebM/MOV ≤20MB، ملف
-- PDF/TXT/MD/CSV/JSON/DOCX/XLSX/PPTX ≤10MB، بالأصل بلا
-- تصغير أو تحويل صامت. التنفيذي وHTML وSVG والسكريبت وZIP
-- العام وأي نوع خارج القائمة مرفوض في الواجهة بفحص امتداد
-- وMIME وبايتات، وهنا بقيود kind/MIME/امتداد/حجم/بصمة/مرجع.
--
-- التخزين: نفس bucket الخاص hq-visual-evidence يبقى
-- public=false بسياسات authenticated المالك فقط وبلا anon،
-- ويُرفع حدّه إلى 25MB وتُوسع قائمة MIME الصريحة أعلاه فقط.
-- لا روابط عامة أبدًا؛ العرض/التنزيل برابط موقع 15 دقيقة
-- بجلسة Ali، وclaim يعطي الرابط الموقع للhook فقط ليرفق
-- الأصول في إيميل Instinct، ولا يوضع الرابط في الإيميل.
-- manifest في messages.attachments بلا بايتات ولا روابط:
-- مرجع hq-visual:messages/<عشوائي>/<بصمة>.<امتداد> وبصمة
-- وحجم ونوع لكل مرفق، والصور تحمل حقول الحزمة البصرية.
-- وجود المرفق لا يعني أن عضوًا شاهده أو قرأه؛ الإثبات رد
-- العضو بتفصيلة من المحتوى + filename، لكل نوع وعضو منفصلًا.
-- مهام الحزمة البصرية وقيود GO في visual-evidence.sql لا
-- تُمس هنا ولا تضعف بمصدر ali_chat.

begin;

alter table public.messages
  add column if not exists has_attachments boolean not null default false,
  add column if not exists attachments jsonb;

-- مرفق شات واحد صالح صيغيًا. صحة البصمة مقابل البايتات
-- ونوع البايتات الفعلي يفحصهما من يملك الملف: الواجهة قبل
-- الرفع، hook قبل مرفق Instinct، dispatch قبل مدخل Gemini،
-- والعضو بترديد تفصيلة محتوى وfilename إن شاهد/قرأ فعلًا.
create or replace function public.hq_message_attachment_valid(p_item jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_item is not null
    and jsonb_typeof(p_item) = 'object'
    and coalesce(p_item->>'kind', '') in ('image', 'video', 'file')
    and coalesce(p_item->>'ref', '') ~
      '^hq-visual:messages/[A-Za-z0-9-]+/[0-9a-f]{64}\.(png|jpe?g|mp4|webm|mov|pdf|txt|md|csv|json|docx|xlsx|pptx)$'
    and coalesce(p_item->>'filename', '') ~*
      '\.(png|jpe?g|mp4|webm|mov|pdf|txt|md|csv|json|docx|xlsx|pptx)$'
    and coalesce(p_item->>'sha256', '') ~ '^sha256:[0-9a-f]{64}$'
    and split_part(split_part(p_item->>'ref', '/', 3), '.', 1)
          = substring(p_item->>'sha256' from 8)
    and coalesce(p_item->>'uploaded_at', '') ~
      '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}'
    and case
          when jsonb_typeof(p_item->'size_bytes') = 'number'
          then (p_item->>'size_bytes')::numeric between 1 and
            case p_item->>'kind'
              when 'image' then 5242880
              when 'video' then 20971520
              else 10485760
            end
          else false
        end
    and (
      (p_item->>'kind' = 'image'
        and (
          (lower(p_item->>'filename') like '%.png'
            and p_item->>'mime_type' = 'image/png'
            and p_item->>'ref' like '%.png')
          or (lower(p_item->>'filename') ~ '\.jpe?g$'
            and p_item->>'mime_type' = 'image/jpeg'
            and p_item->>'ref' ~ '\.jpe?g$')
        )
        and p_item->>'screenshot_ref' = p_item->>'ref'
        and case
              when coalesce(p_item->>'width', '') ~ '^\d+$'
              then (p_item->>'width')::int between 1 and 10000
              else false
            end
        and case
              when coalesce(p_item->>'height', '') ~ '^\d+$'
              then (p_item->>'height')::int between 1 and 10000
              else false
            end
        and coalesce(length(trim(p_item->>'screen_state')), 0) >= 3
        and coalesce(length(trim(p_item->>'focus_notes')), 0) >= 10
        and coalesce(length(trim(p_item->>'pixel_acceptance')), 0) >= 12
        and p_item->>'privacy_warning_shown' = 'true')
      or (p_item->>'kind' = 'video'
        and (
          (lower(p_item->>'filename') like '%.mp4'
            and p_item->>'mime_type' = 'video/mp4'
            and p_item->>'ref' like '%.mp4')
          or (lower(p_item->>'filename') like '%.webm'
            and p_item->>'mime_type' = 'video/webm'
            and p_item->>'ref' like '%.webm')
          or (lower(p_item->>'filename') like '%.mov'
            and p_item->>'mime_type' = 'video/quicktime'
            and p_item->>'ref' like '%.mov')
        )
        and (
          p_item->'duration_seconds' is null
          or jsonb_typeof(p_item->'duration_seconds') = 'null'
          or (jsonb_typeof(p_item->'duration_seconds') = 'number'
              and (p_item->>'duration_seconds')::numeric >= 0)
        )
        and coalesce(length(trim(p_item->>'content_acceptance')), 0) >= 12)
      or (p_item->>'kind' = 'file'
        and (
          (lower(p_item->>'filename') like '%.pdf'
            and p_item->>'mime_type' = 'application/pdf'
            and p_item->>'ref' like '%.pdf')
          or (lower(p_item->>'filename') like '%.txt'
            and p_item->>'mime_type' = 'text/plain'
            and p_item->>'ref' like '%.txt')
          or (lower(p_item->>'filename') like '%.md'
            and p_item->>'mime_type' = 'text/markdown'
            and p_item->>'ref' like '%.md')
          or (lower(p_item->>'filename') like '%.csv'
            and p_item->>'mime_type' = 'text/csv'
            and p_item->>'ref' like '%.csv')
          or (lower(p_item->>'filename') like '%.json'
            and p_item->>'mime_type' = 'application/json'
            and p_item->>'ref' like '%.json')
          or (lower(p_item->>'filename') like '%.docx'
            and p_item->>'mime_type' =
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            and p_item->>'ref' like '%.docx')
          or (lower(p_item->>'filename') like '%.xlsx'
            and p_item->>'mime_type' =
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            and p_item->>'ref' like '%.xlsx')
          or (lower(p_item->>'filename') like '%.pptx'
            and p_item->>'mime_type' =
              'application/vnd.openxmlformats-officedocument.presentationml.presentation'
            and p_item->>'ref' like '%.pptx')
        )
        and coalesce(length(trim(p_item->>'content_acceptance')), 0) >= 12)
    )
$$;
-- دالة تحقق نقية بلا قراءة بيانات: authenticated يحتاج EXECUTE
-- لأن قيد CHECK يُقيَّم عند إدراج Ali بجلسته؛ anon ممنوع.
revoke all on function public.hq_message_attachment_valid(jsonb)
  from public, anon;
grant execute on function public.hq_message_attachment_valid(jsonb)
  to authenticated, service_role;

create or replace function public.hq_message_attachments_valid(p_manifest jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_manifest is not null
    and jsonb_typeof(p_manifest) = 'object'
    and p_manifest->>'source' = 'ali_chat'
    and p_manifest->>'capture_method' = 'ali_chat_upload'
    and p_manifest->>'privacy_warning_shown' = 'true'
    and jsonb_typeof(p_manifest->'attachments') = 'array'
    and jsonb_array_length(p_manifest->'attachments') between 1 and 3
    and not exists (
      select 1
      from jsonb_array_elements(p_manifest->'attachments') as item
      where not public.hq_message_attachment_valid(item)
    )
    and (
      select coalesce(sum((item->>'size_bytes')::numeric), 0)
      from jsonb_array_elements(p_manifest->'attachments') as item
    ) <= 26214400
    and (
      select count(distinct item->>'sha256')
      from jsonb_array_elements(p_manifest->'attachments') as item
    ) = jsonb_array_length(p_manifest->'attachments')
    and (
      jsonb_typeof(coalesce(p_manifest->'images', '[]'::jsonb)) = 'array'
      and jsonb_array_length(coalesce(p_manifest->'images', '[]'::jsonb)) = (
        select count(*)
        from jsonb_array_elements(p_manifest->'attachments') as item
        where item->>'kind' = 'image'
      )
    )
$$;
revoke all on function public.hq_message_attachments_valid(jsonb)
  from public, anon;
grant execute on function public.hq_message_attachments_valid(jsonb)
  to authenticated, service_role;

alter table public.messages
  drop constraint if exists messages_attachments_check;
alter table public.messages
  add constraint messages_attachments_check check (
    (has_attachments
      and public.hq_message_attachments_valid(attachments))
    or (not has_attachments and attachments is null)
  );

-- نفس bucket الخاص: يبقى public=false وسياسات المالك
-- authenticated فقط كما هي من visual-evidence.sql وبلا
-- anon؛ هنا الحد 25MB وقائمة MIME الصريحة لمرفقات الشات
-- فقط. حد كل نوع وإجمالي الرسالة في القيود والواجهة معًا،
-- فلا يمر فيديو 25MB ولا ملف فوق حدّه بتجاوز الواجهة.
insert into storage.buckets
  (id, name, public, file_size_limit, allowed_mime_types)
values (
  'hq-visual-evidence', 'hq-visual-evidence', false, 26214400,
  array[
    'image/png', 'image/jpeg',
    'video/mp4', 'video/webm', 'video/quicktime',
    'application/pdf', 'text/plain', 'text/markdown', 'text/csv',
    'application/json',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  ]
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- إعادة تأكيد سياسات المالك فقط (idempotent): لا anon ولا
-- public، وجلسة Ali المسجلة وحدها ترفع وتعرض وتنزّل،
-- وservice_role للجسر/hook/Gemini بروابط موقعة قصيرة.
drop policy if exists hq_visual_evidence_owner_select on storage.objects;
create policy hq_visual_evidence_owner_select
  on storage.objects for select to authenticated
  using (bucket_id = 'hq-visual-evidence');

drop policy if exists hq_visual_evidence_owner_insert on storage.objects;
create policy hq_visual_evidence_owner_insert
  on storage.objects for insert to authenticated
  with check (bucket_id = 'hq-visual-evidence');

drop policy if exists hq_visual_evidence_owner_update on storage.objects;
create policy hq_visual_evidence_owner_update
  on storage.objects for update to authenticated
  using (bucket_id = 'hq-visual-evidence')
  with check (bucket_id = 'hq-visual-evidence');

drop policy if exists hq_visual_evidence_owner_delete on storage.objects;
create policy hq_visual_evidence_owner_delete
  on storage.objects for delete to authenticated
  using (bucket_id = 'hq-visual-evidence');

commit;

-- تحقق قراءة فقط بعد التطبيق (لا تشغّل الترحيل مرة ثانية):
-- select column_name, data_type from information_schema.columns
-- where table_schema = 'public' and table_name = 'messages'
--   and column_name in ('has_attachments', 'attachments')
-- order by column_name;
-- select id, public, file_size_limit, allowed_mime_types
-- from storage.buckets where id = 'hq-visual-evidence';
-- select policyname, roles, cmd from pg_policies
-- where schemaname = 'storage' and tablename = 'objects'
--   and policyname like 'hq_visual_evidence%'
-- order by policyname;
-- المتوقع: عمودا has_attachments/attachments، bucket خاص
-- public=false بحد 26214400 وقائمة MIME الصريحة، وسياسات
-- authenticated فقط بلا anon.
-- لا روابط عامة لمرفقات Ali، والعرض برابط موقع قصير فقط.
