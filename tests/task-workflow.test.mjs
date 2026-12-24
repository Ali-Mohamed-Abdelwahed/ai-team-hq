import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import workflow from "../task-workflow.js";

const NOW = new Date("2026-12-24T19:30:00.000Z");
const LATER = new Date("2026-12-24T20:31:00.000Z");

function executionTask(overrides = {}) {
  return workflow.prepareNewTask({
    id: "task-1",
    roomId: "general",
    title: "تعديل ملفين في فولدر الاختبار",
    description: "تعديل محدد",
    criteria: "اختبارات ناجحة",
    assignee: "antigravity",
    reviewerSeatId: "muse",
    scopeKind: "execution",
    workspacePath: "D:\\Ali Things\\antigravity-test",
    workspaceAccess: "edit",
    scopeFiles: "index.html وREADME.md فقط",
    externalActions: "",
    expectedResult: "commit أو بصمة ملفات وملخص اختبارات",
    ...overrides,
  }, NOW.toISOString());
}

function approvedExecutionTask(overrides = {}) {
  const pending = executionTask(overrides);
  return workflow.decideApproval(
    pending, "approve_once", pending.scopeVersion, "النطاق واضح", NOW.toISOString());
}

test("internal safe task needs no approval and can be claimed", () => {
  const task = workflow.prepareNewTask({
    title: "نقاش خطة داخل المقر",
    scopeKind: "internal",
    assignee: "gemini",
    reviewerSeatId: "muse",
  }, NOW.toISOString());
  assert.equal(task.approvalStatus, "not_required");
  assert.equal(workflow.approvalGateSatisfied(task), true);
  const claimed = workflow.claimTask(task, "gemini", 3600, NOW);
  assert.equal(claimed.claimedBySeatId, "gemini");
  assert.equal(claimed.claimVersion, 1);
  assert.equal(claimed.status, "قيد التنفيذ");
});

test("internal label cannot smuggle a folder or external action", () => {
  assert.throws(
    () => workflow.prepareNewTask({
      title: "داخلية مزعومة",
      scopeKind: "internal",
      workspacePath: "D:\\Real Project",
      workspaceAccess: "read",
    }),
    (err) => err.code === "internal_scope_has_execution",
  );
  assert.throws(
    () => workflow.prepareNewTask({
      title: "إرسال مزعوم داخلي",
      scopeKind: "internal",
      externalActions: "إرسال إيميل لعميل",
    }),
    (err) => err.code === "internal_scope_has_execution",
  );
});

test("execution task waits for Ali and unapproved claim is rejected", () => {
  const task = executionTask();
  assert.equal(task.approvalStatus, "pending");
  assert.equal(task.status, "بانتظار الاعتماد");
  assert.equal(workflow.approvalGateSatisfied(task), false);
  assert.throws(
    () => workflow.claimTask(task, "antigravity", 3600, NOW),
    (err) => err.code === "task_not_approved",
  );
});

test("Ali approve once binds exact scope version; stale card is rejected", () => {
  const task = executionTask();
  assert.throws(
    () => workflow.decideApproval(task, "approve_once", task.scopeVersion + 1, "", NOW.toISOString()),
    (err) => err.code === "approval_scope_changed",
  );
  const approved = workflow.decideApproval(
    task, "approve_once", task.scopeVersion, "اعتمد مرة", NOW.toISOString());
  assert.equal(approved.approvalStatus, "approved");
  assert.equal(approved.approvedScopeVersion, approved.scopeVersion);
  assert.equal(workflow.approvalGateSatisfied(approved), true);
  assert.throws(
    () => workflow.decideApproval(approved, "approve_once", approved.scopeVersion, "", NOW.toISOString()),
    (err) => err.code === "approval_not_pending",
  );
});

test("Ali changes and reject decisions do not authorize execution", () => {
  const changes = workflow.decideApproval(
    executionTask(), "changes", 1, "ضيّق الملفات", NOW.toISOString());
  assert.equal(changes.approvalStatus, "changes_requested");
  assert.equal(changes.status, "بانتظار الاعتماد");
  assert.throws(
    () => workflow.claimTask(changes, "antigravity", 3600, NOW),
    (err) => err.code === "task_not_approved",
  );

  const rejected = workflow.decideApproval(
    executionTask(), "reject", 1, "لا", NOW.toISOString());
  assert.equal(rejected.approvalStatus, "rejected");
  assert.equal(rejected.status, "مرفوضة");
  assert.throws(
    () => workflow.claimTask(rejected, "antigravity", 3600, NOW),
    (err) => err.code === "task_closed",
  );
});

