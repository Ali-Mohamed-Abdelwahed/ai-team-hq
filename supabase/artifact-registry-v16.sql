-- مقترح SQL v16 فقط — لا يُشغّل قبل إعادة مراجعة مستقلة واعتماد Ali وفحص مشروع ai-team-hq.
-- نسخة إصلاح blockers المراجعة المستقلة 2026-12-25: RLS مالك وحيد fail-closed،
-- append-only فعلي، ربط البصمة بالأصل، هوية مسلّم صريحة، ترتيب أحكام حتمي، وسقوف مرفقات.
-- الهدف: سجل قانوني لكل غرفة فيه كل نسخ الملفات، وأحكامها، ومؤشر واحد للمعتمد المطبق.
-- هذا الملف لا يستورد بيانات ولا يخترع أحكامًا ولا يعلّم أي مثال حالي معتمدًا.
-- gen_random_uuid() مدمجة في PostgreSQL 13+/Supabase. pgcrypto مطلوبة هنا
-- لحساب SHA-256 لبايتات UTF-8 الدقيقة للنص المخزن داخل القاعدة نفسها.

begin;

-- قد تكون pgcrypto مثبتة أصلًا في public أو extensions حسب مشروع Supabase؛
-- لا ننقلها ولا نفترض schema. نثبتها فقط إن كانت متاحة في هذا Postgres،
-- وtrigger النص يحدد schema من pg_catalog. إن لم تكن متاحة (مثل PGlite
-- الأساسي في harness) يستخدم trigger دالة sha256(bytea) المدمجة في
-- PostgreSQL نفسه، وهي تعطي البايتات نفسها بلا اعتماد إضافي.
do $$
begin
  if exists (
    select 1 from pg_catalog.pg_available_extensions
    where name = 'pgcrypto'
  ) then
    execute 'create extension if not exists pgcrypto';
  end if;
end;
$$;

-- إعادة التشغيل الصادقة: هذا الملف idempotent على مخططه هو (دوال وtriggers
-- وسياسات وgrants تُستبدل/تُعاد)، لكن create table if not exists لا يرقّي
-- جدولًا قديمًا من مقترح سابق. أي مخطط جزئي/قديم يوقف المعاملة كلها بدل
-- ادعاء ترقية صامتة؛ يلزم عندها migration يدوي مراجع منفصل.
do $$
begin
  if (to_regclass('public.artifact_families') is not null
      or to_regclass('public.artifact_versions') is not null
      or to_regclass('public.artifact_reviews') is not null)
     and (to_regclass('public.artifact_families') is null
      or to_regclass('public.artifact_versions') is null
      or to_regclass('public.artifact_reviews') is null) then
    raise exception 'artifact_registry_partial_schema_manual_migration_required';
  end if;
  if to_regclass('public.artifact_versions') is not null
     and not exists (
       select 1 from information_schema.columns
       where table_schema = 'public'
         and table_name = 'artifact_versions'
         and column_name = 'submitted_by_kind'
     ) then
    raise exception 'artifact_registry_old_schema_manual_migration_required';
  end if;
  if to_regclass('public.artifact_reviews') is not null
     and not exists (
       select 1 from information_schema.columns
       where table_schema = 'public'
         and table_name = 'artifact_reviews'
         and column_name = 'source_evidence_ref'
     ) then
    raise exception 'artifact_registry_old_schema_manual_migration_required';
  end if;
  -- أعمدة sentinel وحدها لا تكفي: إعادة تشغيل هذا الملف على مخططه
  -- تتطلب قيود الإصلاح المسماة نفسها، وإلا فهو مخطط قديم/معدل يدويًا.
  if to_regclass('public.artifact_versions') is not null
     and exists (
       select 1
       from unnest(array[
         'artifact_versions_digest_bound_to_original',
         'artifact_versions_submitter_identity',
         'artifact_versions_backfill_evidence',
         'artifact_versions_attachment_size_mime',
         'artifact_versions_content_state_lifecycle',
         'artifact_reviews_source_required',
         'artifact_families_applied_version_fk'
       ]) as required(conname)
       where not exists (
         select 1 from pg_catalog.pg_constraint c
         join pg_catalog.pg_namespace n on n.oid = c.connamespace
         where n.nspname = 'public' and c.conname = required.conname
       )
     ) then
    raise exception 'artifact_registry_old_schema_manual_migration_required';
  end if;
end;
$$;

-- ---------- عائلات الملفات: ملف/موضوع واحد داخل غرفة واحدة ----------
create table if not exists public.artifact_families (
  id uuid primary key default gen_random_uuid(),
  project_id text not null references public.projects(id) on delete restrict,
  family_key text not null
    constraint artifact_families_family_key_len
    check (char_length(family_key) between 1 and 300),
  display_title text not null
    constraint artifact_families_display_title_len
    check (char_length(display_title) between 1 and 200),
  applied_version_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint artifact_families_project_family_key_unique
    unique (project_id, family_key),
  constraint artifact_families_id_project_unique
    unique (id, project_id)
);

