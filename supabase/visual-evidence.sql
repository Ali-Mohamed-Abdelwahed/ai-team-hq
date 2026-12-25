-- مقر فريق AI — حزمة بصرية لمهام الواجهة والتصميم والمراجعة
-- ============================================================
-- ترحيل منفصل idempotent-shaped لمشروع ai-team-hq بعد
-- artifact-digest-review-package.sql. Ali يلصقه مرة واحدة في
-- SQL Editor بعد التحقق الحي من المشروع والبصمة وأول/آخر سطر،
-- ثم يُنشر muse-bridge وdispatch-gemini والواجهة المحدثة.
-- قبل هذا الترحيل يرفض الجسر توزيع مهمة بصرية بـ503 صريح
-- (visual_evidence_migration_required) ولا ينشئ بطاقة فقدت
-- manifestها؛ المهام النصية العادية لا تتأثر.
--
-- القاعدة (Ali 2026-12-25 08:33): Muse يلتقط/يرفع السكرين
-- افتراضيًا من صفحة مشروع حية أو render محلي بنفس viewport أو
-- صورة أرسلها Ali أصلًا. لا سطح مكتب كامل ولا نوافذ خارج
-- النطاق، مع قص ما خارج النطاق وإخفاء الأسرار/الخاص.
-- لا يُطلب من Ali الرفع إلا بعد 3 محاولات Muse حقيقية مختلفة
-- وموثقة فشلت؛ إعادة نفس المحاولة بلا تغيير لا تُحسب ثلاثًا.
-- رفع Ali اليدوي fallback ظاهر عند الحاجة، لا الافتراضي.
--
-- النموذج: visual_required + visual_evidence manifest حتى
-- 3 صور PNG/JPG أصلية، كل واحدة ≤5MB، وmetadata لكل صورة:
-- filename/أبعاد/بصمة/شاشة وحالة/viewport/zoom/نقطة تركيز/
-- قبل-بعد/معيار بكسل/نسخة مهمة وصورة/خصوصية. الصور نفسها في
-- bucket خاص hq-visual-evidence أو ملف محلي يرفقه hook في
-- إيميل Instinct؛ لا روابط عامة لسكرينات Ali أبدًا.
-- GO بصري محروس هنا أيضًا: review_status='go' مع
-- visual_required يشترط visual_seen_sha256 حاملًا بصمات كل
-- الصور، فلا يغلق حكم بصري من نص وحده.
--
-- حد صادق: content_hash للاقتراحات لا يشمل manifest بعد
-- (يُحسب داخل RPC قبل حفظ الحقول البصرية)؛ ربط الحزمة يكون
-- بصف الاقتراح/المهمة وتنبيه التوزيع وترديد المراجع لبصمات
-- الصور. تغيير السكرين بعد تمرير البوابة يحتاج نسخة اقتراح
-- جديدة عبر proposal_update، لا تعديلًا صامتًا للmanifest.

begin;

alter table public.tasks
  add column if not exists visual_required boolean not null default false,
  add column if not exists visual_evidence jsonb,
  add column if not exists visual_seen_by_seat_id text,
  add column if not exists visual_seen_sha256 text,
  add column if not exists visual_seen_at timestamptz;
alter table public.task_proposals
  add column if not exists visual_required boolean not null default false,
  add column if not exists visual_evidence jsonb;