test("double claim is rejected while lease is live; expired lease can be reclaimed", () => {
  const approved = approvedExecutionTask({ assignee: "" });
  const first = workflow.claimTask(approved, "antigravity", 3600, NOW);
  assert.equal(first.claimVersion, 1);
  assert.throws(
    () => workflow.claimTask(first, "muse", 3600, new Date(NOW.getTime() + 1000)),
    (err) => err.code === "task_assigned_to_other" || err.code === "task_already_claimed",
  );

  // مهمة غير مسندة أصلًا لكن مستلمة: القفل وحده يمنع الثاني،
  // وبعد انتهاء lease يستلم منفذ آخر وترتفع نسخة القفل.
  const unassignedClaimed = { ...first, assignee: "" };
  assert.throws(
    () => workflow.claimTask(unassignedClaimed, "instinct", 3600, new Date(NOW.getTime() + 1000)),
    (err) => err.code === "task_already_claimed",
  );
  const reclaimed = workflow.claimTask(unassignedClaimed, "instinct", 3600, LATER);
  assert.equal(reclaimed.claimedBySeatId, "instinct");
  assert.equal(reclaimed.claimVersion, 2);
  assert.ok(Date.parse(reclaimed.claimExpiresAt) > LATER.getTime());
});

test("assigned task and designated reviewer cannot be claimed by wrong seat", () => {
  const approved = approvedExecutionTask();
  assert.throws(
    () => workflow.claimTask(approved, "instinct", 3600, NOW),
    (err) => err.code === "task_assigned_to_other",
  );
  const reviewerAssigned = approvedExecutionTask({
    assignee: "", reviewerSeatId: "muse",
  });
  assert.throws(
    () => workflow.claimTask(reviewerAssigned, "muse", 3600, NOW),
    (err) => err.code === "reviewer_is_executor",
  );
});

test("artifact submission requires current claim version and live lease", () => {
  const claimed = workflow.claimTask(approvedExecutionTask(), "antigravity", 3600, NOW);
  assert.throws(
    () => workflow.submitArtifact(claimed, "antigravity", claimed.claimVersion - 1, {
      artifactRef: "commit:abc", artifactVersion: "abc123",
    }, NOW),
    (err) => err.code === "claim_version_mismatch",
  );
  assert.throws(
    () => workflow.submitArtifact(claimed, "antigravity", claimed.claimVersion, {
      artifactRef: "commit:abc", artifactVersion: "abc123",
    }, LATER),
    (err) => err.code === "claim_lease_expired",
  );
  const submitted = workflow.submitArtifact(
    claimed, "antigravity", claimed.claimVersion, {
      artifactRef: "commit:abc",
      artifactVersion: "abc123",
      resultSummary: "عدّل الملفين ونجحت الاختبارات",
    }, NOW);
  assert.equal(submitted.reviewStatus, "pending");
  assert.equal(submitted.status, "بانتظار الرد");
});

test("executor cannot review self; independent GO binds exact artifact version", () => {
  const claimed = workflow.claimTask(approvedExecutionTask(), "antigravity", 3600, NOW);
  const submitted = workflow.submitArtifact(
    claimed, "antigravity", claimed.claimVersion, {
      artifactRef: "commit:abc", artifactVersion: "abc123",
    }, NOW);

  assert.throws(
    () => workflow.reviewArtifact(submitted, "antigravity", "go", {
      artifactRef: "commit:abc", artifactVersion: "abc123",
    }, "أنا تمام", NOW),
    (err) => err.code === "reviewer_is_executor",
  );
  assert.throws(
    () => workflow.reviewArtifact(submitted, "muse", "go", {
      artifactRef: "commit:abc", artifactVersion: "old999",
    }, "نسخة قديمة", NOW),
    (err) => err.code === "review_artifact_version_mismatch",
  );

  const reviewed = workflow.reviewArtifact(submitted, "muse", "go", {
    artifactRef: "commit:abc", artifactVersion: "abc123",
  }, "راجعت نفس النسخة", NOW);
  assert.equal(reviewed.reviewStatus, "go");
  assert.equal(reviewed.reviewedArtifactVersion, "abc123");
  assert.equal(reviewed.status, "منجزة");
  assert.equal(reviewed.claimedBySeatId, "");
});

