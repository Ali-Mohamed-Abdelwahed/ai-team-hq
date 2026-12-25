import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import workflow from "../task-workflow.js";
import evidence from "../task-evidence.js";

const NOW = new Date("2026-12-25T06:10:00.000Z");
const DIGEST = "sha256:" + "a".repeat(64);
const WRONG_DIGEST = "sha256:" + "b".repeat(64);
const PACKAGE_ID = "123e4567-e89b-42d3-a456-426614174001";
const PACKAGE_DIGEST = "sha256:" + "c".repeat(64);

function submittedTask() {
  const pending = workflow.prepareNewTask({
    id: "task-digest", roomId: "general", title: "مهمة بصمة",
    assignee: "antigravity", reviewerSeatId: "muse",
    scopeKind: "execution", workspacePath: "D:\\Ali Things\\antigravity-test",
    workspaceAccess: "edit", scopeFiles: "index.html",
    expectedResult: "نتيجة ببصمة محتوى",
  }, NOW.toISOString());
  const approved = workflow.decideApproval(
    pending, "approve_once", 1, "", NOW.toISOString());
  const claimed = workflow.claimTask(approved, "antigravity", 3600, NOW);
  return workflow.submitArtifact(claimed, "antigravity", claimed.claimVersion, {
    artifactRef: "hq-artifact:digest", artifactVersion: "v1",
    artifactDigest: DIGEST, resultSummary: "ملخص منفذ لا يظهر مختصرًا",
  }, NOW);
}

test("submit requires content digest; version label alone is rejected", () => {
  const pending = workflow.prepareNewTask({
    title: "داخلية", assignee: "muse", reviewerSeatId: "instinct",
    scopeKind: "internal",
  }, NOW.toISOString());
  const claimed = workflow.claimTask(pending, "muse", 3600, NOW);
  assert.throws(
    () => workflow.submitArtifact(claimed, "muse", 1, {
      artifactRef: "hq-report:x", artifactVersion: "v1",
    }, NOW),
    (err) => err.code === "artifact_digest_required");
  assert.throws(
    () => workflow.submitArtifact(claimed, "muse", 1, {
      artifactRef: "hq-report:x", artifactVersion: "v1",
      artifactDigest: "sha256:xyz",
    }, NOW),
    (err) => err.code === "artifact_digest_required");
  // توافق Antigravity المحدود: بصمة manifest في النسخة نفسها.
  const ag = workflow.submitArtifact(claimed, "muse", 1, {
    artifactRef: "antigravity:x", artifactVersion: DIGEST,
  }, NOW);
  assert.equal(ag.artifactDigest, DIGEST);
});

test("review echoes digest and registered package; wrong or missing rejected", () => {
  const submitted = submittedTask();
  const base = {
    artifactRef: "hq-artifact:digest", artifactVersion: "v1",
    artifactDigest: DIGEST, packageId: PACKAGE_ID,
    packageDigest: PACKAGE_DIGEST,
  };
  assert.throws(
    () => workflow.reviewArtifact(submitted, "muse", "go",
      { ...base, artifactDigest: WRONG_DIGEST }, "", NOW),
    (err) => err.code === "artifact_digest_mismatch");
  assert.throws(
    () => workflow.reviewArtifact(submitted, "muse", "go",
      { ...base, packageId: "", packageDigest: "" }, "", NOW),
    (err) => err.code === "review_package_not_registered");
  const registered = {
    ...submitted, reviewPackageId: PACKAGE_ID,
    reviewPackageDigest: PACKAGE_DIGEST,
  };
  assert.throws(
    () => workflow.reviewArtifact(registered, "muse", "go",
      { ...base, packageDigest: WRONG_DIGEST }, "", NOW),
    (err) => err.code === "review_package_digest_mismatch");
  const reviewed = workflow.reviewArtifact(registered, "muse", "go", base, "", NOW);
  assert.equal(reviewed.reviewStatus, "go");
  assert.equal(reviewed.reviewedArtifactDigest, DIGEST);
  assert.equal(reviewed.reviewedPackageId, PACKAGE_ID);
  assert.equal(reviewed.reviewedPackageDigest, PACKAGE_DIGEST);
});

test("legacy submission without digest cannot close; resubmit path declared", () => {
  const submitted = submittedTask();
  const legacy = { ...submitted, artifactDigest: "" };
  assert.throws(
    () => workflow.reviewArtifact(legacy, "muse", "go", {
      artifactRef: "hq-artifact:digest", artifactVersion: "v1",
      artifactDigest: DIGEST, packageId: PACKAGE_ID,
      packageDigest: PACKAGE_DIGEST,
    }, "", NOW),
    (err) => err.code === "artifact_digest_required" &&
      /أعد تسليم/.test(err.message));
});