-- ---------- كل النسخ append-only: نص كامل أو مرفق خاص أو ملخص تاريخي صريح ----------
-- هوية المسلّم صريحة دائمًا: مقعد معروف، أو Ali بهوية auth، أو backfill
-- موثق بدليل ومتحقق مستقل، أو unknown_legacy لملخص تاريخي فقط لا يقبل GO.
create table if not exists public.artifact_versions (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null,
  project_id text not null,
  task_id uuid references public.tasks(id) on delete set null,
  artifact_ref text not null
    constraint artifact_versions_ref_len
    check (char_length(artifact_ref) between 1 and 300),
  artifact_version text not null
    constraint artifact_versions_version_len
    check (char_length(artifact_version) between 1 and 80),
  artifact_digest text not null
    constraint artifact_versions_digest_format
    check (artifact_digest ~ '^sha256:[0-9a-f]{64}$'),
  artifact_digest_kind text not null default 'content'
    constraint artifact_versions_digest_kind
    check (artifact_digest_kind in ('content', 'manifest')),
  content_state text not null default 'complete'
    constraint artifact_versions_content_state
    check (content_state in ('complete', 'summary_only')),
  content_text text,
  content_format text
    constraint artifact_versions_content_format
    check (content_format in ('text/markdown', 'text/plain')),
  content_byte_length integer,
  content_sha256 text
    constraint artifact_versions_content_sha_format
    check (content_sha256 ~ '^sha256:[0-9a-f]{64}$'),
  private_attachment_ref text
    constraint artifact_versions_private_ref_safe
    check (private_attachment_ref is null or (
      char_length(private_attachment_ref) between 1 and 1000
      and private_attachment_ref !~* '^https?://'
    )),
  attachment_name text
    constraint artifact_versions_attachment_name_len
    check (attachment_name is null
      or char_length(attachment_name) between 1 and 300),
  attachment_mime text,
  attachment_size bigint,
  attachment_sha256 text
    constraint artifact_versions_attachment_sha_format
    check (attachment_sha256 ~ '^sha256:[0-9a-f]{64}$'),
  source_kind text not null
    constraint artifact_versions_source_kind
    check (source_kind in (
      'bridge_submit', 'hq_message', 'instinct_email',
      'ali_upload', 'backfill_verified', 'legacy_import'
    )),
  source_message_id uuid references public.messages(id) on delete restrict,
  source_email_subject text
    constraint artifact_versions_source_email_subject_len
    check (source_email_subject is null
      or char_length(source_email_subject) between 1 and 500),
  source_evidence_ref text
    constraint artifact_versions_source_evidence_ref_len
    check (source_evidence_ref is null or (
      char_length(source_evidence_ref) between 1 and 500
      and source_evidence_ref !~* '^https?://'
    )),
  source_verified_by_seat_id text
    references public.seats(id) on delete restrict,
  source_verified_at timestamptz,
  source_part_index integer
    constraint artifact_versions_source_part_index
    check (source_part_index > 0),
  source_part_count integer
    constraint artifact_versions_source_part_count
    check (source_part_count > 0),
  submitted_by_kind text not null
    constraint artifact_versions_submitted_by_kind
    check (submitted_by_kind in (
      'seat', 'ali', 'backfill_verified', 'unknown_legacy'
    )),
  submitted_by_seat_id text
    references public.seats(id) on delete restrict,
  submitted_by_auth_user_id uuid,
  submitted_at timestamptz not null default now(),
  claim_version integer,
  scope_version integer,
  result_summary text not null default ''
    constraint artifact_versions_result_summary_len
    check (char_length(result_summary) <= 2000),
  lifecycle_status text not null default 'pending_review'
    constraint artifact_versions_lifecycle_status
    check (lifecycle_status in (
      'submitted', 'pending_review', 'go', 'no_go',
      'superseded', 'cancelled', 'summary_only'
    )),
  created_at timestamptz not null default now(),
  constraint artifact_versions_family_project_fk
    foreign key (family_id, project_id)
    references public.artifact_families(id, project_id) on delete restrict,
  constraint artifact_versions_family_ref_version_digest_unique
    unique (family_id, artifact_ref, artifact_version, artifact_digest),
  constraint artifact_versions_id_family_project_unique
    unique (id, family_id, project_id),
  constraint artifact_versions_source_parts
    check (
      (source_part_index is null and source_part_count is null)
      or (source_part_index is not null and source_part_count is not null
          and source_part_index <= source_part_count)
    ),
  constraint artifact_versions_content_bundle
    check (
      (content_text is null and content_format is null
        and content_byte_length is null and content_sha256 is null)
      or (content_text is not null and content_format is not null
        and content_byte_length = octet_length(content_text)
        and content_byte_length <= 524288
        and content_sha256 is not null)
    ),
  constraint artifact_versions_attachment_bundle
    check (
      (private_attachment_ref is null and attachment_name is null
        and attachment_mime is null and attachment_size is null
        and attachment_sha256 is null)
      or (private_attachment_ref is not null and attachment_name is not null
        and attachment_mime is not null and attachment_size is not null
        and attachment_sha256 is not null)
    ),
  -- سقف DB الصلب 25MiB، وسقوف النوع الحالية نفسها: صورة 5MiB،
  -- فيديو 20MiB، ملف 10MiB. عدد المرفقات وإجمالي الرسالة يفحصهما
  -- RPC/bridge مستقبلًا لأن صف النسخة الواحد لا يرى بقية الرسالة.
  constraint artifact_versions_attachment_size_mime
    check (
      private_attachment_ref is null
      or (
        attachment_size between 0 and 26214400
        and case
          when attachment_mime in ('image/png', 'image/jpeg')
            then attachment_size <= 5242880
          when attachment_mime in (
              'video/mp4', 'video/webm', 'video/quicktime')
            then attachment_size <= 20971520
          when attachment_mime in (
              'application/pdf', 'text/plain', 'text/markdown',
              'text/csv', 'application/json',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              'application/vnd.openxmlformats-officedocument.presentationml.presentation')
            then attachment_size <= 10485760
          else false
        end
      )
    ),
  -- الأصل المحفوظ مربوط ببصمة الحكم عند kind=content. عند manifest
  -- تبقى بصمة النص/المرفق المعروض منفصلة، وتمنع validate_applied
  -- التطبيق حتى يوجد manifest قانوني محفوظ ومربوط بصرامة مستقبلًا.
  -- للنص، trigger أدناه يعيد حساب hash البايتات المخزنة فعليًا؛ أما
  -- المرفق الخاص فلا تستطيع القاعدة قراءة بايتاته من private ref، لذا
  -- يعيد الجسر حساب بصمته قبل الإدخال وتربط القاعدة البصمات المعلنة.
  constraint artifact_versions_digest_bound_to_original
    check (
      (content_text is null or (
        artifact_digest_kind = 'content'
        and content_sha256 = artifact_digest
      ))
      and (private_attachment_ref is null
        or artifact_digest_kind <> 'content'
        or attachment_sha256 = artifact_digest)
    ),
  constraint artifact_versions_content_state_lifecycle
    check (
      (content_state = 'complete'
        and lifecycle_status <> 'summary_only'
        and (content_text is not null or private_attachment_ref is not null))
      or (content_state = 'summary_only'
        and lifecycle_status = 'summary_only'
        and content_text is null and private_attachment_ref is null)
    ),
  constraint artifact_versions_submitter_identity
    check (
      (submitted_by_kind = 'seat'
        and submitted_by_seat_id is not null
        and submitted_by_seat_id <> 'ali'
        and submitted_by_auth_user_id is null
        and source_kind in (
          'bridge_submit', 'hq_message', 'instinct_email',
          'backfill_verified'))
      or (submitted_by_kind = 'ali'
        and submitted_by_seat_id is null
        and submitted_by_auth_user_id is not null
        and source_kind in ('ali_upload', 'backfill_verified'))
      or (submitted_by_kind = 'backfill_verified'
        and submitted_by_seat_id is null
        and submitted_by_auth_user_id is null
        and source_kind = 'backfill_verified')
      or (submitted_by_kind = 'unknown_legacy'
        and submitted_by_seat_id is null
        and submitted_by_auth_user_id is null
        and source_kind = 'legacy_import'
        and content_state = 'summary_only')
    ),
  constraint artifact_versions_backfill_evidence
    check (
      (source_kind = 'backfill_verified'
        and source_evidence_ref is not null
        and source_verified_by_seat_id is not null
        and source_verified_by_seat_id <> 'ali'
        and source_verified_at is not null
        and (submitted_by_seat_id is null
          or source_verified_by_seat_id <> submitted_by_seat_id))
      or (source_kind <> 'backfill_verified'
        and source_evidence_ref is null
        and source_verified_by_seat_id is null
        and source_verified_at is null)
    ),
  constraint artifact_versions_source_requirements
    check (
      (source_kind <> 'bridge_submit' or task_id is not null)
      and (source_kind <> 'hq_message' or source_message_id is not null)
      and (source_kind <> 'instinct_email'
        or source_email_subject is not null)
    )
);