-- صورة واحدة صالحة صيغيًا وخصوصيًا. صحة البصمة مقابل البايتات
-- يفحصها من يملك الملف: hook قبل مرفق Instinct، dispatch قبل
-- مدخل Gemini، والمراجع بترديد بصمة ما وصله فعلًا.
create or replace function public.hq_visual_image_valid(p_image jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_image is not null
    and jsonb_typeof(p_image) = 'object'
    and coalesce(length(trim(p_image->>'screenshot_ref')), 0) >= 3
    and coalesce(p_image->>'screenshot_ref', '')
          !~* '^(https?://|data:|blob:)'
    and coalesce(p_image->>'filename', '') ~* '\.(png|jpe?g)$'
    and coalesce(p_image->>'mime_type', '') in ('image/png', 'image/jpeg')
    and (
      (lower(p_image->>'filename') like '%.png'
        and p_image->>'mime_type' = 'image/png')
      or (lower(p_image->>'filename') ~ '\.jpe?g$'
        and p_image->>'mime_type' = 'image/jpeg')
    )
    and case
          when jsonb_typeof(p_image->'size_bytes') = 'number'
          then (p_image->>'size_bytes')::numeric between 1 and 5242880
          else false
        end
    and case
          when coalesce(p_image->>'width', '') ~ '^\d+$'
          then (p_image->>'width')::int between 50 and 10000
          else false
        end
    and case
          when coalesce(p_image->>'height', '') ~ '^\d+$'
          then (p_image->>'height')::int between 50 and 10000
          else false
        end
    and coalesce(p_image->>'sha256', '') ~ '^sha256:[0-9a-f]{64}$'
    and coalesce(length(trim(p_image->>'screen_state')), 0) >= 3
    and coalesce(length(trim(p_image->>'route_state')), 0) >= 3
    and jsonb_typeof(p_image->'viewport') = 'object'
    and case
          when coalesce(p_image->'viewport'->>'width', '') ~ '^\d+$'
          then (p_image->'viewport'->>'width')::int between 100 and 10000
          else false
        end
    and case
          when coalesce(p_image->'viewport'->>'height', '') ~ '^\d+$'
          then (p_image->'viewport'->>'height')::int between 100 and 10000
          else false
        end
    and coalesce(p_image->>'device_profile', '')
          in ('desktop', 'phone-320', 'phone-390', 'custom')
    and case
          when jsonb_typeof(p_image->'device_pixel_ratio') = 'number'
          then (p_image->>'device_pixel_ratio')::numeric between 1 and 4
          else false
        end
    and case
          when p_image->>'device_profile' = 'phone-320'
            or p_image->'viewport'->>'width' = '320'
          then p_image->'viewport'->>'width' = '320'
            and jsonb_typeof(p_image->'device_pixel_ratio') = 'number'
            and coalesce(p_image->>'width', '') ~ '^\d+$'
            and abs((p_image->>'width')::int
              - round(320 * (p_image->>'device_pixel_ratio')::numeric)::int) <= 2
          when p_image->>'device_profile' = 'phone-390'
            or p_image->'viewport'->>'width' = '390'
          then p_image->'viewport'->>'width' = '390'
            and jsonb_typeof(p_image->'device_pixel_ratio') = 'number'
            and coalesce(p_image->>'width', '') ~ '^\d+$'
            and abs((p_image->>'width')::int
              - round(390 * (p_image->>'device_pixel_ratio')::numeric)::int) <= 2
          else true
        end
    and case
          when jsonb_typeof(p_image->'zoom_percent') = 'number'
          then (p_image->>'zoom_percent')::numeric between 25 and 500
          else false
        end
    and jsonb_typeof(p_image->'focus_point') = 'object'
    and case
          when jsonb_typeof(p_image->'focus_point'->'x') = 'number'
          then (p_image->'focus_point'->>'x')::numeric between 0 and 1
          else false
        end
    and case
          when jsonb_typeof(p_image->'focus_point'->'y') = 'number'
          then (p_image->'focus_point'->>'y')::numeric between 0 and 1
          else false
        end
    and coalesce(length(trim(p_image->>'focus_notes')), 0) >= 10
    and coalesce(p_image->>'comparison_role', '')
          in ('single', 'before', 'after')
    and (
      p_image->>'comparison_role' = 'single'
      or coalesce(length(trim(p_image->>'pair_id')), 0) >= 1
    )
    and coalesce(length(trim(p_image->>'pixel_acceptance')), 0) >= 12
    and coalesce(p_image->>'pixel_acceptance', '')
          ~* '(px|pixel|بكسل|إحداث|عرض|ارتفاع|320|390|viewport)'
    and coalesce(length(trim(p_image->>'task_version')), 0) >= 1
    and coalesce(length(trim(p_image->>'image_version')), 0) >= 1
    and coalesce(p_image->>'captured_at', '')
          ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}'
    and p_image->>'cropped_to_scope' = 'true'
    and p_image->>'secrets_hidden' = 'true'
    and p_image->>'contains_out_of_scope' = 'false'
    and p_image->>'contains_secret_or_private' = 'false'
    and coalesce(length(trim(p_image->>'out_of_scope')), 0) >= 3
    and coalesce(length(trim(p_image->>'do_not_touch')), 0) >= 3
$$;
revoke all on function public.hq_visual_image_valid(jsonb)
  from public, anon, authenticated;
grant execute on function public.hq_visual_image_valid(jsonb)
  to service_role;