test("canonical serialization sorts keys, unifies lines, hashes deterministically", () => {
  const a = evidence.canonicalizePacketValue({ b: 1, a: { d: "x\r\ny", c: [2, 1] } });
  const b = evidence.canonicalizePacketValue({ a: { c: [2, 1], d: "x\ny" }, b: 1 });
  assert.equal(a, b);
  assert.equal(a, '{"a":{"c":[2,1],"d":"x\\ny"},"b":1}');
  const digest = "sha256:" + createHash("sha256").update(a, "utf8").digest("hex");
  assert.match(digest, /^sha256:[0-9a-f]{64}$/);
  // تعديل حرف واحد يغير النص القانوني وبالتالي البصمة.
  const modified = evidence.canonicalPacketText("حزمة\r\nسطر ثالث\r\n");
  const original = evidence.canonicalPacketText("حزمة\nسطر ثانٍ\n\n");
  assert.equal(original, "حزمة\nسطر ثانٍ");
  assert.notEqual(
    createHash("sha256").update(modified, "utf8").digest("hex"),
    createHash("sha256").update(original, "utf8").digest("hex"));
  assert.throws(
    () => evidence.canonicalizePacketValue({ x: Infinity }),
    (err) => err.code === "packet_canonical_invalid");
  const header = evidence.reviewPackageHeader({
    packageId: PACKAGE_ID, packageDigest: PACKAGE_DIGEST,
    artifactDigest: DIGEST, generatingSeatId: "muse",
    generatedAt: NOW.toISOString(),
  });
  assert.match(header, /خارج نص الحزمة القانوني/);
  assert.match(header, new RegExp(PACKAGE_ID));
});

test("evidence packet carries full digest and registration requirement", () => {
  const packet = evidence.buildReviewEvidencePacket({
    evidenceAvailable: true,
    task: {
      id: "task-digest", roomId: "general", title: "مهمة بصمة",
      scopeKind: "execution", scopeVersion: 1, approvedScopeVersion: 1,
      approvalStatus: "approved", assignee: "antigravity",
      reviewerSeatId: "muse", artifactSubmittedBySeatId: "antigravity",
      artifactRef: "hq-artifact:digest", artifactVersion: "v1",
      artifactDigest: DIGEST, resultSummary: "ادعاء منفذ",
    },
    room: { id: "general", name: "المجلس العام" },
    events: [{
      id: "ev-pkg", task_id: "task-digest", attempted_task_id: "task-digest",
      project_id: "general", actor_seat_id: "muse", actor_label: "Muse",
      action: "review_package_generated", outcome: "success",
      scope_version: 1, claim_version: 1,
      artifact_ref: "hq-artifact:digest", artifact_version: "v1",
      artifact_digest: DIGEST, package_id: PACKAGE_ID,
      package_digest: PACKAGE_DIGEST,
      summary: "سُجلت حزمة مراجعة.", occurred_at: NOW.toISOString(),
    }],
    seatNames: { muse: "Muse", antigravity: "Antigravity" },
  });
  assert.ok(packet.includes("بصمة محتوى artifact (SHA-256): " + DIGEST));
  assert.ok(packet.includes("حزمة مراجعة: " + PACKAGE_ID));
  assert.match(packet, /review_package_generated/);
  assert.match(packet, /حزمة غير مسجلة أو معدلة بعد التوليد تُرفض/);
  assert.match(packet, /ردد في طلب المراجعة عبر الجسر artifact_digest وpackage_id/);
});