test("new artifact version invalidates previous GO", () => {
  const claimed = workflow.claimTask(approvedExecutionTask(), "antigravity", 7200, NOW);
  const first = workflow.submitArtifact(
    claimed, "antigravity", claimed.claimVersion, {
      artifactRef: "commit:abc", artifactVersion: "abc123",
    }, NOW);
  const noGo = workflow.reviewArtifact(first, "muse", "no_go", {
    artifactRef: "commit:abc", artifactVersion: "abc123",
  }, "أصلح الاختبار", NOW);
  assert.equal(noGo.reviewStatus, "no_go");
  assert.equal(noGo.status, "قيد التنفيذ");

  const second = workflow.submitArtifact(
    noGo, "antigravity", noGo.claimVersion, {
      artifactRef: "commit:def", artifactVersion: "def456",
    }, NOW);
  assert.equal(second.reviewStatus, "pending");
  assert.equal(second.reviewedArtifactVersion, "");
  assert.throws(
    () => workflow.reviewArtifact(second, "muse", "go", {
      artifactRef: "commit:abc", artifactVersion: "abc123",
    }, "GO قديم", NOW),
    (err) => err.code === "review_artifact_version_mismatch",
  );
});

test("scope edit invalidates approval, claim, and GO and returns to inbox", () => {
  const claimed = workflow.claimTask(approvedExecutionTask(), "antigravity", 7200, NOW);
  const submitted = workflow.submitArtifact(
    claimed, "antigravity", claimed.claimVersion, {
      artifactRef: "commit:abc", artifactVersion: "abc123",
    }, NOW);
  const reviewed = workflow.reviewArtifact(submitted, "muse", "go", {
    artifactRef: "commit:abc", artifactVersion: "abc123",
  }, "تمام", NOW);

  const edited = workflow.editScope(reviewed, {
    workspacePath: "D:\\Ali Things\\real-project",
    scopeFiles: "index.html وREADME.md وstyles.css",
    externalActions: "نشر تحديث GitHub Pages بعد المراجعة",
  }, LATER.toISOString());
  assert.equal(edited.scopeVersion, reviewed.scopeVersion + 1);
  assert.equal(edited.approvalStatus, "pending");
  assert.equal(edited.approvedScopeVersion, null);
  assert.equal(edited.status, "بانتظار الاعتماد");
  assert.equal(edited.claimedBySeatId, "");
  assert.equal(edited.reviewStatus, "pending");
  assert.equal(edited.reviewedArtifactVersion, "");
  assert.equal(workflow.approvalGateSatisfied(edited), false);
  assert.throws(
    () => workflow.claimTask(edited, "antigravity", 3600, LATER),
    (err) => err.code === "task_not_approved",
  );
});

test("execution scope must be explicit and reviewer cannot equal assignee", () => {
  assert.throws(
    () => executionTask({ workspacePath: "", workspaceAccess: "none", scopeFiles: "", externalActions: "" }),
    (err) => err.code === "execution_scope_required",
  );
  assert.throws(
    () => executionTask({ expectedResult: "" }),
    (err) => err.code === "expected_result_required",
  );
  assert.throws(
    () => executionTask({ reviewerSeatId: "antigravity" }),
    (err) => err.code === "reviewer_is_executor",
  );
});

test("SQL migration is idempotent-shaped, narrow-granted, and mirrored in schema", () => {
  const migration = readFileSync(
    new URL("../supabase/task-approvals.sql", import.meta.url), "utf8");
  const schema = readFileSync(
    new URL("../supabase/schema.sql", import.meta.url), "utf8");

  for (const fn of [
    "create_hq_task", "update_hq_task_scope", "decide_hq_task_approval",
    "update_hq_task_status", "claim_hq_task", "submit_hq_task_artifact",
    "review_hq_task",
  ]) {
    assert.match(migration, new RegExp(`create or replace function public\\.${fn}\\b`));
    assert.ok(schema.includes(`create or replace function public.${fn}`), fn);
  }
  assert.match(migration, /add column if not exists scope_kind/);
  assert.match(migration, /for update/);
  assert.match(migration, /claim_version = claim_version \+ 1/);
  assert.match(migration, /revoke all on public\.tasks from anon/);
  assert.match(migration, /revoke all on public\.tasks from authenticated/);
  assert.match(migration, /grant select on public\.tasks to authenticated/);
  assert.match(
    migration,
    /grant execute on function public\.decide_hq_task_approval\(uuid,text,int,text\)\s+to authenticated/,
  );
  assert.match(
    migration,
    /grant execute on function public\.claim_hq_task\(uuid,text,int\)\s+to service_role/,
  );
  assert.doesNotMatch(
    migration,
    /grant execute on function public\.claim_hq_task\(uuid,text,int\)\s+to authenticated/,
  );
  assert.doesNotMatch(migration, /allow_always\s*=\s*true/i);
  assert.ok(schema.includes(migration.trim().slice(0, 500)));
});