create or replace function public.hq_visual_evidence_valid(p_manifest jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_manifest is not null
    and jsonb_typeof(p_manifest) = 'object'
    and coalesce(p_manifest->>'source', '')
          in ('muse_capture', 'muse_upload', 'ali_fallback')
    and coalesce(p_manifest->>'capture_method', '')
          in ('live_browser', 'local_render',
              'conversation_file', 'manual_fallback')
    and (
      (p_manifest->>'source' in ('muse_capture', 'muse_upload')
        and p_manifest->>'capture_method' <> 'manual_fallback')
      or (p_manifest->>'source' = 'ali_fallback'
        and p_manifest->>'capture_method' = 'manual_fallback')
    )
    and jsonb_typeof(p_manifest->'images') = 'array'
    and jsonb_array_length(p_manifest->'images') between 1 and 3
    and not exists (
      select 1
      from jsonb_array_elements(p_manifest->'images') as img
      where not public.hq_visual_image_valid(img)
    )
    and p_manifest->>'screenshot_ref'
          = p_manifest->'images'->0->>'screenshot_ref'
    and p_manifest->>'sha256' = p_manifest->'images'->0->>'sha256'
    and jsonb_typeof(
          coalesce(p_manifest->'upload_attempts', '[]'::jsonb)) = 'array'
    and jsonb_array_length(
          coalesce(p_manifest->'upload_attempts', '[]'::jsonb)) <= 20
    and not exists (
      select 1
      from jsonb_array_elements(
        coalesce(p_manifest->'upload_attempts', '[]'::jsonb)) as attempt
      where jsonb_typeof(attempt) <> 'object'
        or coalesce(attempt->>'attempted_at', '')
             !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}'
        or coalesce(attempt->>'method', '') not in (
          'live_browser', 'local_render', 'conversation_file',
          'private_bucket_upload', 'gmail_attachment_prepare',
          'manual_fallback')
        or coalesce(attempt->>'outcome', '')
             not in ('success', 'succeeded', 'failure', 'failed')
        or (
          attempt->>'outcome' in ('failure', 'failed')
          and coalesce(length(trim(attempt->>'reason')), 0) < 8
        )
    )
    and (
      p_manifest->>'source' <> 'ali_fallback'
      or (
        select count(distinct
          lower(coalesce(attempt->>'method', '')) || '|' ||
          lower(regexp_replace(
            coalesce(attempt->>'source', ''), '\s+', ' ', 'g')) || '|' ||
          lower(regexp_replace(
            coalesce(attempt->>'reason', ''), '\s+', ' ', 'g')))
        from jsonb_array_elements(
          coalesce(p_manifest->'upload_attempts', '[]'::jsonb)) as attempt
        where attempt->>'outcome' in ('failure', 'failed')
          and coalesce(length(trim(attempt->>'reason')), 0) >= 8
      ) >= 3
    )
    and (
      coalesce(p_manifest->>'ali_fallback_requested', 'false') <> 'true'
      or p_manifest->>'source' = 'ali_fallback'
      or (
        (
          select count(distinct
            lower(coalesce(attempt->>'method', '')) || '|' ||
            lower(regexp_replace(
              coalesce(attempt->>'source', ''), '\s+', ' ', 'g')) || '|' ||
            lower(regexp_replace(
              coalesce(attempt->>'reason', ''), '\s+', ' ', 'g')))
          from jsonb_array_elements(
            coalesce(p_manifest->'upload_attempts', '[]'::jsonb)) as attempt
          where attempt->>'outcome' in ('failure', 'failed')
            and coalesce(length(trim(attempt->>'reason')), 0) >= 8
        ) >= 3
        and not exists (
          select 1
          from jsonb_array_elements(
            coalesce(p_manifest->'upload_attempts', '[]'::jsonb)) as attempt
          where attempt->>'outcome' in ('success', 'succeeded')
        )
      )
    )
$$;
revoke all on function public.hq_visual_evidence_valid(jsonb)
  from public, anon, authenticated;
grant execute on function public.hq_visual_evidence_valid(jsonb)
  to service_role;

alter table public.tasks
  drop constraint if exists tasks_visual_evidence_check;
alter table public.tasks
  add constraint tasks_visual_evidence_check check (
    (not visual_required or public.hq_visual_evidence_valid(visual_evidence))
    and (visual_evidence is null
         or public.hq_visual_evidence_valid(visual_evidence))
    and (visual_seen_sha256 is null
         or visual_seen_sha256
              ~ '^sha256:[0-9a-f]{64}(,sha256:[0-9a-f]{64}){0,2}$')
  );

alter table public.task_proposals
  drop constraint if exists task_proposals_visual_evidence_check;