-- مؤشر المطبق لا يشير إلا لنسخة من العائلة والغرفة نفسيهما.
alter table public.artifact_families
  drop constraint if exists artifact_families_applied_version_fk;
alter table public.artifact_families
  add constraint artifact_families_applied_version_fk
  foreign key (applied_version_id, id, project_id)
  references public.artifact_versions(id, family_id, project_id)
  on delete restrict;

-- ---------- أحكام append-only مرتبطة بالنسخة وبصمتها بعينها ----------
create table if not exists public.artifact_reviews (
  id uuid primary key default gen_random_uuid(),
  artifact_version_id uuid not null
    references public.artifact_versions(id) on delete restrict,
  reviewer_seat_id text not null
    references public.seats(id) on delete restrict,
  decision text not null
    constraint artifact_reviews_decision
    check (decision in ('go', 'no_go')),
  reviewed_ref text not null
    constraint artifact_reviews_ref_len
    check (char_length(reviewed_ref) between 1 and 300),
  reviewed_version text not null
    constraint artifact_reviews_version_len
    check (char_length(reviewed_version) between 1 and 80),
  reviewed_digest text not null
    constraint artifact_reviews_digest_format
    check (reviewed_digest ~ '^sha256:[0-9a-f]{64}$'),
  review_package_id text
    constraint artifact_reviews_package_id_len
    check (review_package_id is null
      or char_length(review_package_id) between 1 and 300),
  review_package_digest text
    constraint artifact_reviews_package_digest_format
    check (review_package_digest is null
      or review_package_digest ~ '^sha256:[0-9a-f]{64}$'),
  source_message_id uuid references public.messages(id) on delete restrict,
  source_evidence_ref text
    constraint artifact_reviews_source_evidence_ref_len
    check (source_evidence_ref is null or (
      char_length(source_evidence_ref) between 1 and 500
      and source_evidence_ref !~* '^https?://'
    )),
  source_kind text not null
    constraint artifact_reviews_source_kind
    check (source_kind in (
      'bridge_review', 'sealed_member_verdict', 'backfill_verified'
    )),
  review_note text not null default ''
    constraint artifact_reviews_note_len
    check (char_length(review_note) <= 4000),
  reviewed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint artifact_reviews_reviewer_not_ali
    check (reviewer_seat_id <> 'ali'),
  constraint artifact_reviews_package_pair
    check (
      (review_package_id is null and review_package_digest is null)
      or (review_package_id is not null
        and review_package_digest is not null)
    ),
  constraint artifact_reviews_source_required
    check (
      source_message_id is not null
      or review_package_id is not null
      or source_evidence_ref is not null
    ),
  constraint artifact_reviews_backfill_evidence
    check (
      source_kind <> 'backfill_verified'
      or source_evidence_ref is not null
    )
);

