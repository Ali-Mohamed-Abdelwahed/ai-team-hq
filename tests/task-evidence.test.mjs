import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

function loadEvidence() {
  const context = { console, Intl, Date, module: { exports: {} } };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(readFileSync("task-evidence.js", "utf8"), context, {
    filename: "task-evidence.js",
  });
  return context.module.exports;
}

const evidence = loadEvidence();
const TASK_ID = "36aff8bc-f30c-4c9e-81a6-ab13302fcc27";

function sampleEvents() {
  // غير مرتبة عمدًا: الحزمة لازم ترتبها بوقت الخادم كما في القاعدة.
  return [
    {
      id: "ev-3", task_id: TASK_ID, attempted_task_id: TASK_ID,
      project_id: "general", actor_seat_id: "instinct-2",
      actor_label: "Instinct ٢", action: "review", outcome: "rejected",
      error_code: "reviewer_mismatch", decision: "go",
      scope_version: 1, claim_version: 1,
      artifact_ref: "hq-acceptance:task-approval", artifact_version: "v1",
      summary: "مراجعة مهمة رُفضت بالكود reviewer_mismatch.",
      occurred_at: "2026-12-24T18:00:03.000Z",
    },
    {
      id: "ev-1", task_id: TASK_ID, attempted_task_id: TASK_ID,
      project_id: "general", actor_seat_id: "muse", actor_label: "Muse",
      action: "claim", outcome: "rejected",
      error_code: "task_not_approved", decision: "",
      scope_version: 1, claim_version: 0, artifact_ref: "", artifact_version: "",
      summary: "استلام مهمة رُفضت بالكود task_not_approved.",
      occurred_at: "2026-12-24T18:00:01.000Z",
    },
    {
      id: "ev-2", task_id: TASK_ID, attempted_task_id: TASK_ID,
      project_id: "general", actor_seat_id: "muse", actor_label: "Muse",
      action: "submit", outcome: "success", error_code: "", decision: "",
      scope_version: 1, claim_version: 1,
      artifact_ref: "hq-acceptance:task-approval", artifact_version: "v1",
      summary: "تسليم نتيجة مهمة نجحت بمرجع ونسخة artifact المسجلين في الحدث.",
      occurred_at: "2026-12-24T18:00:02.000Z",
    },
    {
      id: "ev-other", task_id: "other-task", attempted_task_id: "other-task",
      project_id: "general", actor_seat_id: "muse", actor_label: "Muse",
      action: "claim", outcome: "success", error_code: "", decision: "",
      scope_version: 1, claim_version: 1, artifact_ref: "", artifact_version: "",
      summary: "مهمة أخرى لا تدخل الحزمة.",
      occurred_at: "2026-12-24T18:00:00.000Z",
    },
  ];
}

function sampleTask() {
  return {
    id: TASK_ID,
    roomId: "general",
    title: "اختبار قبول بطاقة الاعتماد",
    description: "إثبات البوابة والقفل والمراجعة",
    criteria: "أكواد رفض دقيقة وGO على النسخة نفسها",
    scopeKind: "execution",
    scopeVersion: 1,
    approvedScopeVersion: 1,
    approvalStatus: "approved",
    workspacePath: "D:\\Ali Things\\antigravity-test",
    workspaceAccess: "read",
    scopeFiles: "index.html وREADME.md كحد اختبار فقط",
    externalActions: "",
    expectedResult: "تقرير قبول قصير",
    assignee: "muse",
    reviewerSeatId: "instinct",
    artifactSubmittedBySeatId: "muse",
    artifactRef: "hq-acceptance:task-approval",
    artifactVersion: "v1",
    resultSummary: "ادعاء المنفذ: كل شيء نجح من أول مرة.",
  };
}

test("review evidence packet separates raw facts from executor summary", () => {
  const packet = evidence.buildReviewEvidencePacket({
    evidenceAvailable: true,
    task: sampleTask(),
    room: { id: "general", name: "المجلس العام" },
    events: sampleEvents(),
    seatNames: { muse: "Muse", instinct: "Instinct ١", "instinct-2": "Instinct ٢" },
  });

  assert.match(packet, /إلى المراجع المحدد: Instinct ١ \(instinct\)/);
  assert.match(packet, /مرجع artifact المطلوب الحكم عليه: hq-acceptance:task-approval/);
  assert.match(packet, /نسخة artifact الدقيقة: v1/);
  assert.match(packet, /وقائع مسجلة خام من task_evidence_events/);
  assert.match(packet, /2026-12-24T18:00:01\.000Z UTC/);
  assert.match(packet, /بتوقيت القاهرة \(Africa\/Cairo\)/);
  assert.match(packet, /كود الرفض: task_not_approved/);
  assert.match(packet, /كود الرفض: reviewer_mismatch/);
  assert.match(packet, /نسخة النطاق: 1/);
  assert.match(packet, /نسخة القفل: 1/);
  assert.doesNotMatch(packet, /مهمة أخرى لا تدخل الحزمة/);

  const factsAt = packet.indexOf("وقائع مسجلة خام");
  const claimAt = packet.indexOf("task_not_approved");
  const submitAt = packet.indexOf("تسليم submit");
  const thirdAt = packet.indexOf("reviewer_mismatch");
  const summaryAt = packet.indexOf("ملخص المنفذ — ادعاء منفصل");
  const executorClaimAt = packet.indexOf("ادعاء المنفذ: كل شيء نجح");
  assert.ok(factsAt < claimAt && claimAt < submitAt && submitAt < thirdAt);
  assert.ok(thirdAt < summaryAt && summaryAt < executorClaimAt);
  assert.equal(packet.indexOf("ادعاء المنفذ: كل شيء نجح"), executorClaimAt);
  assert.doesNotMatch(packet.slice(factsAt, summaryAt), /كل شيء نجح من أول مرة/);

  assert.match(packet, /لا توقيع تشفيري مستقل/);
  assert.match(packet, /سر عائلة جسر مشترك/);
  assert.match(packet, /ابدأ ردك بسطر واحد فقط: GO أو NO-GO/);
});

