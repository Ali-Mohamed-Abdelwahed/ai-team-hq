import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { handleRequest } from "../supabase/functions/muse-bridge/index.ts";

const SECRET = "test-proposal-bridge-secret";
const AG_SECRET = "test-proposal-antigravity-secret";
const SERVICE = "test-proposal-service-key";
const CRITERIA_KEYS = [
  "goal_why_now", "room_fit", "scope_exact", "workspace_access_files",
  "external_action_explicit", "artifact_verifiable", "acceptance_measurable",
  "executor_reviewer_independent", "risks_permissions",
  "cost_time_dependencies", "duplicate_checked", "evidence_sources",
  "no_secrets", "stop_conditions", "no_allow_always",
];

function clone(value) {
  return value == null ? value : structuredClone(value);
}
class Query {
  constructor(db, table) {
    this.db = db;
    this.table = table;
    this.filters = [];
    this.orders = [];
    this.limitN = null;
  }
  select() { return this; }
  eq(col, value) { this.filters.push((row) => row[col] === value); return this; }
  or(expr) {
    (this.db.__orFilters = this.db.__orFilters || []).push(expr);
    const clauses = expr.split(",").map((part) => {
      const m = part.match(/^([a-z_]+)\.eq\.(.+)$/);
      assert.ok(m, "or clause shape: " + part);
      return (row) => String(row[m[1]]) === m[2];
    });
    this.filters.push((row) => clauses.some((fn) => fn(row)));
    return this;
  }
  in(col, values) {
    this.filters.push((row) => values.includes(row[col]));
    return this;
  }
  order(col, opts = {}) {
    this.orders.push({ col, ascending: opts.ascending !== false });
    return this;
  }
  limit(n) { this.limitN = n; return this; }
  execute() {
    let rows = (this.db[this.table] || []).filter((row) =>
      this.filters.every((fn) => fn(row)));
    for (const { col, ascending } of [...this.orders].reverse()) {
      rows = rows.slice().sort((a, b) =>
        String(a[col]).localeCompare(String(b[col])) * (ascending ? 1 : -1));
    }
    if (this.limitN != null) rows = rows.slice(0, this.limitN);
    return { data: clone(rows), error: null };
  }
  then(resolve, reject) {
    return Promise.resolve().then(() => this.execute()).then(resolve, reject);
  }
}