create index if not exists artifact_families_project_idx
  on public.artifact_families(project_id, updated_at desc);
create index if not exists artifact_versions_room_activity_idx
  on public.artifact_versions(project_id, submitted_at desc, created_at desc);
create index if not exists artifact_versions_family_activity_idx
  on public.artifact_versions(family_id, submitted_at desc, created_at desc);
create index if not exists artifact_reviews_version_time_idx
  on public.artifact_reviews(
    artifact_version_id, reviewed_at desc, created_at desc, id desc);

-- لا تكرار ولا تناقض من نفس المراجع والمصدر على نفس النسخة والبصمة:
-- decision خارج مفتاح التفرد عمدًا، فالمصدر نفسه لا يحمل GO وNO-GO.
-- إعادة مراجعة حقيقية تحتاج مصدرًا/حزمة جديدة، فتبقى صفًا تاريخيًا جديدًا.
-- source_message_id قد يكون null في backfill، لكن قيد المصدر يفرض
-- package أو evidence؛ coalesce يجعل غياب كل مكوّن قيمة ثابتة في المفتاح.
-- drop/recreate لازم عند إعادة تشغيل نسخة أقدم كان فهرسها يشمل decision؛
-- لو بيانات قديمة فيها تناقض من نفس المصدر، تفشل المعاملة بصراحة بدل
-- إخفائه، ويلزم تنظيف/ترحيل يدوي مراجع قبل إعادة المحاولة.
drop index if exists public.artifact_reviews_same_source_unique;
create unique index artifact_reviews_same_source_unique
  on public.artifact_reviews (
    artifact_version_id,
    reviewer_seat_id,
    reviewed_digest,
    coalesce(source_message_id::text, ''),
    coalesce(review_package_id, ''),
    coalesce(source_evidence_ref, '')
  );

-- ---------- مالك وحيد fail-closed بلا إيميل أو UUID ثابت ----------
-- HQ الحالي single-user والتسجيل العام معطل. الدالة تسمح فقط إذا كانت
-- جلسة auth.uid() هي المستخدم الوحيد أصلًا في auth.users. إنشاء مستخدم
-- ثانٍ يغلق القراءة على الجميع بدل تسريبها، حتى يُصمم نموذج أعضاء صريح.
create or replace function public.hq_artifact_is_sole_owner()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and (select count(*) from auth.users) = 1
    and exists (
      select 1 from auth.users
      where id = auth.uid()
    );
$$;

-- Ali لا يُنتحل بمقعد: نسخة submitted_by_kind='ali' يجب أن تحمل UUID
-- المستخدم الوحيد نفسه وقت الإدخال. إذا ظهر مستخدم ثانٍ لاحقًا، تتوقف
-- إدخالات ali_upload الجديدة fail-closed حتى ترقية نموذج الملكية.
create or replace function public.validate_artifact_version_identity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pgcrypto_schema text;
  v_computed_content_sha256 text;