test("digest SQL is separate, service-only, append-only, mirrored in schema", () => {
  const sql = readFileSync("supabase/artifact-digest-review-package.sql", "utf8");
  const schema = readFileSync("supabase/schema.sql", "utf8");
  const lines = sql.split("\n");
  // ملف ينتهي بسطر جديد: آخر سطر محتوى هو قبل الفارغ الأخير.
  assert.equal(lines.filter((l) => l.length || true).length - 1, 607);
  assert.equal(lines[0], "-- مقر فريق AI — بصمة محتوى artifact وحزمة مراجعة مسجلة");
  assert.equal(lines[606], "-- لا anon/authenticated، وSELECT فقط على جدول الأدلة.");
  assert.equal(
    createHash("sha256").update(sql, "utf8").digest("hex"),
    "cf1253faf9ae1f2f9a56f688999634a9313b8535adc22f52f5ddfb4212fb7077");
  for (const code of [
    "artifact_digest_required", "artifact_digest_mismatch",
    "review_package_not_registered", "review_package_digest_mismatch",
    "review_package_stale", "review_package_generator_is_executor",
  ]) assert.ok(sql.includes(code), code);
  assert.match(sql, /add column if not exists artifact_digest/);
  assert.match(sql, /'review_package_generated'/);
  assert.match(sql, /create or replace function public\.register_hq_review_package/);
  assert.match(sql, /gen_random_uuid\(\)/);
  assert.match(sql, /occurred_at < v_task\.artifact_submitted_at/);
  for (const fn of [
    "submit_hq_task_artifact\\(\\s*uuid,text,bigint,text,text,text,text\\s*\\)",
    "review_hq_task\\(\\s*uuid,text,text,text,text,text,text,uuid,text\\s*\\)",
    "register_hq_review_package\\(\\s*uuid,text,text,text,text,text\\s*\\)",
    "record_hq_task_evidence\\(\\s*text,text,text,text,text,text,bigint,text,text,text,text,uuid,text\\s*\\)",
  ]) {
    assert.match(sql, new RegExp(
      "grant execute on function public\\." + fn + "\\s+to service_role"));
    assert.doesNotMatch(sql, new RegExp(
      "grant execute on function public\\." + fn + "\\s+to (authenticated|anon)"));
  }
  assert.match(sql,
    /revoke insert, update, delete, truncate, references, trigger\s+on public\.task_evidence_events from anon, authenticated, service_role/);
  assert.match(sql, /grant select on public\.task_evidence_events to authenticated/);
  assert.doesNotMatch(sql, /\b(drop table|truncate table|delete from)\b/i);
  assert.ok(schema.includes(sql.trim()), "schema.sql must embed digest SQL verbatim");
  assert.ok(
    schema.indexOf("-- مقر فريق AI — توزيع مهام الرئيس Muse بنطاق محدد") <
      schema.indexOf("-- supabase/artifact-digest-review-package.sql"),
    "digest migration comes after president distribution in schema");
});

test("UI is compact by default with details folded and full digest inside", () => {
  const app = readFileSync("app.js", "utf8");
  const css = readFileSync("styles.css", "utf8");
  const store = readFileSync("store.js", "utf8");
  // سطر مختصر: منفذ/مراجع/نسخة/بصمة قصيرة/حزمة/GO-NO-GO.
  assert.match(app, /function taskCompactLineHtml/);
  assert.match(app, /digest\.slice\(7, 19\)/);
  assert.match(app, /حزمة مسجلة/);
  assert.match(app, /حزمة غير مسجلة بعد/);
  assert.match(app, /GO ✓/);
  assert.match(app, /NO-GO ✕/);
  // التفاصيل مطوية افتراضيًا في المهام والاعتماد والاقتراحات.
  assert.match(app, /compactDetailsHtml\(\s*\(t\.description/);
  assert.match(app, /"التفاصيل: النطاق والبصمة الكاملة والأدلة"/);
  assert.match(app, /"التفاصيل: النطاق الكامل والأدلة"/);
  assert.match(app, /"التفاصيل: الهدف والنطاق والبوابة والأدلة"/);
  assert.doesNotMatch(app, /<details class="task-evidence" open>/);
  assert.doesNotMatch(app, /<details class="proposal-automated" open>/);
  assert.match(app, /<details class="task-evidence">/);
  assert.match(app, /<details class="compact-details">/);
  assert.doesNotMatch(app, /<details class="compact-details" open>/);
  // ملخص المنفذ لا يظهر في السطر المختصر، والبصمة الكاملة في التفاصيل.
  const compactFn = app.slice(app.indexOf("function taskCompactLineHtml"),
    app.indexOf("function taskScopeHtml"));
  assert.doesNotMatch(compactFn, /resultSummary/);
  assert.match(app, /بصمة محتوى كاملة/);
  assert.match(app, /حزمة المراجعة المسجلة/);
  // جوهر نطاق الاعتماد ظاهر في السطر حتى لا يعتمد Ali أعمى.
  assert.match(app, /compact-scope/);
  assert.match(app, /لا فعل خارجي/);
  // ستايل مختصر آمن على هاتف ضيق.
  assert.match(css, /\.compact-line\{[^}]*flex-wrap:wrap/);
  assert.match(css, /\.digest-short\{[^}]*direction:ltr/);
  assert.match(css, /\.compact-details>summary\{[^}]*min-height:44px/);
  // store يربط الأعمدة والأدلة الجديدة.
  assert.match(store, /artifactDigest: r\.artifact_digest/);
  assert.match(store, /packageId: r\.package_id/);
  assert.match(store, /registerReviewPackage/);
  assert.match(store, /review_package_not_registered/);
});