function hashArgs(args) {
  return createHash("sha256").update(JSON.stringify(args)).digest("hex");
}
function chooseGate(proposer, executor, reviewer) {
  return ["muse", "instinct", "instinct-2", "antigravity"]
    .find((id) => ![proposer, executor, reviewer].includes(id)) || "";
}
function makeDb() {
  const db = {
    seq: 0,
    task_proposals: [],
    task_proposal_evidence_events: [],
    task_evidence_events: [],
    tasks: [],
    migrationMissing: false,
    evidenceFails: false,
  };
  function logProposal(proposal, actor, action, outcome, errorCode, decision, summary) {
    const event = {
      id: `proposal-evidence-${++db.seq}`,
      proposal_id: proposal?.id || null,
      attempted_proposal_id: proposal?.id || summary?.attemptedId || "unknown",
      project_id: proposal?.project_id || null,
      actor_seat_id: actor,
      actor_label: actor,
      action,
      outcome,
      error_code: outcome === "success" ? "" : errorCode,
      decision: decision || "",
      proposal_version: proposal?.proposal_version ?? summary?.version ?? null,
      content_hash: proposal?.content_hash || summary?.hash || "",
      converted_task_id: proposal?.converted_task_id || null,
      summary: typeof summary === "string" ? summary : "حدث اختبار",
      occurred_at: `2026-12-24T18:${String(db.seq).padStart(2, "0")}:00.000Z`,
    };
    db.task_proposal_evidence_events.push(event);
    return clone(event);
  }
  db.client = {
    from(table) {
      const query = new Query(db, table);
      return { select: () => query.select() };
    },
    async rpc(name, args) {
      if (db.migrationMissing && name.includes("proposal")) {
        return { data: null, error: { message: `${name} does not exist in schema cache` } };
      }
      if (name === "record_hq_task_proposal_evidence") {
        if (db.evidenceFails) {
          return { data: null, error: { message: "evidence insert failed" } };
        }
        const proposal = db.task_proposals.find((item) =>
          item.id === args.p_attempted_proposal_id) || null;
        const event = logProposal(
          proposal, args.p_actor_seat_id, args.p_action, args.p_outcome,
          args.p_error_code, args.p_decision, {
            attemptedId: args.p_attempted_proposal_id,
            version: args.p_proposal_version,
            hash: args.p_content_hash,
          });
        event.summary = args.p_summary;
        event.attempted_proposal_id = args.p_attempted_proposal_id;
        return { data: event, error: null };
      }
      if (name === "record_hq_task_evidence") {
        const event = {
          id: `task-evidence-${++db.seq}`,
          task_id: null,
          attempted_task_id: args.p_attempted_task_id,
          actor_seat_id: args.p_actor_seat_id,
          action: args.p_action,
          outcome: args.p_outcome,
          error_code: args.p_error_code,
          occurred_at: "2026-12-24T18:30:00.000Z",
        };
        db.task_evidence_events.push(event);
        return { data: event, error: null };
      }
      if (name === "claim_hq_task") {
        const task = db.tasks.find((item) => item.id === args.p_task_id);
        if (!task) return { data: null, error: { message: "task_not_found" } };
        return { data: clone(task), error: null };
      }
      if (name === "create_hq_task_proposal") {
        const existingClient = db.task_proposals.find((item) =>
          item.proposer_seat_id === args.p_proposer_seat_id &&
          item.client_request_id === args.p_client_request_id);
        if (existingClient) return { data: clone(existingClient), error: null };
        const duplicate = db.task_proposals.some((item) =>
          item.project_id === args.p_project_id &&
          item.title === args.p_title &&
          item.executor_seat_id === args.p_executor_seat_id &&
          !["president_rejected", "ali_rejected"].includes(item.status));
        if (duplicate) {
          return { data: null, error: { message: "proposal_duplicate_existing" } };
        }
        const gate = chooseGate(
          args.p_proposer_seat_id, args.p_executor_seat_id,
          args.p_reviewer_seat_id);
        if (!gate) {
          return { data: null, error: { message: "proposal_no_independent_gate_reviewer" } };
        }
        const proposal = {
          id: `11111111-1111-4111-8111-${String(++db.seq).padStart(12, "0")}`,
          client_request_id: args.p_client_request_id,
          project_id: args.p_project_id,
          proposer_seat_id: args.p_proposer_seat_id,
          title: args.p_title,
          goal: args.p_goal,
          why_now: args.p_why_now,
          description: args.p_description,
          acceptance_criteria: args.p_acceptance_criteria,
          scope_kind: args.p_scope_kind,
          workspace_path: args.p_workspace_path,
          workspace_access: args.p_workspace_access,
          scope_files: args.p_scope_files,
          external_action_mode: args.p_external_action_mode,
          external_actions: args.p_external_actions,
          expected_result: args.p_expected_result,
          artifact_plan: args.p_artifact_plan,
          executor_seat_id: args.p_executor_seat_id,
          reviewer_seat_id: args.p_reviewer_seat_id,
          gate_reviewer_seat_id: gate,
          risks: args.p_risks,
          permissions_needed: args.p_permissions_needed,
          cost_estimate: args.p_cost_estimate,
          time_estimate: args.p_time_estimate,
          dependencies: args.p_dependencies,
          evidence_sources: args.p_evidence_sources,
          unknowns: args.p_unknowns,
          stop_conditions: args.p_stop_conditions,
          no_allow_always_ack: args.p_no_allow_always_ack,
          status: "awaiting_president",
          proposal_version: 1,
          content_hash: hashArgs(args),
          automated_checks: CRITERIA_KEYS.map((key) => ({
            key, status: "needs_president", detail: "فحص صيغي",
          })),
          president_decision: "", president_checklist: [], president_note: "",
          president_reviewed_version: null, president_reviewed_hash: "",
          president_reviewed_at: null,
          ali_decision: "", ali_note: "", ali_reviewed_version: null,
          ali_reviewed_hash: "", ali_decided_at: null,
          converted_task_id: null, converted_at: null,
          created_at: "2026-12-24T18:00:00.000Z",
          updated_at: "2026-12-24T18:00:00.000Z",
        };
        db.task_proposals.push(proposal);
        logProposal(proposal, args.p_proposer_seat_id,
          "automated_validation", "success", "", "", "تحقق آلي ناجح");
        logProposal(proposal, args.p_proposer_seat_id,
          "create", "success", "", "", "إنشاء اقتراح عند الرئيس");
        return { data: clone(proposal), error: null };
      }
      if (name === "update_hq_task_proposal") {
        const proposal = db.task_proposals.find((item) =>
          item.id === args.p_proposal_id);
        if (!proposal) return { data: null, error: { message: "proposal_not_found" } };
        if (proposal.proposer_seat_id !== args.p_proposer_seat_id) {
          return { data: null, error: { message: "proposal_not_proposer" } };
        }
        if (proposal.status === "approved_task_created") {
          return { data: null, error: { message: "proposal_already_converted" } };
        }
        if (args.p_expected_version !== proposal.proposal_version ||
            args.p_expected_hash !== proposal.content_hash) {
          return { data: null, error: { message: "proposal_version_mismatch" } };
        }
        proposal.title = args.p_title;
        proposal.description = args.p_description;
        proposal.executor_seat_id = args.p_executor_seat_id;
        proposal.reviewer_seat_id = args.p_reviewer_seat_id;
        proposal.gate_reviewer_seat_id = chooseGate(
          proposal.proposer_seat_id, proposal.executor_seat_id,
          proposal.reviewer_seat_id);
        proposal.status = "awaiting_president";
        proposal.proposal_version += 1;
        proposal.content_hash = hashArgs(args);
        proposal.president_decision = "";
        proposal.president_checklist = [];
        proposal.president_note = "";
        proposal.president_reviewed_version = null;
        proposal.president_reviewed_hash = "";
        proposal.ali_decision = "";
        proposal.ali_note = "";
        logProposal(proposal, args.p_proposer_seat_id,
          "automated_validation", "success", "", "", "تحقق النسخة المعدلة");
        logProposal(proposal, args.p_proposer_seat_id,
          "edit", "success", "", "", "تعديل أبطل التمرير السابق");
        return { data: clone(proposal), error: null };
      }
      if (name === "review_hq_task_proposal") {
        const proposal = db.task_proposals.find((item) =>
          item.id === args.p_proposal_id);
        if (!proposal) return { data: null, error: { message: "proposal_not_found" } };
        if (args.p_gate_reviewer_seat_id === proposal.proposer_seat_id) {
          return { data: null, error: { message: "proposal_self_review_forbidden" } };
        }
        if ([proposal.executor_seat_id, proposal.reviewer_seat_id]
          .includes(args.p_gate_reviewer_seat_id)) {
          return { data: null, error: { message: "proposal_gate_reviewer_conflict" } };
        }
        if (args.p_gate_reviewer_seat_id !== proposal.gate_reviewer_seat_id) {
          return { data: null, error: { message: "proposal_gate_reviewer_mismatch" } };
        }
        if (proposal.status !== "awaiting_president") {
          return { data: null, error: { message: "proposal_not_awaiting_president" } };
        }
        if (args.p_expected_version !== proposal.proposal_version ||
            args.p_expected_hash !== proposal.content_hash) {
          return { data: null, error: { message: "proposal_version_mismatch" } };
        }
        proposal.status = args.p_decision === "pass" ? "awaiting_ali"
          : args.p_decision === "changes"
            ? "president_changes_requested" : "president_rejected";
        proposal.president_decision = args.p_decision;
        proposal.president_checklist = clone(args.p_checklist);
        proposal.president_note = args.p_note;
        proposal.president_reviewed_version = proposal.proposal_version;
        proposal.president_reviewed_hash = proposal.content_hash;
        proposal.president_reviewed_at = "2026-12-24T18:10:00.000Z";
        logProposal(proposal, args.p_gate_reviewer_seat_id,
          "president_review", "success", "", args.p_decision,
          "قرار مراجع البوابة على النسخة الدقيقة");
        return { data: clone(proposal), error: null };
      }
      return { data: null, error: { message: `unknown rpc ${name}` } };
    },
  };
  return db;
}
function deps(db) {
  return {
    env: {
      MUSE_BRIDGE_SECRET: SECRET,
      ANTIGRAVITY_BRIDGE_SECRET: AG_SECRET,
      SUPABASE_URL: "https://example.invalid",
      SUPABASE_SERVICE_ROLE_KEY: SERVICE,
    },
    createClient: async () => db.client,
  };
}
function req(body, secret = SECRET) {
  return new Request("https://example.invalid/functions/v1/muse-bridge", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-bridge-secret": secret,
    },
    body: JSON.stringify(body),
  });
}
function validProposal(overrides = {}) {
  return {
    client_request_id: "bridge-proposal-0001",
    project_id: "general",
    title: "تدقيق بوابة اقتراحات المهام",
    goal: "إثبات أن اقتراح العضو لا يصل إلى Ali قبل تحقق آلي ومراجعة رئيس مستقلة.",
    why_now: "لأن الفريق بدأ يقترح مهام تنفيذية ونحتاج بوابة ثابتة قبل أول مهمة حقيقية.",
    description: "فحص سير الاقتراح داخل المقر فقط من الإنشاء حتى قرار Ali، بلا ملفات وبلا أي فعل خارجي أثناء المراجعة.",
    acceptance_criteria: "1) كل حالات الرفض المطلوبة ترجع أكوادًا دقيقة في الاختبارات.\n2) اعتماد Ali مرتين ينشئ مهمة واحدة فقط وGO المراجع على النسخة الدقيقة.",
    scope_kind: "internal",
    workspace_path: "",
    workspace_access: "none",
    scope_files: "حدود الفحص: بطاقة الاقتراح وسجل أدلتها داخل المقر فقط.",
    external_action_mode: "none",
    external_actions: "",
    expected_result: "تقرير قبول قصير يثبت البوابة وعدم إنشاء مهمة قبل اعتماد Ali.",
    artifact_plan: "artifact مرجع hq-proposal-acceptance ونسخة v1 مع بصمة hash لنتائج الاختبار.",
    executor_seat_id: "gemini",
    reviewer_seat_id: "antigravity",
    risks: "خطر الخلط بين تمرير الرئيس واعتماد التنفيذ، وخطر تكرار المهمة عند إعادة الاعتماد.",
    permissions_needed: "لا صلاحيات إضافية؛ قراءة بطاقة الاقتراح وسجل الأدلة داخل المقر فقط.",
    cost_estimate: "0 دولار — مجاني داخل المقر",
    time_estimate: "45 دقيقة للفحص والمراجعة",
    dependencies: "لا اعتماديات خارجية؛ يعتمد على بطاقة الاعتماد وسجل الأدلة الحاليين.",
    evidence_sources: "دليل داخلي: سجل أدلة الاقتراح الخام ونتائج الاختبارات المحلية بلا مصدر خارجي.",
    unknowns: "غير مثبت بعد: سلوك SQL الحي على Supabase حتى اختبار القبول بعد التطبيق.",
    stop_conditions: "توقف وارجع إلى Ali فورًا إذا احتاج الفحص فولدرًا أو فعلًا خارجيًا أو توسع النطاق.",
    no_allow_always_ack: true,
    ...overrides,
  };
}
function checklist(decision = "pass") {
  return CRITERIA_KEYS.map((key) => ({
    key,
    verdict: decision !== "pass" && key === "risks_permissions" ? "fail" : "pass",
    note: decision !== "pass" && key === "risks_permissions"
      ? "المخاطر لا تغطي صلاحية أوسع من الحاجة؛ ضيّقها واذكر حد الإيقاف."
      : "فحصت الدليل المكتوب في البطاقة لهذا المعيار على النسخة الحالية.",
  }));
}
async function createProposal(db, seatId, proposal = validProposal(), secret = SECRET) {
  const res = await handleRequest(req({
    action: "proposal_create",
    seat_id: seatId,
    proposer_seat_id: "muse",
    proposal,
  }, secret), deps(db));
  return { res, body: await res.json() };
}