begin
  -- القاعدة نفسها تحسب بصمة النص المخزن، لا تكتفي بتساوي بصمتين معلنتين.
  -- convert_to يأخذ بايتات UTF-8 الدقيقة للنص كما خُزن بعد canonicalization
  -- في الجسر؛ القاعدة لا تطبّع NFC/CRLF/BOM هنا ولا تغيّر النص. قاعدة
  -- البيانات نفسها UTF-8 في Supabase. النص الفارغ له hash معروف ويمر إذا
  -- أعلنه المسلّم صحيحًا. المرفق الخاص خارج هذا الفحص لأن القاعدة لا تقرأ
  -- بايتاته؛ الجسر يعيد حسابه قبل الإدخال والقيد يربط بصماته المعلنة.
  if new.content_text is not null then
    select n.nspname into v_pgcrypto_schema
    from pg_catalog.pg_extension e
    join pg_catalog.pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgcrypto';
    if v_pgcrypto_schema is not null then
      execute format(
        'select ''sha256:'' || pg_catalog.encode(%I.digest($1, ''sha256''), ''hex'')',
        v_pgcrypto_schema
      )
      into v_computed_content_sha256
      using pg_catalog.convert_to(new.content_text, 'UTF8');
    else
      v_computed_content_sha256 := 'sha256:' || pg_catalog.encode(
        pg_catalog.sha256(pg_catalog.convert_to(new.content_text, 'UTF8')),
        'hex'
      );
    end if;
    if new.content_sha256 is distinct from v_computed_content_sha256
       or new.artifact_digest is distinct from v_computed_content_sha256 then
      raise exception 'artifact_content_digest_mismatch';
    end if;
  end if;
  -- لا lifecycle=go/no_go عند الإدخال من ادعاء المسلّم؛ الحكم المسجل
  -- وحده يحرّكها عبر sync. superseded/cancelled التاريخيتان للbackfill
  -- الموثق فقط، وsummary_only مقيدة أصلًا بقيد الجدول.
  if new.content_state = 'complete'
     and new.lifecycle_status not in ('submitted', 'pending_review')
     and not (
       new.source_kind = 'backfill_verified'
       and new.lifecycle_status in ('superseded', 'cancelled')
     ) then
    raise exception 'artifact_version_initial_lifecycle_forbidden';
  end if;
  if new.submitted_by_kind = 'ali' and not (
    (select count(*) from auth.users) = 1
    and exists (
      select 1 from auth.users
      where id = new.submitted_by_auth_user_id
    )
  ) then
    raise exception 'artifact_ali_submitter_not_sole_owner';
  end if;
  return new;
end;
$$;

drop trigger if exists artifact_versions_validate_identity
  on public.artifact_versions;
create trigger artifact_versions_validate_identity
before insert on public.artifact_versions
for each row execute function public.validate_artifact_version_identity();

-- الحكم يجب أن يطابق النسخة حرفيًا، والمراجع مستقل عن المسلّم ومتحقق
-- backfill. قفل العائلة ثم النسخة يرتب الأحكام المتزامنة بنفس ترتيب apply.
create or replace function public.validate_artifact_review()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_family_id uuid;
  v_version public.artifact_versions%rowtype;
begin
  select family_id into v_family_id
  from public.artifact_versions
  where id = new.artifact_version_id;
  if not found then
    raise exception 'artifact_version_not_found';
  end if;

  perform 1
  from public.artifact_families
  where id = v_family_id
  for update;

  select * into v_version
  from public.artifact_versions
  where id = new.artifact_version_id
  for update;
  if not found then
    raise exception 'artifact_version_not_found';
  end if;

  -- هامش خمس دقائق لاختلاف ساعة مصدر الحكم فقط. backfill التاريخي يمر،
  -- لكن حكمًا مؤرخًا في المستقبل البعيد لا يستطيع خطف ترتيب الأحدث.
  if new.reviewed_at > pg_catalog.now() + interval '5 minutes' then
    raise exception 'artifact_review_reviewed_at_future';
  end if;
  if new.reviewed_ref <> v_version.artifact_ref
     or new.reviewed_version <> v_version.artifact_version
     or new.reviewed_digest <> v_version.artifact_digest then
    raise exception 'artifact_review_mismatch';
  end if;
  if new.decision = 'go'
     and v_version.submitted_by_kind = 'unknown_legacy' then
    raise exception 'artifact_review_unknown_submitter';
  end if;
  if new.decision = 'go'
     and v_version.content_state <> 'complete' then
    raise exception 'artifact_review_summary_only_go';
  end if;
  if v_version.submitted_by_seat_id is not null
     and new.reviewer_seat_id = v_version.submitted_by_seat_id then
    raise exception 'artifact_reviewer_is_submitter';
  end if;
  if v_version.source_kind = 'backfill_verified' and (
    v_version.source_evidence_ref is null
    or v_version.source_verified_by_seat_id is null
    or v_version.source_verified_at is null
  ) then
    raise exception 'artifact_backfill_evidence_missing';
  end if;
  if v_version.source_verified_by_seat_id is not null
     and new.reviewer_seat_id = v_version.source_verified_by_seat_id then
    raise exception 'artifact_reviewer_is_backfill_verifier';
  end if;
  return new;
end;
$$;

drop trigger if exists artifact_reviews_validate on public.artifact_reviews;
create trigger artifact_reviews_validate
before insert on public.artifact_reviews
for each row execute function public.validate_artifact_review();

-- أحدث حكم فقط يحرّك الحالة، بترتيب حتمي (reviewed_at, created_at, id).
-- NO-GO قديم مستورد بعد GO أحدث يُحفظ تاريخيًا بلا قلب lifecycle/applied.
-- NO-GO الأحدث على المطبقة يزيل المؤشر؛ GO وحده لا يطبق تلقائيًا؛
-- superseded/cancelled/summary_only لا تُبعث بحكم لاحق. خصوصًا
-- superseded نهائية: GO جديد عليها لا يعيد lifecycle إلى go ولا يجعلها
-- قابلة للتطبيق؛ يلزم تسليم نسخة/إصدار جديد بدل إحياء الصف المستبدل.
create or replace function public.sync_artifact_review_state()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_family_id uuid;
  v_lifecycle text;
  v_latest_id uuid;
