import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildArtifactManifest,
  buildTaskPrompt,
  compareSnapshots,
  detectBlockedMarker,
  parseScopeFiles,
  snapshotWorkspace,
  validateTaskCandidate,
} from "../antigravity-watcher/task-executor-core.mjs";
import { handleRequest } from "../supabase/functions/muse-bridge/index.ts";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TASK_ID = "123e4567-e89b-12d3-a456-426614174001";
const WORKSPACE = "D:\\Ali Things\\antigravity-test";
const NOW = new Date("2026-12-24T18:00:00.000Z");
const FAMILY_SECRET = "family-test-secret";
const AG_SECRET = "antigravity-test-secret";

function taskRow(overrides = {}) {
  return {
    id: TASK_ID,
    project_id: "general",
    title: "مهمة فولدر اختبار",
    description: "عدّل index.html فقط",
    acceptance_criteria: "تتغير بصمة index.html فقط",
    status: "مسندة",
    assignee_seat_id: "antigravity",
    scope_kind: "execution",
    workspace_path: WORKSPACE,
    workspace_access: "edit",
    scope_files: "index.html\nREADME.md",
    external_actions: "",
    expected_result: "artifact ببصمة manifest",
    reviewer_seat_id: "muse",
    scope_version: 1,
    approval_status: "approved",
    approved_scope_version: 1,
    claimed_by_seat_id: null,
    claim_version: 0,
    claimed_at: null,
    claim_expires_at: null,
    artifact_ref: "",
    artifact_version: "",
    artifact_submitted_by_seat_id: null,
    result_summary: "",
    review_status: "not_started",
    created_at: NOW.toISOString(),
    updated_at: NOW.toISOString(),
    ...overrides,
  };
}

function validate(task, configuredWorkspace = WORKSPACE) {
  return validateTaskCandidate(task, {
    configuredWorkspace,
    userProfile: "C:\\Users\\Ali",
    now: NOW,
  });
}

test("core rejects unapproved, other assignee, folder mismatch, external action, and missing reviewer", () => {
  assert.equal(validate(taskRow()).ok, true);
  assert.equal(validate(taskRow({
    approval_status: "pending", approved_scope_version: null,
  })).error, "task_not_approved");
  assert.equal(validate(taskRow({ assignee_seat_id: "muse" })).error,
    "task_not_assigned_to_antigravity");
  assert.equal(validate(taskRow({
    workspace_path: "D:\\Ali Things\\other-project",
  })).error, "antigravity_workspace_mismatch");
  assert.equal(validate(taskRow({
    external_actions: "انشر النتيجة على الموقع",
  })).error, "antigravity_external_action_not_supported");
  assert.equal(validate(taskRow({ reviewer_seat_id: null })).error,
    "antigravity_reviewer_required");
  assert.equal(validate(taskRow({ reviewer_seat_id: "antigravity" })).error,
    "reviewer_is_executor");
  assert.equal(validate(taskRow({
    claimed_by_seat_id: "muse",
    claim_version: 3,
    claim_expires_at: "2026-12-24T19:00:00.000Z",
  })).error, "task_already_claimed");
});

test("scope_files grammar rejects traversal, absolute paths, free text, wildcards, and secrets", () => {
  assert.deepEqual(parseScopeFiles("index.html\nsrc/**").entries,
    ["index.html", "src/**"]);
  for (const scope of [
    "../outside.txt",
    "src/../outside.txt",
    "D:\\secret.txt",
    "/etc/passwd",
    "index.html فقط",
    "src/*.js",
    ".env",
    "config/credentials.json",
    "keys/private.pem",
    ".git/config",
    "index.html\nindex.html",
  ]) {
    assert.equal(parseScopeFiles(scope).ok, false, scope);
    assert.equal(validate(taskRow({ scope_files: scope })).error,
      "antigravity_scope_files_invalid", scope);
  }
});