test("proposal_create uses seat secret identity and waits for president", async () => {
  const db = makeDb();
  const { res, body } = await createProposal(db, "instinct");
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.proposal.proposer_seat_id, "instinct");
  assert.equal(body.proposal.gate_reviewer_seat_id, "muse");
  assert.equal(body.proposal.status, "awaiting_president");
  assert.equal(body.proposal.converted_task_id, null);
  assert.equal(body.evidence_logged, true);
  assert.deepEqual(body.evidence_events.map((event) => event.action),
    ["automated_validation", "create"]);
  assert.match(body.proposal_gate.rule, /not a task and is not claimable/);
  assert.equal(db.tasks.length, 0);
});

test("invalid proposals return detailed criteria and record rejected evidence", async () => {
  const db = makeDb();
  let result = await createProposal(db, "instinct", validProposal({
    goal: "قصير",
    external_action_mode: "none",
    external_actions: "إرسال بريد خارجي إلى عميل بعد المراجعة",
    workspace_path: "D:\\Ali Things\\antigravity-test",
    workspace_access: "none",
    reviewer_seat_id: "gemini",
  }));
  assert.equal(result.res.status, 400);
  const codes = result.body.validation_errors.map((error) => error.code);
  assert.ok(codes.includes("proposal_goal_why_now_invalid"));
  assert.ok(codes.includes("proposal_external_action_explicit_invalid"));
  assert.ok(codes.includes("proposal_workspace_access_files_invalid"));
  assert.ok(codes.includes("proposal_reviewer_is_executor"));
  assert.equal(result.body.evidence_logged, true);
  assert.equal(db.task_proposals.length, 0);
  assert.deepEqual(db.task_proposal_evidence_events.map((event) =>
    [event.action, event.outcome]), [
    ["automated_validation", "rejected"],
    ["create", "rejected"],
  ]);

  result = await createProposal(db, "instinct", validProposal({
    client_request_id: "bridge-proposal-duplicate",
  }));
  assert.equal(result.res.status, 200);
  result = await createProposal(db, "instinct-2", validProposal({
    client_request_id: "bridge-proposal-duplicate-2",
  }));
  assert.equal(result.res.status, 409);
  assert.equal(result.body.error, "proposal_duplicate_existing");
  assert.equal(db.task_proposals.length, 1);
  assert.ok(db.task_proposal_evidence_events.some((event) =>
    event.action === "automated_validation" &&
    event.outcome === "rejected" &&
    event.error_code === "proposal_duplicate_existing"));
});