begin
  select family_id, lifecycle_status
    into v_family_id, v_lifecycle
  from public.artifact_versions
  where id = new.artifact_version_id;

  select id into v_latest_id
  from public.artifact_reviews
  where artifact_version_id = new.artifact_version_id
  order by reviewed_at desc, created_at desc, id desc
  limit 1;

  if v_latest_id is distinct from new.id then
    return new;
  end if;

  if v_lifecycle not in ('superseded', 'cancelled', 'summary_only') then
    update public.artifact_versions
    set lifecycle_status = new.decision
    where id = new.artifact_version_id;
  end if;

  if new.decision = 'no_go' then
    update public.artifact_families
    set applied_version_id = null, updated_at = now()
    where id = v_family_id and applied_version_id = new.artifact_version_id;
  end if;
  return new;
end;
$$;

drop trigger if exists artifact_reviews_sync_state on public.artifact_reviews;
create trigger artifact_reviews_sync_state
after insert on public.artifact_reviews
for each row execute function public.sync_artifact_review_state();

-- مؤشر applied لا يقبل إلا أصلًا كاملًا kind=content بصمته المحفوظة هي
-- بصمة الحكم، وهوية مسلّم صريحة، وأحدث حكم GO مستقل ومطابق حرفيًا.
-- manifest-only مرفوض للتطبيق حتى يُحفظ manifest قانوني ويُربط بصرامة.
create or replace function public.validate_applied_artifact_version()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_version public.artifact_versions%rowtype;
  v_latest_decision text;
  v_latest_reviewer text;
begin
  if new.applied_version_id is null then
    return new;
  end if;
  select * into v_version
  from public.artifact_versions
  where id = new.applied_version_id
    and family_id = new.id
    and project_id = new.project_id;
  if not found then
    raise exception 'applied_artifact_wrong_family_or_room';
  end if;
  if v_version.content_state <> 'complete'
     or v_version.lifecycle_status <> 'go'
     or v_version.artifact_digest_kind <> 'content'
     or v_version.submitted_by_kind = 'unknown_legacy'
     or not (
       (v_version.content_text is not null
         and v_version.content_sha256 = v_version.artifact_digest)
       or (v_version.private_attachment_ref is not null
         and v_version.attachment_sha256 = v_version.artifact_digest)
     ) then
    raise exception 'applied_artifact_ineligible_original_or_identity';
  end if;
  if v_version.source_kind = 'backfill_verified' and (
    v_version.source_evidence_ref is null
    or v_version.source_verified_by_seat_id is null
    or v_version.source_verified_at is null
  ) then
    raise exception 'applied_artifact_backfill_evidence_missing';
  end if;

  select decision, reviewer_seat_id
    into v_latest_decision, v_latest_reviewer
  from public.artifact_reviews
  where artifact_version_id = v_version.id
    and reviewed_ref = v_version.artifact_ref
    and reviewed_version = v_version.artifact_version
    and reviewed_digest = v_version.artifact_digest
  order by reviewed_at desc, created_at desc, id desc
  limit 1;

  if v_latest_decision is distinct from 'go' then
    raise exception 'applied_artifact_without_matching_go';
  end if;
  if v_latest_reviewer = v_version.submitted_by_seat_id
     or v_latest_reviewer = v_version.source_verified_by_seat_id then
    raise exception 'applied_artifact_reviewer_not_independent';
  end if;
  return new;
end;
$$;

drop trigger if exists artifact_families_validate_applied
  on public.artifact_families;
create trigger artifact_families_validate_applied
before insert or update of applied_version_id, project_id
on public.artifact_families
for each row execute function public.validate_applied_artifact_version();

-- ---------- append-only فعلي وحد ثقة المسار الداخلي ----------
-- دوال guard ليست security definer عمدًا: direct update من service_role
-- يرى current_user='service_role' فيُرفض، بينما sync/apply security
-- definer بمالك الجداول نفسه يرى current_user=مالك الجدول فيمر فقط
-- لتغيير lifecycle/applied المسموح. bridge العادي لا يستطيع تزوير
-- current_user عبر API. مالك DB الإداري وحده يستطيع تعطيل triggers،
-- لذلك هذا append-only تشغيلي لا توقيع تشفيري مستقل عن مالك القاعدة.
create or replace function public.guard_artifact_reviews_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'artifact_reviews_append_only';
end;
$$;

drop trigger if exists artifact_reviews_no_update
  on public.artifact_reviews;
create trigger artifact_reviews_no_update
before update on public.artifact_reviews
for each row execute function public.guard_artifact_reviews_append_only();
drop trigger if exists artifact_reviews_no_delete
  on public.artifact_reviews;
create trigger artifact_reviews_no_delete
  before delete on public.artifact_reviews
  for each row execute function public.guard_artifact_reviews_append_only();

