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