test("evidence packet refuses to claim raw evidence before migration", () => {
  assert.throws(
    () => evidence.buildReviewEvidencePacket({
      evidenceAvailable: false,
      task: sampleTask(),
      room: { id: "general", name: "المجلس العام" },
      events: sampleEvents(),
      seatNames: {},
    }),
    (err) => err.code === "task_evidence_unavailable" &&
      /غير مفعّل بعد/.test(err.message) &&
      /لا تُولَّد حزمة تدّعي أنها خام/.test(err.message),
  );
});

test("evidence time formatting names Cairo and UTC", () => {
  const formatted = evidence.formatEvidenceTime("2026-12-24T17:59:26.000Z");
  assert.match(formatted, /Africa\/Cairo/);
  assert.match(formatted, /2026-12-24T17:59:26\.000Z UTC/);
});

test("task evidence SQL is append-only, narrow-granted, and mirrored in schema", () => {
  const sql = readFileSync("supabase/task-evidence.sql", "utf8");
  const schema = readFileSync("supabase/schema.sql", "utf8");
  const normalized = (text) => text.replace(/\s+/g, " ").toLowerCase();
  const body = normalized(sql);

  assert.match(sql, /create table if not exists public\.task_evidence_events/);
  assert.match(sql, /attempted_task_id text not null/);
  assert.match(sql, /occurred_at timestamptz not null default now\(\)/);
  assert.match(sql, /action in \('claim','submit','review','approval','scope'\)/);
  assert.match(sql, /outcome in \('success','rejected'\)/);
  assert.match(sql, /task_evidence_task_time_idx/);
  assert.match(sql, /alter table public\.task_evidence_events enable row level security/);
  assert.match(body, /create policy task_evidence_authenticated_select/);
  assert.match(body, /revoke all on public\.task_evidence_events from public, anon, authenticated, service_role/);
  assert.match(body, /grant select on public\.task_evidence_events to authenticated/);
  assert.match(body, /grant select on public\.task_evidence_events to service_role/);
  assert.match(body, /revoke insert, update, delete, truncate, references, trigger on public\.task_evidence_events from anon, authenticated, service_role/);
  assert.doesNotMatch(body, /grant (insert|update|delete|truncate)[^;]*task_evidence_events/);
  assert.match(sql, /before update on public\.task_evidence_events/);
  assert.match(sql, /before delete on public\.task_evidence_events/);
  assert.match(sql, /raise exception 'task_evidence_append_only'/);
  assert.match(sql, /create or replace function public\.record_hq_task_evidence/);
  assert.match(body, /grant execute on function public\.record_hq_task_evidence/);
  assert.match(body, /\) to service_role;/);
  assert.match(body, /revoke execute on function public\.record_hq_task_evidence/);
  assert.match(body, /from public, anon, authenticated, service_role/);
  assert.match(sql, /hq_log_task_scope_evidence/);
  assert.match(sql, /after insert on public\.tasks/);
  assert.match(sql, /after update of scope_version, approval_status, approved_scope_version/);
  assert.doesNotMatch(sql, /\b(drop table|truncate table|delete from)\b/i);
  assert.ok(schema.includes(sql.trim()), "schema.sql must embed task-evidence.sql verbatim");
  assert.ok(
    schema.indexOf("task-approvals.sql") < schema.indexOf("task-evidence.sql") ||
    schema.indexOf("claim_hq_task") < schema.indexOf("task_evidence_events"),
    "evidence migration must come after task approvals in schema.sql",
  );

  const fingerprint = createHash("sha256").update(sql).digest("hex");
  assert.match(fingerprint, /^[0-9a-f]{64}$/);
});

test("UI and store expose raw evidence honestly without dropping chip scrollbar", () => {
  const app = readFileSync("app.js", "utf8");
  const store = readFileSync("store.js", "utf8");
  const index = readFileSync("index.html", "utf8");
  const css = readFileSync("styles.css", "utf8");

  assert.match(index, /<script src="task-evidence\.js"><\/script>/);
  assert.match(index, /طلب مراجعة بالأدلة الخام/);
  assert.match(app, /سجل الأدلة الخام/);
  assert.match(app, /سجل الأدلة الخام غير مفعّل بعد/);
  assert.match(app, /لا تُولَّد حزمة مراجعة تدّعي أنها خام/);
  assert.match(app, /data-act="evidence-packet"/);
  assert.match(app, /buildReviewEvidencePacket/);
  assert.match(store, /listTaskEvidence/);
  // refresh must actually fetch evidence into parts[11]; reading it without
  // adding listTaskEvidence to Promise.all left the UI permanently disabled.
  assert.match(app, /store\.listTaskEvidence\s*\? store\.listTaskEvidence\(\)/);
  assert.match(app, /state\.taskEvidenceAvailable = !!\(parts\[11\] && parts\[11\]\.available\)/);
  assert.match(store, /task_evidence_events/);
  assert.match(store, /appendLocalTaskEvidence/);
  assert.match(css, /\.task-evidence/);
  // تعديل شريط شرائح الأعضاء عند hover محفوظ كما هو.
  assert.match(css, /\.member-chips:hover::-webkit-scrollbar-thumb/);
  assert.match(css, /\.member-chips:focus-within::-webkit-scrollbar-thumb/);
  assert.match(css, /scrollbar-color:rgba\(167,139,250,\.55\) transparent/);
});