test("antigravity executor proposal with free scope is rejected at gate", async () => {
  const db = makeDb();
  const result = await createProposal(db, "instinct", validProposal({
    executor_seat_id: "antigravity", reviewer_seat_id: "instinct-2",
    scope_kind: "execution",
    workspace_path: "D:\\Ali Things\\antigravity-test",
    workspace_access: "edit", scope_files: "index.html فقط",
  }));
  assert.equal(result.res.status, 400, JSON.stringify(result.body));
  assert.ok((result.body.validation_errors || []).some((e) =>
    e.code === "proposal_scope_exact_invalid"));
  assert.equal(db.task_proposals.length, 0);
});

test("Muse cannot pass own proposal; deputy pass then edit invalidates it", async () => {
  const db = makeDb();
  const created = await createProposal(db, "muse");
  assert.equal(created.res.status, 200, JSON.stringify(created.body));
  const proposal = created.body.proposal;
  assert.equal(proposal.proposer_seat_id, "muse");
  assert.equal(proposal.gate_reviewer_seat_id, "instinct");

  let res = await handleRequest(req({
    action: "proposal_review", seat_id: "muse",
    proposal_id: proposal.id, decision: "pass",
    expected_version: proposal.proposal_version,
    expected_hash: proposal.content_hash,
    checklist: checklist("pass"),
    note: "أمرر اقتراحي بنفسي وهذا يجب أن يُرفض.",
  }), deps(db));
  let body = await res.json();
  assert.equal(res.status, 403);
  assert.equal(body.error, "proposal_self_review_forbidden");
  assert.equal(db.task_proposals[0].status, "awaiting_president");

  res = await handleRequest(req({
    action: "proposal_review", seat_id: "instinct-2",
    proposal_id: proposal.id, decision: "pass",
    expected_version: proposal.proposal_version,
    expected_hash: proposal.content_hash,
    checklist: checklist("pass"),
    note: "أنا لست نائب البوابة المعين لهذا الاقتراح.",
  }), deps(db));
  body = await res.json();
  assert.equal(res.status, 403);
  assert.equal(body.error, "proposal_gate_reviewer_mismatch");

  res = await handleRequest(req({
    action: "proposal_review", seat_id: "instinct",
    proposal_id: proposal.id, decision: "pass",
    expected_version: proposal.proposal_version,
    expected_hash: proposal.content_hash,
    checklist: checklist("pass"),
    note: "فحصت المعايير الخمسة عشر على النسخة والبصمة الحاليتين وأمررها لAli.",
  }), deps(db));
  body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.proposal.status, "awaiting_ali");
  assert.equal(body.evidence_logged, true);

  res = await handleRequest(req({
    action: "proposal_update", seat_id: "muse",
    proposal_id: proposal.id,
    expected_version: proposal.proposal_version,
    expected_hash: proposal.content_hash,
    proposal: validProposal({
      title: "تدقيق بوابة اقتراحات المهام بعد تعديل",
      description: "فحص معدل لسير الاقتراح داخل المقر فقط بعد تمرير النائب، بلا ملفات وبلا فعل خارجي أثناء المراجعة.",
    }),
  }), deps(db));
  body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.proposal.status, "awaiting_president");
  assert.equal(body.proposal.proposal_version, 2);
  assert.equal(body.proposal.president_decision, "");
  assert.notEqual(body.proposal.content_hash, proposal.content_hash);

  res = await handleRequest(req({
    action: "proposal_review", seat_id: "instinct",
    proposal_id: proposal.id, decision: "pass",
    expected_version: proposal.proposal_version,
    expected_hash: proposal.content_hash,
    checklist: checklist("pass"),
    note: "تمرير نسخة قديمة بعد التعديل يجب أن يُرفض بالبصمة.",
  }), deps(db));
  body = await res.json();
  assert.equal(res.status, 409);
  assert.equal(body.error, "proposal_version_mismatch");
  assert.ok(db.task_proposal_evidence_events.some((event) =>
    event.action === "president_review" && event.outcome === "rejected" &&
    event.error_code === "proposal_self_review_forbidden"));
  assert.ok(db.task_proposal_evidence_events.some((event) =>
    event.action === "edit" && event.outcome === "success" &&
    event.proposal_version === 2));
});