test("read-only prompt blocks edit requests and blocked markers map to evidence codes", () => {
  const readTask = taskRow({ workspace_access: "read" });
  const prompt = buildTaskPrompt(readTask, WORKSPACE, ["index.html"]);
  assert.match(prompt, /قراءة فقط/);
  assert.match(prompt, /BLOCKED_SCOPE_ACCESS/);
  assert.match(prompt, /لا terminal/);
  assert.match(prompt, /لا فعل خارجي/);
  assert.equal(detectBlockedMarker("BLOCKED_SCOPE_ACCESS\nالمهمة تطلب تعديلًا"),
    "antigravity_blocked_scope_access");
  assert.equal(detectBlockedMarker("BLOCKED_EXTERNAL_ACTION\nنشر"),
    "antigravity_blocked_external_action");
  assert.equal(detectBlockedMarker("تم"), "");
});

test("snapshot compare allows scoped edit and rejects outside, deleted, and read-only changes", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "hq-antigravity-core-"));
  try {
    await writeFile(path.join(dir, "index.html"), "before", "utf8");
    await writeFile(path.join(dir, "README.md"), "readme", "utf8");
    await writeFile(path.join(dir, "outside.txt"), "outside", "utf8");
    const before = await snapshotWorkspace(dir);
    await writeFile(path.join(dir, "index.html"), "after", "utf8");
    const afterScoped = await snapshotWorkspace(dir);
    const scoped = compareSnapshots(
      before, afterScoped, taskRow(), ["index.html", "README.md"]);
    assert.equal(scoped.ok, true);
    assert.deepEqual(scoped.changes.map((c) => [c.path, c.kind]),
      [["index.html", "modified"]]);

    const artifact = buildArtifactManifest(
      taskRow(), 1, ["index.html", "README.md"], scoped);
    assert.equal(artifact.artifact_ref,
      `antigravity:${TASK_ID}:scope1:claim1`);
    assert.match(artifact.artifact_version, /^sha256:[0-9a-f]{64}$/);
    assert.equal(buildArtifactManifest(
      taskRow(), 1, ["index.html", "README.md"], scoped).artifact_version,
    artifact.artifact_version);

    await writeFile(path.join(dir, "outside.txt"), "changed", "utf8");
    const afterOutside = await snapshotWorkspace(dir);
    const outside = compareSnapshots(
      before, afterOutside, taskRow(), ["index.html", "README.md"]);
    assert.equal(outside.ok, false);
    assert.equal(outside.error, "antigravity_scope_violation");

    const readOnly = compareSnapshots(
      before, afterScoped, taskRow({ workspace_access: "read" }),
      ["index.html", "README.md"]);
    assert.equal(readOnly.ok, false);
    assert.equal(readOnly.error, "antigravity_read_only_violation");

    await rm(path.join(dir, "README.md"));
    const afterDelete = await snapshotWorkspace(dir);
    const deleted = compareSnapshots(
      before, afterDelete, taskRow(), ["index.html", "README.md"]);
    assert.equal(deleted.ok, false);
    assert.equal(deleted.error, "antigravity_scope_violation");
    assert.ok(deleted.violations.some((v) =>
      v.path === "README.md" && v.kind === "deleted"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("simulate CLI validates a temp workspace without bridge, agy, or writes", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "hq-antigravity-sim-"));
  try {
    await writeFile(path.join(dir, "index.html"), "simulation", "utf8");
    const task = taskRow({ workspace_path: dir });
    // validateTaskCandidate يقارن مسار ويندوز؛ في محاكاة لينكس للاختبار
    // نمرر نفس المسار كإعداد محلي، والنواة ترفضه كغير ويندوزي بأمان.
    // لذلك نختبر مسار المحاكاة الصادق: رفض واضح وبلا أي نداء خارجي.
    const run = spawnSync(process.execPath, [
      path.join(ROOT, "antigravity-watcher/task-executor-core.mjs"),
      "simulate", "--workspace", dir,
    ], {
      input: JSON.stringify({ task, workspace: dir }),
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    const body = JSON.parse(run.stdout);
    assert.equal(body.simulation, true);
    assert.equal(body.bridge_called, false);
    assert.equal(body.agy_called, false);
    assert.equal(body.files_written, false);
    assert.equal(body.validation.ok, false);
    assert.equal(await readFile(path.join(dir, "index.html"), "utf8"),
      "simulation");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function makeBridgeDb(tasks) {
  const db = { tasks: structuredClone(tasks), evidence: [], rpcCalls: [] };
  db.client = {
    from(table) {
      assert.equal(table, "tasks");
      let id = "";
      const query = {
        select() { return query; },
        eq(column, value) {
          if (column === "id") id = value;
          return query;
        },
        async maybeSingle() {
          return {
            data: structuredClone(db.tasks.find((t) => t.id === id) || null),
            error: null,
          };
        },
      };
      return query;
    },
    async rpc(name, args) {
      db.rpcCalls.push({ name, args: structuredClone(args) });
      if (name === "record_hq_task_evidence") {
        const event = {
          id: `evidence-${db.evidence.length + 1}`,
          attempted_task_id: args.p_attempted_task_id,
          actor_seat_id: args.p_actor_seat_id,
          action: args.p_action,
          outcome: args.p_outcome,
          error_code: args.p_error_code || "",
          claim_version: args.p_claim_version,
          artifact_ref: args.p_artifact_ref || "",
          artifact_version: args.p_artifact_version || "",
          summary: args.p_summary || "",
          occurred_at: NOW.toISOString(),
        };
        db.evidence.push(event);
        return { data: structuredClone(event), error: null };
      }
      if (name === "next_hq_tasks_for_antigravity") {
        const rows = db.tasks.filter((t) =>
          t.assignee_seat_id === "antigravity" &&
          t.scope_kind === "execution" &&
          t.approval_status === "approved" &&
          t.approved_scope_version === t.scope_version &&
          !["منجزة", "مرفوضة"].includes(t.status) &&
          !["pending", "go"].includes(t.review_status) &&
          ["read", "edit"].includes(t.workspace_access) &&
          t.reviewer_seat_id && t.reviewer_seat_id !== "antigravity" &&
          (!t.claimed_by_seat_id || !t.claim_expires_at ||
            Date.parse(t.claim_expires_at) <= NOW.getTime()))
          .slice(0, args.p_limit || 5);
        return { data: structuredClone(rows), error: null };
      }
      const task = db.tasks.find((t) => t.id === args.p_task_id);
      if (!task) return { data: null, error: { message: "task_not_found" } };
      const reject = (code) => ({ data: null, error: { message: code } });
      if (name === "claim_hq_task_for_antigravity") {
        if (task.assignee_seat_id !== "antigravity") {
          return reject("task_not_assigned_to_antigravity");
        }
        if (task.approval_status !== "approved" ||
            task.approved_scope_version !== task.scope_version) {
          return reject("task_not_approved");
        }
        if (String(task.external_actions || "").trim()) {
          return reject("antigravity_external_action_not_supported");
        }
        if (args.p_expected_scope_version !== task.scope_version ||
            args.p_expected_workspace_access !== task.workspace_access ||
            args.p_expected_scope_files !== task.scope_files) {
          return reject("antigravity_scope_changed");
        }
        if (String(args.p_expected_workspace_path).toLowerCase() !==
            String(task.workspace_path).toLowerCase()) {
          return reject("antigravity_workspace_mismatch");
        }
        if (!parseScopeFiles(task.scope_files).ok) {
          return reject("antigravity_scope_files_invalid");
        }
        if (!task.reviewer_seat_id) {
          return reject("antigravity_reviewer_required");
        }
        if (task.claimed_by_seat_id && task.claim_expires_at &&
            Date.parse(task.claim_expires_at) > NOW.getTime()) {
          return reject("task_already_claimed");
        }
        task.claimed_by_seat_id = "antigravity";
        task.claim_version += 1;
        task.claimed_at = NOW.toISOString();
        task.claim_expires_at = new Date(
          NOW.getTime() + args.p_lease_seconds * 1000).toISOString();
        task.status = "قيد التنفيذ";
        return { data: structuredClone(task), error: null };
      }
      if (name === "submit_hq_task_artifact") {
        if (task.approval_status !== "approved" ||
            task.approved_scope_version !== task.scope_version) {
          return reject("task_not_approved");
        }
        if (task.claimed_by_seat_id !== args.p_seat_id ||
            task.claim_version !== args.p_claim_version) {
          return reject("claim_version_mismatch");
        }
        if (!task.claim_expires_at ||
            Date.parse(task.claim_expires_at) <= NOW.getTime()) {
          return reject("claim_lease_expired");
        }
        task.artifact_ref = args.p_artifact_ref;
        task.artifact_version = args.p_artifact_version;
        task.artifact_submitted_by_seat_id = args.p_seat_id;
        task.result_summary = args.p_result_summary;
        task.review_status = "pending";
        task.status = "بانتظار الرد";
        return { data: structuredClone(task), error: null };
      }
      return { data: null, error: { message: `function ${name} does not exist` } };
    },
  };
  return db;
}

function deps(db) {
  return {
    env: {
      MUSE_BRIDGE_SECRET: FAMILY_SECRET,
      ANTIGRAVITY_BRIDGE_SECRET: AG_SECRET,
      SUPABASE_URL: "https://example.invalid",
      SUPABASE_SERVICE_ROLE_KEY: "service-test",
    },
    createClient: async () => db.client,
    now: () => NOW,
  };
}

function req(body, secret = AG_SECRET) {
  return new Request("https://example.invalid/functions/v1/muse-bridge", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-bridge-secret": secret,
    },
    body: JSON.stringify(body),
  });
}

const PREFLIGHT = {
  expected_scope_version: 1,
  expected_workspace_path: WORKSPACE,
  expected_workspace_access: "edit",
  expected_scope_files: "index.html\nREADME.md",
};

test("task_next is Antigravity-secret only and discovers only approved assigned candidates", async () => {
  const db = makeBridgeDb([
    taskRow(),
    taskRow({
      id: "123e4567-e89b-12d3-a456-426614174002",
      approval_status: "pending", approved_scope_version: null,
    }),
    taskRow({
      id: "123e4567-e89b-12d3-a456-426614174003",
      assignee_seat_id: "muse",
    }),
    taskRow({
      id: "123e4567-e89b-12d3-a456-426614174004",
      claimed_by_seat_id: "muse", claim_version: 2,
      claim_expires_at: "2026-12-24T19:00:00.000Z",
    }),
  ]);
  let res = await handleRequest(req({
    action: "task_next", seat_id: "antigravity",
  }, FAMILY_SECRET), deps(db));
  assert.equal(res.status, 401);

  res = await handleRequest(req({
    action: "task_next", seat_id: "muse",
  }, FAMILY_SECRET), deps(db));
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "antigravity_executor_only");

  res = await handleRequest(req({
    action: "task_next", seat_id: "antigravity", limit: 5,
  }), deps(db));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(body.tasks.map((t) => t.id), [TASK_ID]);
  assert.equal(db.evidence.length, 0);
});

test("Antigravity claim requires preflight and rejects folder mismatch, external action, other assignee, and unapproved", async () => {
  const cases = [
    [taskRow(), null, "antigravity_preflight_required"],
    [taskRow(), {
      ...PREFLIGHT, expected_workspace_path: "D:\\Ali Things\\other",
    }, "antigravity_workspace_mismatch"],
    [taskRow({ external_actions: "ارفع الموقع" }), PREFLIGHT,
      "antigravity_external_action_not_supported"],
    [taskRow({ assignee_seat_id: "muse" }), PREFLIGHT,
      "task_not_assigned_to_antigravity"],
    [taskRow({ approval_status: "pending", approved_scope_version: null }),
      PREFLIGHT, "task_not_approved"],
    [taskRow({ scope_files: "index.html فقط" }), {
      ...PREFLIGHT, expected_scope_files: "index.html فقط",
    }, "antigravity_scope_files_invalid"],
  ];
  for (const [row, preflight, code] of cases) {
    const db = makeBridgeDb([row]);
    const body = {
      action: "task_claim", seat_id: "antigravity", task_id: TASK_ID,
      lease_seconds: 900,
    };
    if (preflight) body.antigravity_preflight = preflight;
    const res = await handleRequest(req(body), deps(db));
    const parsed = await res.json();
    assert.equal(parsed.error, code);
    assert.equal(parsed.evidence_logged, true);
    assert.equal(db.tasks[0].claimed_by_seat_id, null);
    assert.deepEqual(db.evidence.map((e) =>
      [e.actor_seat_id, e.action, e.outcome, e.error_code]),
    [["antigravity", "claim", "rejected", code]]);
  }

  const db = makeBridgeDb([taskRow()]);
  const res = await handleRequest(req({
    action: "task_claim", seat_id: "antigravity", task_id: TASK_ID,
    lease_seconds: 900, antigravity_preflight: PREFLIGHT,
  }, FAMILY_SECRET), deps(db));
  assert.equal(res.status, 401);
  assert.equal(db.evidence.length, 0);
});

test("preflight reject and execution blocked record evidence without changing task state", async () => {
  const db = makeBridgeDb([taskRow()]);
  let res = await handleRequest(req({
    action: "task_preflight_reject", seat_id: "antigravity",
    task_id: TASK_ID, scope_version: 1,
    error_code: "antigravity_workspace_mismatch",
  }), deps(db));
  let body = await res.json();
  assert.equal(res.status, 409);
  assert.equal(body.evidence_logged, true);
  assert.equal(db.tasks[0].claimed_by_seat_id, null);
  assert.equal(db.tasks[0].status, "مسندة");

  res = await handleRequest(req({
    action: "task_claim", seat_id: "antigravity", task_id: TASK_ID,
    lease_seconds: 900, antigravity_preflight: PREFLIGHT,
  }), deps(db));
  assert.equal(res.status, 200);

  res = await handleRequest(req({
    action: "task_execution_blocked", seat_id: "antigravity",
    task_id: TASK_ID, claim_version: 99,
    error_code: "antigravity_scope_violation",
  }), deps(db));
  body = await res.json();
  assert.equal(body.error, "claim_version_mismatch");
  assert.equal(body.evidence_logged, true);

  res = await handleRequest(req({
    action: "task_execution_blocked", seat_id: "antigravity",
    task_id: TASK_ID, claim_version: 1,
    error_code: "antigravity_read_only_violation",
    artifact_ref: `antigravity:${TASK_ID}:scope1:claim1`,
    artifact_version: `sha256:${"c".repeat(64)}`,
  }), deps(db));
  body = await res.json();
  assert.equal(body.error, "antigravity_read_only_violation");
  assert.equal(body.evidence_logged, true);
  assert.equal(db.tasks[0].status, "قيد التنفيذ");
  assert.equal(db.tasks[0].artifact_ref, "");
  assert.deepEqual(db.evidence.map((e) =>
    [e.action, e.outcome, e.error_code]), [
    ["claim", "rejected", "antigravity_workspace_mismatch"],
    ["claim", "success", ""],
    ["submit", "rejected", "claim_version_mismatch"],
    ["submit", "rejected", "antigravity_read_only_violation"],
  ]);
});

test("Antigravity submit binds manifest artifact and rejects wrong claim or expired lease with evidence", async () => {
  const artifactRef = `antigravity:${TASK_ID}:scope1:claim1`;
  const artifactVersion = `sha256:${"d".repeat(64)}`;
  const db = makeBridgeDb([taskRow()]);
  let res = await handleRequest(req({
    action: "task_claim", seat_id: "antigravity", task_id: TASK_ID,
    lease_seconds: 900, antigravity_preflight: PREFLIGHT,
  }), deps(db));
  assert.equal(res.status, 200);

  res = await handleRequest(req({
    action: "task_submit", seat_id: "antigravity", task_id: TASK_ID,
    claim_version: 1, artifact_ref: "commit:free-name",
    artifact_version: artifactVersion, result_summary: "x",
  }), deps(db));
  assert.equal((await res.json()).error, "invalid_antigravity_artifact");

  res = await handleRequest(req({
    action: "task_submit", seat_id: "antigravity", task_id: TASK_ID,
    claim_version: 99,
    artifact_ref: `antigravity:${TASK_ID}:scope1:claim99`,
    artifact_version: artifactVersion, result_summary: "x",
  }), deps(db));
  assert.equal((await res.json()).error, "claim_version_mismatch");

  res = await handleRequest(req({
    action: "task_submit", seat_id: "antigravity", task_id: TASK_ID,
    claim_version: 1, artifact_ref: artifactRef,
    artifact_version: artifactVersion,
    result_summary: "تغيير index.html داخل النطاق وبصمة manifest",
  }), deps(db));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.evidence_logged, true);
  assert.equal(db.tasks[0].review_status, "pending");
  assert.equal(db.tasks[0].artifact_version, artifactVersion);

  const expiredDb = makeBridgeDb([taskRow({
    claimed_by_seat_id: "antigravity", claim_version: 1,
    claimed_at: "2026-12-24T17:00:00.000Z",
    claim_expires_at: "2026-12-24T17:30:00.000Z",
    status: "قيد التنفيذ",
  })]);
  res = await handleRequest(req({
    action: "task_submit", seat_id: "antigravity", task_id: TASK_ID,
    claim_version: 1, artifact_ref: artifactRef,
    artifact_version: artifactVersion, result_summary: "x",
  }), deps(expiredDb));
  const expired = await res.json();
  assert.equal(expired.error, "claim_lease_expired");
  assert.equal(expired.evidence_logged, true);
  assert.equal(expiredDb.tasks[0].artifact_ref, "");
});

test("SQL, watcher, setup, and simulation keep the executor narrow and mention path intact", async () => {
  const [sql, schema, watcher, setup, simulation, readme] =
    await Promise.all([
      readFile(path.join(ROOT, "supabase/antigravity-task-executor.sql"), "utf8"),
      readFile(path.join(ROOT, "supabase/schema.sql"), "utf8"),
      readFile(path.join(ROOT, "antigravity-watcher/Watch-AntigravityBridge.ps1"), "utf8"),
      readFile(path.join(ROOT, "antigravity-watcher/Setup-AntigravityBridge.ps1"), "utf8"),
      readFile(path.join(ROOT, "antigravity-watcher/Simulate-AntigravityTask.ps1"), "utf8"),
      readFile(path.join(ROOT, "antigravity-watcher/README.md"), "utf8"),
    ]);
  assert.ok(schema.includes(sql), "schema.sql must mirror executor SQL verbatim");
  assert.match(sql, /next_hq_tasks_for_antigravity/);
  assert.match(sql, /claim_hq_task_for_antigravity/);
  assert.match(sql, /antigravity_external_action_not_supported/);
  assert.match(sql, /hq_antigravity_scope_files_valid/);
  assert.match(sql, /grant execute on function public\.next_hq_tasks_for_antigravity\(int\)\s+to service_role/);
  assert.match(sql, /grant execute on function public\.claim_hq_task_for_antigravity\([\s\S]*?to service_role/);
  assert.doesNotMatch(sql, /grant execute[\s\S]*?to (anon|authenticated)/);

  assert.match(watcher, /function Process-OneDelivery/);
  assert.match(watcher, /action = "claim"; seat_id = "antigravity"/);
  assert.match(watcher, /function Process-OneTask/);
  assert.match(watcher, /action = "task_next"; seat_id = "antigravity"/);
  assert.match(watcher, /antigravity_preflight/);
  assert.match(watcher, /task_preflight_reject/);
  assert.match(watcher, /task_execution_blocked/);
  assert.match(watcher, /compare-manifest/);
  assert.match(watcher, /if \(\$TaskExecutorEnabled\)/);
  assert.doesNotMatch(watcher, /dangerously-skip-permissions/);
  assert.match(setup, /task_executor_enabled = \$false/);
  assert.doesNotMatch(simulation, /Invoke-Bridge|Invoke-Agy|task_claim|task_submit/);
  assert.match(simulation, /لا جسر، لا agy/);
  assert.match(readme, /معطّل افتراضيًا/);
  assert.match(readme, /BLOCKED_SCOPE_ACCESS/);
});