alter table public.task_proposals
  add constraint task_proposals_visual_evidence_check check (
    (not visual_required or public.hq_visual_evidence_valid(visual_evidence))
    and (visual_evidence is null
         or public.hq_visual_evidence_valid(visual_evidence))
  );

-- اعتماد Ali اقتراحًا بصريًا يحوّله لمهمة بنفس الحزمة:
-- trigger الإدخال ينسخ الحقول من الاقتراح المصدر إن لم يحملها
-- صف المهمة، فلا تضيع السكرين عند التحويل.
create or replace function public.hq_copy_visual_from_proposal()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.source_proposal_id is not null
     and not new.visual_required
     and new.visual_evidence is null then
    select p.visual_required, p.visual_evidence
      into new.visual_required, new.visual_evidence
      from public.task_proposals p
     where p.id = new.source_proposal_id;
    new.visual_required := coalesce(new.visual_required, false);
  end if;
  return new;
end;
$$;
revoke all on function public.hq_copy_visual_from_proposal()
  from public, anon, authenticated, service_role;

drop trigger if exists tasks_copy_visual_from_proposal on public.tasks;
create trigger tasks_copy_visual_from_proposal
  before insert on public.tasks
  for each row execute function public.hq_copy_visual_from_proposal();

-- حارس GO البصري: الحكم الإيجابي على مهمة بصرية بلا تصريح
-- رؤية مردد بصمات كل الصور يُرفض في قاعدة البيانات نفسها.
create or replace function public.hq_guard_visual_go()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  required_digests text[];
  seen_digests text[];
begin
  if new.review_status = 'go' and new.visual_required then
    select array_agg(img->>'sha256')
      into required_digests
      from jsonb_array_elements(
        coalesce(new.visual_evidence->'images', '[]'::jsonb)) as img;
    if required_digests is null then
      required_digests := array[new.visual_evidence->>'sha256'];
    end if;
    seen_digests := string_to_array(
      coalesce(new.visual_seen_sha256, ''), ',');
    if exists (
      select 1 from unnest(required_digests) as required_digest
      where not (required_digest = any(seen_digests))
    ) then
      raise exception 'visual_review_unseen'
        using hint = 'Visual GO requires the reviewer to declare seeing every screenshot and echo every sha256.';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.hq_guard_visual_go()
  from public, anon, authenticated, service_role;

drop trigger if exists tasks_guard_visual_go on public.tasks;
create trigger tasks_guard_visual_go
  before insert or update on public.tasks
  for each row execute function public.hq_guard_visual_go();

-- الجسر وحده يكتب الحقول البصرية وتصريح الرؤية بعد RPCs
-- القائمة؛ Ali يقرأ عبر RLS الحالي ولا يكتبها من المتصفح.
grant update (visual_required, visual_evidence,
              visual_seen_by_seat_id, visual_seen_sha256, visual_seen_at)
  on public.tasks to service_role;
grant update (visual_required, visual_evidence)
  on public.task_proposals to service_role;

-- bucket خاص للسكرينات: لا public ولا سياسة anon. الحساب
-- الوحيد المسموح هو Ali والتسجيل العام مغلق، فسياسات
-- authenticated هي سياسات المالك عمليًا لرفع fallback اليدوي؛
-- service_role يتجاوز RLS لرفع Muse/جلب Gemini/روابط موقعة
-- قصيرة للhook فقط. PNG/JPG فقط وحتى 5MB أصلية بلا تصغير.
insert into storage.buckets
  (id, name, public, file_size_limit, allowed_mime_types)
values (
  'hq-visual-evidence', 'hq-visual-evidence', false, 5242880,
  array['image/png', 'image/jpeg']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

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
-- select table_name, column_name from information_schema.columns
-- where table_schema = 'public'
--   and column_name like 'visual%'
-- order by table_name, column_name;
-- select id, public, file_size_limit, allowed_mime_types
-- from storage.buckets where id = 'hq-visual-evidence';
-- select policyname, roles, cmd from pg_policies
-- where schemaname = 'storage' and tablename = 'objects'
--   and policyname like 'hq_visual_evidence%'
-- order by policyname;
-- المتوقع: أعمدة visual في tasks وtask_proposals، bucket
-- خاص public=false بحد 5242880 وPNG/JPEG فقط، وسياسات
-- authenticated فقط بلا anon.
-- لا روابط عامة لسكرينات Ali، وSELECT للمالك عبر RLS فقط.