test("president changes/reject need failed criterion and reasons; edit returns to gate", async () => {
  const db = makeDb();
  const created = await createProposal(db, "instinct");
  const proposal = created.body.proposal;

  let res = await handleRequest(req({
    action: "proposal_review", seat_id: "muse",
    proposal_id: proposal.id, decision: "changes",
    expected_version: 1, expected_hash: proposal.content_hash,
    checklist: checklist("pass"),
    note: "طلب تعديل بلا معيار فاشل يجب أن يُرفض.",
  }), deps(db));
  let body = await res.json();
  assert.equal(res.status, 400);
  assert.equal(body.error, "proposal_president_reason_required");

  res = await handleRequest(req({
    action: "proposal_review", seat_id: "muse",
    proposal_id: proposal.id, decision: "changes",
    expected_version: 1, expected_hash: proposal.content_hash,
    checklist: checklist("changes"),
    note: "ضيّق المخاطر والصلاحيات واذكر ما يحدث عند أول توسع في النطاق.",
  }), deps(db));
  body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.proposal.status, "president_changes_requested");

  res = await handleRequest(req({
    action: "proposal_update", seat_id: "instinct",
    proposal_id: proposal.id,
    expected_version: 1, expected_hash: proposal.content_hash,
    proposal: validProposal({
      risks: "خطر الخلط بين التمرير والاعتماد وتكرار المهمة وتوسع الصلاحية؛ كل توسع يوقف العمل ويرجع لAli.",
    }),
  }), deps(db));
  body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.proposal.status, "awaiting_president");
  assert.equal(body.proposal.proposal_version, 2);

  res = await handleRequest(req({
    action: "proposal_review", seat_id: "muse",
    proposal_id: proposal.id, decision: "reject",
    expected_version: 2, expected_hash: body.proposal.content_hash,
    checklist: checklist("reject"),
    note: "الهدف مكرر مع عمل قائم والمخاطر أعلى من قيمة الاقتراح الآن.",
  }), deps(db));
  body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.proposal.status, "president_rejected");
  assert.equal(db.tasks.length, 0);
});