create or replace function public.guard_artifact_versions_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_owner text;
begin
  if tg_op = 'DELETE' then
    raise exception 'artifact_versions_append_only';
  end if;
  if (to_jsonb(old) - 'lifecycle_status')
       is distinct from (to_jsonb(new) - 'lifecycle_status') then
    raise exception 'artifact_versions_immutable_fields';
  end if;
  if new.lifecycle_status is distinct from old.lifecycle_status then
    select pg_catalog.pg_get_userbyid(relowner) into v_owner
    from pg_catalog.pg_class
    where oid = tg_relid;
    if current_user is distinct from v_owner then
      raise exception 'artifact_versions_lifecycle_internal_only';
    end if;
    if old.lifecycle_status in ('superseded', 'cancelled', 'summary_only')
       or (old.lifecycle_status = 'go'
         and new.lifecycle_status not in ('no_go', 'superseded', 'cancelled'))
       or (old.lifecycle_status = 'no_go'
         and new.lifecycle_status not in ('go', 'superseded', 'cancelled'))
       or (old.lifecycle_status in ('submitted', 'pending_review')
         and new.lifecycle_status not in (
           'go', 'no_go', 'superseded', 'cancelled')) then
      raise exception 'artifact_versions_lifecycle_transition_forbidden';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists artifact_versions_no_update
  on public.artifact_versions;
create trigger artifact_versions_no_update
before update on public.artifact_versions
for each row execute function public.guard_artifact_versions_append_only();
drop trigger if exists artifact_versions_no_delete
  on public.artifact_versions;
create trigger artifact_versions_no_delete
  before delete on public.artifact_versions
  for each row execute function public.guard_artifact_versions_append_only();

create or replace function public.guard_artifact_families_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_owner text;
begin
  if tg_op = 'DELETE' then
    raise exception 'artifact_families_append_only';
  end if;
  if (to_jsonb(old) - 'applied_version_id' - 'updated_at')
       is distinct from
     (to_jsonb(new) - 'applied_version_id' - 'updated_at') then
    raise exception 'artifact_families_immutable_fields';
  end if;
  if new.applied_version_id is distinct from old.applied_version_id
     or new.updated_at is distinct from old.updated_at then
    select pg_catalog.pg_get_userbyid(relowner) into v_owner
    from pg_catalog.pg_class
    where oid = tg_relid;
    if current_user is distinct from v_owner then
      raise exception 'artifact_families_applied_internal_only';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists artifact_families_no_update
  on public.artifact_families;
create trigger artifact_families_no_update
before update on public.artifact_families
for each row execute function public.guard_artifact_families_append_only();
drop trigger if exists artifact_families_no_delete
  on public.artifact_families;
create trigger artifact_families_no_delete
  before delete on public.artifact_families
  for each row execute function public.guard_artifact_families_append_only();

-- superseded لا تُعاد تطبيقها حتى لو وصلها GO أحدث؛ apply يرفض أي
-- lifecycle غير go، وsync لا يبعثها. الطريق الوحيد نسخة/إصدار جديد.
-- الاستبدال الذري بترتيب مقصود داخل transaction واحدة:
-- 1) قفل العائلة، 2) رفض أي نسخة ليست lifecycle=go أصلًا،
-- 3) نقل المؤشر فيتحقق trigger الأهلية/أحدث GO، 4) تعليم السابقة
-- superseded. فشل أي خطوة يلغي الكل ويبقي المؤشر القديم.
create or replace function public.apply_artifact_version(
  p_family_id uuid,
  p_version_id uuid
)
returns public.artifact_families
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_family public.artifact_families%rowtype;
  v_old_version_id uuid;
  v_lifecycle text;
begin
  select * into v_family
  from public.artifact_families
  where id = p_family_id
  for update;
  if not found then
    raise exception 'artifact_family_not_found';
  end if;

  select lifecycle_status into v_lifecycle
  from public.artifact_versions
  where id = p_version_id
    and family_id = p_family_id
    and project_id = v_family.project_id
  for update;
  if not found then
    raise exception 'applied_artifact_wrong_family_or_room';
  end if;
  if v_lifecycle <> 'go' then
    raise exception 'applied_artifact_not_go';
  end if;

  v_old_version_id := v_family.applied_version_id;
  update public.artifact_families
  set applied_version_id = p_version_id, updated_at = now()
  where id = p_family_id
  returning * into v_family;

  if v_old_version_id is not null and v_old_version_id <> p_version_id then
    update public.artifact_versions
    set lifecycle_status = 'superseded'
    where id = v_old_version_id
      and lifecycle_status not in ('cancelled', 'summary_only');
  end if;
  return v_family;
end;
$$;

