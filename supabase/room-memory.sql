-- ذاكرة الغرفة الموثقة — مقر فريق AI
-- ===================================
-- كل غرفة لها ذاكرة دائمة من عناصر قصيرة: قرار / حقيقة / سؤال مفتوح.
-- الأعضاء (أو ملخص الجلسة) يقترحون عناصر بحالة proposed، وAli وحده
-- يعتمد أو يرفض من تبويب «ذاكرة الغرفة» في المقر. المعتمد فقط هو ما
-- يدخل سياق كل عضو عند صحوته، فلا تتكرر قرارات قديمة ولا تُناقض.
-- كل عنصر مرتبط برسالة مصدره إن وجدت، حتى يبقى قابلًا للتتبع والحذف.
--
-- يُلصق مرة واحدة في SQL Editor داخل مشروع ai-team-hq وحده.
-- آمن لإعادة التشغيل: if not exists وdrop policy if exists.
-- وفي آخر الملف: إلغاء الملخص التلقائي عند انتهاء جلسة الأعضاء
-- (قرار Ali 2026-12-24) — التقرير بعدها يدوي بزر في المقر.
-- لا أسرار هنا، ولا علاقة لهذا الجدول بمشروع رادار المنح.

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

-- ---------- إلغاء الملخص التلقائي عند انتهاء جلسة الأعضاء ----------
-- قرار Ali (2026-12-24): لا ملخص تلقائي أبدًا. الدالة البديلة مطابقة
-- للحية حرفيًا إلا حذف إدخال رسالة [طلب ملخص جلسة أعضاء] وتسليمها؛
-- الجلسة تنتهي بصمت، والتقرير يُطلب يدويًا بزر «طلب تقرير عن
-- المحادثة السابقة» في المقر. النص المقروء في supabase/agent-routing.sql.
-- مضمّنة هنا مشفرة مع فحص بصمة لأن إدخال الدالة مقطعة في لوحة
-- Supabase بدّل حروفًا مرتين قبل كده: لو أي حرف اتبدل، التنفيذ يقف
-- ولا يطبق شيئًا. آمن لإعادة التشغيل (create or replace).
do $fix$
declare
  src text := convert_from(decode($b64$
Y3JlYXRlIG9yIHJlcGxhY2UgZnVuY3Rpb24gcHVibGljLmNyZWF0ZV9tZXNzYWdlX2RlbGl2ZXJp
ZXMoKQpyZXR1cm5zIHRyaWdnZXIKbGFuZ3VhZ2UgcGxwZ3NxbApzZWN1cml0eSBkZWZpbmVyCnNl
dCBzZWFyY2hfcGF0aCA9IHB1YmxpYwphcyAkJApkZWNsYXJlCiAgdl9zZXNzaW9uIHV1aWQ7CiAg
dl9zdGF0dXMgdGV4dDsKICB2X3JlY2lwaWVudHMgdGV4dFtdOwpiZWdpbgogIC0tINix2LPYp9mE
2KkgQWxpOiDYqtiz2YTZitmFINmE2YPZhCDZhdiz2KrZhNmFINmD2YXYpyDZg9in2YbYjCDYqNmE
2Kcg2KzZhNiz2Kkg2KPYudi22KfYoS4KICBpZiBuZXcuc2VuZGVyX3R5cGUgPSAnYWxpJyB0aGVu
CiAgICBpbnNlcnQgaW50byBwdWJsaWMubWVzc2FnZV9kZWxpdmVyaWVzIChtZXNzYWdlX2lkLCBz
ZWF0X2lkLCBzdGF0dXMsIGFkYXB0ZXIsIGV4Y2hhbmdlX25vKQogICAgc2VsZWN0IG5ldy5pZCwg
cy5pZCwKICAgICAgY2FzZSB3aGVuIHMuY29ubmVjdGlvbl9zdGF0dXMgPSAnY29ubmVjdGVkJyB0
aGVuICdwZW5kaW5nJyBlbHNlICd1bmNvbm5lY3RlZCcgZW5kLAogICAgICBjYXNlCiAgICAgICAg
d2hlbiBzLmNvbm5lY3Rpb25fc3RhdHVzIDw+ICdjb25uZWN0ZWQnIHRoZW4gJ25vbmUnCiAgICAg
ICAgd2hlbiBzLmlkID0gJ211c2UnIHRoZW4gJ211c2UtYnJpZGdlJwogICAgICAgIHdoZW4gcy5p
ZCA9ICdnZW1pbmknIHRoZW4gJ2dlbWluaS1hcGknCiAgICAgICAgd2hlbiBzLm1ldGhvZCA9ICdj
aGF0JyB0aGVuICdtdXNlLWJyaWRnZScKICAgICAgICB3aGVuIHMubWV0aG9kID0gJ2FwaScgdGhl
biAnYXBpJwogICAgICAgIHdoZW4gcy5tZXRob2QgPSAnZW1haWwnIHRoZW4gJ2VtYWlsJwogICAg
ICAgIHdoZW4gcy5tZXRob2QgPSAnZmlsZXMnIHRoZW4gJ2ZpbGUtYnJpZGdlJwogICAgICAgIGVs
c2UgJ2Jyb3dzZXItcmVsYXknCiAgICAgIGVuZCwgMAogICAgZnJvbSAoc2VsZWN0IGRpc3RpbmN0
IHVubmVzdChuZXcucmVjaXBpZW50cykgYXMgcmVjaXBpZW50X2lkKSByCiAgICBqb2luIHB1Ymxp
Yy5zZWF0cyBzIG9uIHMuaWQgPSByLnJlY2lwaWVudF9pZAogICAgb24gY29uZmxpY3QgKG1lc3Nh
Z2VfaWQsIHNlYXRfaWQpIGRvIG5vdGhpbmc7CiAgICByZXR1cm4gbmV3OwogIGVuZCBpZjsKCiAg
aWYgbmV3LnNlbmRlcl90eXBlIDw+ICdhZ2VudCcgdGhlbgogICAgcmV0dXJuIG5ldzsKICBlbmQg
aWY7CiAgLS0g2LHYryDYp9mE2YXZhNiu2LUg2YbZgdiz2Ycg2YTYpyDZitmB2KrYrSDYrNmE2LPY
qSDZiNmE2Kcg2YrZiNmE2ZHYryDYqtiz2YTZitmF2KfYqi4KICBpZiBuZXcuYm9keSBsaWtlICfZ
hdmE2K7YtSDYp9mE2YXYrdin2K/Yq9ipOiUnIHRoZW4KICAgIHJldHVybiBuZXc7CiAgZW5kIGlm
OwoKICBzZWxlY3QgY29hbGVzY2UoYXJyYXlfYWdnKGRpc3RpbmN0IHIpLCAne30nKSBpbnRvIHZf
cmVjaXBpZW50cwogIGZyb20gdW5uZXN0KG5ldy5yZWNpcGllbnRzKSBhcyByCiAgd2hlcmUgciBp
cyBkaXN0aW5jdCBmcm9tIG5ldy5zZW5kZXJfc2VhdF9pZDsKCiAgdl9zZXNzaW9uIDo9IG5ldy5h
Z2VudF9zZXNzaW9uX2lkOwogIGlmIHZfc2Vzc2lvbiBpcyBudWxsIGFuZCBjb2FsZXNjZShhcnJh
eV9sZW5ndGgodl9yZWNpcGllbnRzLCAxKSwgMCkgPiAwIHRoZW4KICAgIHNlbGVjdCBpZCBpbnRv
IHZfc2Vzc2lvbiBmcm9tIHB1YmxpYy5hZ2VudF9zZXNzaW9ucwogICAgd2hlcmUgcHJvamVjdF9p
ZCA9IG5ldy5wcm9qZWN0X2lkIGFuZCBzdGF0dXMgPSAnYWN0aXZlJwogICAgb3JkZXIgYnkgY3Jl
YXRlZF9hdCBkZXNjIGxpbWl0IDE7CiAgICBpZiB2X3Nlc3Npb24gaXMgbnVsbCB0aGVuCiAgICAg
IGluc2VydCBpbnRvIHB1YmxpYy5hZ2VudF9zZXNzaW9ucyAocHJvamVjdF9pZCwgZXhjaGFuZ2Vf
Y291bnQpCiAgICAgIHZhbHVlcyAobmV3LnByb2plY3RfaWQsIG5ldy5hZ2VudF9leGNoYW5nZSkK
ICAgICAgcmV0dXJuaW5nIGlkIGludG8gdl9zZXNzaW9uOwogICAgZW5kIGlmOwogIGVuZCBpZjsK
ICBpZiB2X3Nlc3Npb24gaXMgbnVsbCB0aGVuCiAgICByZXR1cm4gbmV3OwogIGVuZCBpZjsKCiAg
c2VsZWN0IHN0YXR1cyBpbnRvIHZfc3RhdHVzIGZyb20gcHVibGljLmFnZW50X3Nlc3Npb25zIHdo
ZXJlIGlkID0gdl9zZXNzaW9uOwogIHVwZGF0ZSBwdWJsaWMuYWdlbnRfc2Vzc2lvbnMKICBzZXQg
ZXhjaGFuZ2VfY291bnQgPSBncmVhdGVzdChleGNoYW5nZV9jb3VudCwgbmV3LmFnZW50X2V4Y2hh
bmdlKQogIHdoZXJlIGlkID0gdl9zZXNzaW9uOwoKICAtLSDYp9mG2KrZh9in2KEg2KfZhNis2YTY
s9ipOiDYqNmE2LrYqiAxMiDYsdiv2YvYp9iMINij2Ygg2LHYryDYqNmE2Kcg2YXZhti02YYg2KjY
udivINiq2KjYp9iv2YTZitmGINi52YTZiQogIC0tINin2YTYo9mC2YTYjCDYo9mIINij2YjZgtmB
2YfYpyBBbGkuINin2YTYrNmE2LPYqSDYqtmG2KrZh9mKINio2LXZhdiqOiDZhNinINmF2YTYrti1
INiq2YTZgtin2KbZiiDZiNmE2KcKICAtLSDYsdiz2KfZhNipINmG2LjYp9mFINmI2YTYpyDYqtiz
2YTZitmF2KfYqiDYo9i52LbYp9ihINio2LnYr9mH2KcgKNmC2LHYp9ixIEFsaSAyMDI2LTEyLTI0
2JsKICAtLSDYp9mE2KrZgtix2YrYsSDYudmGINin2YTZhdit2KfYr9ir2Kkg2YrZj9i32YTYqCDZ
itiv2YjZitmL2Kcg2KjYstixIMKr2LfZhNioINiq2YLYsdmK2LHCuykuCiAgaWYgdl9zdGF0dXMg
PSAnc3RvcHBlZCcKICAgICBvciBuZXcuYWdlbnRfZXhjaGFuZ2UgPj0gMTIKICAgICBvciAoY29h
bGVzY2UoYXJyYXlfbGVuZ3RoKHZfcmVjaXBpZW50cywgMSksIDApID0gMCBhbmQgbmV3LmFnZW50
X2V4Y2hhbmdlID49IDIpIHRoZW4KICAgIHVwZGF0ZSBwdWJsaWMuYWdlbnRfc2Vzc2lvbnMKICAg
IHNldCBzdGF0dXMgPSAnZW5kZWQnLCBlbmRlZF9hdCA9IG5vdygpCiAgICB3aGVyZSBpZCA9IHZf
c2Vzc2lvbiBhbmQgc3RhdHVzIGluICgnYWN0aXZlJywnc3RvcHBlZCcpOwogICAgcmV0dXJuIG5l
dzsKICBlbmQgaWY7CgogIGlmIHZfc3RhdHVzIDw+ICdhY3RpdmUnIHRoZW4KICAgIHJldHVybiBu
ZXc7CiAgZW5kIGlmOwoKICBpbnNlcnQgaW50byBwdWJsaWMubWVzc2FnZV9kZWxpdmVyaWVzCiAg
ICAobWVzc2FnZV9pZCwgc2VhdF9pZCwgc3RhdHVzLCBhZGFwdGVyLCBhZ2VudF9zZXNzaW9uX2lk
LCBleGNoYW5nZV9ubykKICBzZWxlY3QgbmV3LmlkLCBzLmlkLAogICAgY2FzZSB3aGVuIHMuY29u
bmVjdGlvbl9zdGF0dXMgPSAnY29ubmVjdGVkJyB0aGVuICdwZW5kaW5nJyBlbHNlICd1bmNvbm5l
Y3RlZCcgZW5kLAogICAgY2FzZQogICAgICB3aGVuIHMuY29ubmVjdGlvbl9zdGF0dXMgPD4gJ2Nv
bm5lY3RlZCcgdGhlbiAnbm9uZScKICAgICAgd2hlbiBzLmlkID0gJ211c2UnIHRoZW4gJ211c2Ut
YnJpZGdlJwogICAgICB3aGVuIHMuaWQgPSAnZ2VtaW5pJyB0aGVuICdnZW1pbmktYXBpJwogICAg
ICB3aGVuIHMubWV0aG9kID0gJ2NoYXQnIHRoZW4gJ211c2UtYnJpZGdlJwogICAgICB3aGVuIHMu
bWV0aG9kID0gJ2FwaScgdGhlbiAnYXBpJwogICAgICB3aGVuIHMubWV0aG9kID0gJ2VtYWlsJyB0
aGVuICdlbWFpbCcKICAgICAgd2hlbiBzLm1ldGhvZCA9ICdmaWxlcycgdGhlbiAnZmlsZS1icmlk
Z2UnCiAgICAgIGVsc2UgJ2Jyb3dzZXItcmVsYXknCiAgICBlbmQsIHZfc2Vzc2lvbiwgbmV3LmFn
ZW50X2V4Y2hhbmdlCiAgZnJvbSB1bm5lc3Qodl9yZWNpcGllbnRzKSBhcyByKHJlY2lwaWVudF9p
ZCkKICBqb2luIHB1YmxpYy5zZWF0cyBzIG9uIHMuaWQgPSByLnJlY2lwaWVudF9pZAogIG9uIGNv
bmZsaWN0IChtZXNzYWdlX2lkLCBzZWF0X2lkKSBkbyBub3RoaW5nOwogIHJldHVybiBuZXc7CmVu
ZDsKJCQ7CnJldm9rZSBleGVjdXRlIG9uIGZ1bmN0aW9uIHB1YmxpYy5jcmVhdGVfbWVzc2FnZV9k
ZWxpdmVyaWVzKCkgZnJvbSBwdWJsaWMsIGFub24sIGF1dGhlbnRpY2F0ZWQ7Cg==
$b64$, 'base64'), 'UTF8');
begin
  if md5(src) <> '9f0eaae45d73c779c7fef85136a3a8fa' then
    raise exception 'بصمة دالة التسليم لا تطابق: توقف، لم يُطبق شيء. أعد لصق الملف كاملًا.';
  end if;
  execute src;
end;
$fix$;