test("proposal cannot be claimed or converted by a member before Ali approval", async () => {
  const db = makeDb();
  const created = await createProposal(db, "instinct");
  const proposal = created.body.proposal;

  let res = await handleRequest(req({
    action: "task_claim", seat_id: "instinct", task_id: proposal.id,
  }), deps(db));
  let body = await res.json();
  assert.equal(res.status, 404);
  assert.equal(body.error, "task_not_found");
  assert.equal(body.evidence_logged, true);
  assert.ok(db.task_evidence_events.some((event) =>
    event.attempted_task_id === proposal.id &&
    event.action === "claim" && event.outcome === "rejected" &&
    event.error_code === "task_not_found"));

  res = await handleRequest(req({
    action: "proposal_decide", seat_id: "muse",
    proposal_id: proposal.id, decision: "approve",
  }), deps(db));
  body = await res.json();
  assert.equal(res.status, 400);
  assert.equal(body.error, "unknown_action");
  assert.equal(db.task_proposals[0].status, "awaiting_president");
  assert.equal(db.tasks.length, 0);
});

test("proposal_list is role-scoped and carries evidence", async () => {
  const db = makeDb();
  const created = await createProposal(db, "instinct");
  assert.equal(created.res.status, 200);

  let res = await handleRequest(req({
    action: "proposal_list", seat_id: "instinct-2",
  }), deps(db));
  let body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.proposals.length, 0);
  assert.equal(body.counts.awaiting_president, 0);
  assert.deepEqual(db.__orFilters,
    ["proposer_seat_id.eq.instinct-2,gate_reviewer_seat_id.eq.instinct-2"],
    "role filter is pushed into the query itself, before limit");

  res = await handleRequest(req({
    action: "proposal_list", seat_id: "muse",
  }), deps(db));
  body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.role, "president_oversight");
  assert.equal(body.proposals.length, 1);
  assert.equal(body.counts.awaiting_president, 1);
  assert.equal(body.counts.awaiting_ali, 0);
  assert.deepEqual(body.proposals[0].evidence.map((event) => event.action),
    ["automated_validation", "create"]);

  res = await handleRequest(req({
    action: "proposal_list", seat_id: "instinct",
  }), deps(db));
  body = await res.json();
  assert.equal(body.proposals.length, 1);
  assert.equal(db.__orFilters.length, 2,
    "president oversight list adds no role or-filter");
});

test("proposal actions require the seat secret and report missing migration honestly", async () => {
  const db = makeDb();
  let res = await handleRequest(req({
    action: "proposal_create", seat_id: "muse", proposal: validProposal(),
  }, AG_SECRET), deps(db));
  let body = await res.json();
  assert.equal(res.status, 401);
  assert.equal(body.error, "unauthorized");
  assert.equal(db.task_proposals.length, 0);

  db.migrationMissing = true;
  const created = await createProposal(db, "instinct");
  assert.equal(created.res.status, 503);
  assert.equal(created.body.error, "task_proposals_migration_required");
  assert.equal(created.body.evidence_logged, false);
  assert.equal(created.body.evidence_warning, "evidence_log_failed");
  assert.equal(db.task_proposals.length, 0);
  assert.equal(db.tasks.length, 0);
});