-- محتوى النسخة لا يخرج في select القوائم: RPC مالك وحيد فقط تعيد النص
-- أو مرجع المرفق الخاص لنسخة واحدة عند فتح العارض. لا رابط عام/موقع هنا.
create or replace function public.get_artifact_version_content(
  p_version_id uuid
)
returns table (
  content_text text,
  content_format text,
  content_sha256 text,
  private_attachment_ref text,
  attachment_name text,
  attachment_mime text,
  attachment_size bigint,
  attachment_sha256 text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.hq_artifact_is_sole_owner() then
    return;
  end if;
  return query
  select v.content_text, v.content_format, v.content_sha256,
         v.private_attachment_ref, v.attachment_name, v.attachment_mime,
         v.attachment_size, v.attachment_sha256
  from public.artifact_versions v
  where v.id = p_version_id;
end;
$$;

-- ---------- RLS وgrants: anon صفر، غير المالك صفر، كتابة متصفح صفر ----------
alter table public.artifact_families enable row level security;
alter table public.artifact_versions enable row level security;
alter table public.artifact_reviews enable row level security;

drop policy if exists artifact_families_authenticated_select
  on public.artifact_families;
drop policy if exists artifact_families_sole_owner_select
  on public.artifact_families;
create policy artifact_families_sole_owner_select
  on public.artifact_families for select to authenticated
  using (public.hq_artifact_is_sole_owner());

drop policy if exists artifact_versions_authenticated_select
  on public.artifact_versions;
drop policy if exists artifact_versions_sole_owner_select
  on public.artifact_versions;
create policy artifact_versions_sole_owner_select
  on public.artifact_versions for select to authenticated
  using (public.hq_artifact_is_sole_owner());

drop policy if exists artifact_reviews_authenticated_select
  on public.artifact_reviews;
drop policy if exists artifact_reviews_sole_owner_select
  on public.artifact_reviews;
create policy artifact_reviews_sole_owner_select
  on public.artifact_reviews for select to authenticated
  using (public.hq_artifact_is_sole_owner());

revoke all on public.artifact_families
  from public, anon, authenticated, service_role;
revoke all on public.artifact_versions
  from public, anon, authenticated, service_role;
revoke all on public.artifact_reviews
  from public, anon, authenticated, service_role;

-- authenticated يقرأ أعمدة قائمة آمنة فقط وبشرط sole-owner RLS.
-- content_text وprivate_attachment_ref وsource_email_subject و
-- source_evidence_ref وsubmitted_by_auth_user_id خارج grant القوائم؛
-- المحتوى عبر get_artifact_version_content لنسخة واحدة. لذلك select *
-- من المتصفح يفشل عمدًا ويجب على store تسمية أعمدة القائمة صراحة.
grant select (
  id, project_id, family_key, display_title, applied_version_id,
  created_at, updated_at
) on public.artifact_families to authenticated;
grant select (
  id, family_id, project_id, task_id, artifact_ref, artifact_version,
  artifact_digest, artifact_digest_kind, content_state, content_format,
  content_byte_length, content_sha256, attachment_name, attachment_mime,
  attachment_size, attachment_sha256, source_kind, source_message_id,
  source_verified_by_seat_id, source_verified_at, source_part_index,
  source_part_count, submitted_by_kind, submitted_by_seat_id,
  submitted_at, claim_version, scope_version, result_summary,
  lifecycle_status, created_at
) on public.artifact_versions to authenticated;
grant select (
  id, artifact_version_id, reviewer_seat_id, decision, reviewed_ref,
  reviewed_version, reviewed_digest, review_package_id,
  review_package_digest, source_message_id, source_kind, reviewed_at,
  created_at
) on public.artifact_reviews to authenticated;

-- bridge service_role ينشئ ويقرأ فقط. لا update/delete مباشر على أي
-- جدول؛ lifecycle/applied عبر sync/apply security definer وحدهما.
grant select, insert on public.artifact_families to service_role;
grant select, insert on public.artifact_versions to service_role;
grant select, insert on public.artifact_reviews to service_role;
revoke update, delete, truncate, references, trigger
  on public.artifact_families from public, anon, authenticated, service_role;
revoke update, delete, truncate, references, trigger
  on public.artifact_versions from public, anon, authenticated, service_role;
revoke update, delete, truncate, references, trigger
  on public.artifact_reviews from public, anon, authenticated, service_role;

revoke all on function public.hq_artifact_is_sole_owner()
  from public, anon, authenticated, service_role;
grant execute on function public.hq_artifact_is_sole_owner()
  to authenticated;

revoke all on function public.get_artifact_version_content(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.get_artifact_version_content(uuid)
  to authenticated;

revoke all on function public.apply_artifact_version(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.apply_artifact_version(uuid, uuid)
  to service_role;

revoke all on function public.validate_artifact_version_identity()
  from public, anon, authenticated, service_role;
revoke all on function public.validate_artifact_review()
  from public, anon, authenticated, service_role;
revoke all on function public.sync_artifact_review_state()
  from public, anon, authenticated, service_role;
revoke all on function public.validate_applied_artifact_version()
  from public, anon, authenticated, service_role;
revoke all on function public.guard_artifact_reviews_append_only()
  from public, anon, authenticated, service_role;
revoke all on function public.guard_artifact_versions_append_only()
  from public, anon, authenticated, service_role;
revoke all on function public.guard_artifact_families_append_only()
  from public, anon, authenticated, service_role;

commit;

-- Backfill لاحق فقط وبشروط التصميم: مصفوفة v3 بعد ختم Gemini وتسجيل حكمه،
-- قائمة الإيميل v1 بعد استيراد مرفقها القانوني وحكم مسجل، اختبارات v5
-- بعد تسجيل GO Instinct ١ النصي على بصمتها (والمسار الحي NO-GO حتى التنفيذ)،
-- ومواصفة Antigravity v2 بعد إعادة تسليم كاملة ومراجعة مستقلة.
-- نهاية مقترح v16: لا تشغيل ولا backfill ولا اعتماد مطبق من هذا الملف وحده.
