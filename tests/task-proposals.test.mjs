import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

function loadProposals() {
  const context = { console, Intl, Date, module: { exports: {} } };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(readFileSync("task-proposals.js", "utf8"), context, {
    filename: "task-proposals.js",
  });
  return context.module.exports;
}
const proposals = loadProposals();

const seats = [
  { id: "muse", connectionStatus: "connected", enabled: true },
  { id: "gemini", connectionStatus: "connected", enabled: true },
  { id: "instinct", connectionStatus: "connected", enabled: true },
  { id: "instinct-2", connectionStatus: "connected", enabled: true },
  { id: "antigravity", connectionStatus: "connected", enabled: true },
  { id: "chatgpt", connectionStatus: "unconnected", enabled: true },
  { id: "claude", connectionStatus: "unconnected", enabled: true },
];
const projects = [{ id: "general" }, { id: "scholarship-radar" }];

function validProposal(overrides = {}) {
  return {
    clientRequestId: "proposal-test-0001",
    roomId: "general",
    title: "تدقيق بوابة اقتراحات المهام",
    goal: "إثبات أن اقتراح العضو لا يصل إلى Ali قبل تحقق آلي ومراجعة رئيس مستقلة.",
    whyNow: "لأن الفريق بدأ يقترح مهام تنفيذية ونحتاج بوابة ثابتة قبل أول مهمة حقيقية.",
    description: "فحص سير الاقتراح داخل المقر فقط من الإنشاء حتى قرار Ali، بلا ملفات وبلا أي فعل خارجي أثناء المراجعة.",
    acceptanceCriteria: "1) كل حالات الرفض المطلوبة ترجع أكوادًا دقيقة في الاختبارات.\n2) اعتماد Ali مرتين ينشئ مهمة واحدة فقط وGO المراجع على النسخة الدقيقة.",
    scopeKind: "internal",
    workspacePath: "",
    workspaceAccess: "none",
    scopeFiles: "حدود الفحص: بطاقة الاقتراح وسجل أدلتها داخل المقر فقط.",
    externalActionMode: "none",
    externalActions: "",
    expectedResult: "تقرير قبول قصير يثبت البوابة وعدم إنشاء مهمة قبل اعتماد Ali.",
    artifactPlan: "artifact مرجع hq-proposal-acceptance ونسخة v1 مع بصمة hash لنتائج الاختبار.",
    executorSeatId: "instinct",
    reviewerSeatId: "instinct-2",
    risks: "خطر الخلط بين تمرير الرئيس واعتماد التنفيذ، وخطر تكرار المهمة عند إعادة الاعتماد.",
    permissionsNeeded: "لا صلاحيات إضافية؛ قراءة بطاقة الاقتراح وسجل الأدلة داخل المقر فقط.",
    costEstimate: "0 دولار — مجاني داخل المقر",
    timeEstimate: "45 دقيقة للفحص والمراجعة",
    dependencies: "لا اعتماديات خارجية؛ يعتمد على بطاقة الاعتماد وسجل الأدلة الحاليين.",
    evidenceSources: "دليل داخلي: سجل أدلة الاقتراح الخام ونتائج الاختبارات المحلية بلا مصدر خارجي.",
    unknowns: "غير مثبت بعد: سلوك SQL الحي على Supabase حتى اختبار القبول بعد التطبيق.",
    stopConditions: "توقف وارجع إلى Ali فورًا إذا احتاج الفحص فولدرًا أو فعلًا خارجيًا أو توسع النطاق.",
    noAllowAlwaysAck: true,
    ...overrides,
  };
}
function validate(input, context = {}) {
  return proposals.validateProposal(input, {
    proposerSeatId: "gemini",
    seats,
    projects,
    existingProposals: [],
    existingTasks: [],
    ...context,
  });
}
function codes(result) {
  return result.errors.map((error) => error.code);
}

test("valid member proposal passes format checks and goes to president, not Ali", () => {
  const result = validate(validProposal());
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.gateReviewerSeatId, "muse");
  assert.equal(result.checks.length, 15);
  assert.ok(result.checks.every((check) => check.status !== "fail"));
  assert.ok(result.checks.some((check) => check.status === "needs_president"));
  assert.match(
    result.checks.find((check) => check.key === "goal_why_now").detail,
    /الجودة والأولوية حكم الرئيس/,
  );
  assert.match(result.contentHash, /^fnv1a64:[0-9a-f]{16}$/);
});

test("incomplete, placeholder, unmeasurable, and secret proposals are rejected", () => {
  let result = validate(validProposal({ goal: "هدف قصير", whyNow: "لاحقًا" }));
  assert.equal(result.ok, false);
  assert.ok(codes(result).includes("proposal_goal_why_now_invalid"));

  result = validate(validProposal({
    acceptanceCriteria: "النتيجة تكون جيدة ومقبولة عمومًا بلا أي حد واضح للحكم عليها.",
  }));
  assert.ok(codes(result).includes("proposal_acceptance_measurable_invalid"));

  result = validate(validProposal({
    evidenceSources: "المصدر الداخلي مع api_key=supersecretvalue123 ولا يجب أن يمر.",
  }));
  assert.ok(codes(result).includes("proposal_no_secrets_invalid"));

  result = validate(validProposal({
    artifactPlan: "سنعرف النتيجة عندما نراها ولا يوجد شيء محدد للتسليم أو الفحص لاحقًا.",
    expectedResult: "نتيجة عامة",
  }));
  assert.ok(codes(result).includes("proposal_artifact_verifiable_invalid"));
});

test("undeclared external action and folder/access mismatches are rejected", () => {
  let result = validate(validProposal({
    externalActionMode: "none",
    externalActions: "إرسال بريد إلى عميل خارجي بعد المراجعة",
  }));
  assert.ok(codes(result).includes("proposal_external_action_explicit_invalid"));
  assert.ok(codes(result).includes("proposal_scope_exact_invalid"));

  result = validate(validProposal({
    scopeKind: "execution",
    workspacePath: "D:\\Ali Things\\antigravity-test",
    workspaceAccess: "none",
    scopeFiles: "index.html",
  }));
  assert.ok(codes(result).includes("proposal_workspace_access_files_invalid"));

  result = validate(validProposal({
    scopeKind: "execution",
    workspacePath: "",
    workspaceAccess: "edit",
    scopeFiles: "",
  }));
  assert.ok(codes(result).includes("proposal_workspace_access_files_invalid"));

  result = validate(validProposal({
    scopeKind: "execution",
    externalActionMode: "declared",
    externalActions: "نشر",
    scopeFiles: "حدود النشر فقط",
  }));
  assert.ok(codes(result).includes("proposal_external_action_explicit_invalid"));
});

test("antigravity executor proposal needs strict scope_files and no external action", () => {
  const base = {
    executorSeatId: "antigravity", reviewerSeatId: "instinct",
    scopeKind: "execution",
    workspacePath: "D:\\Ali Things\\antigravity-test",
    workspaceAccess: "edit",
  };
  let result = validate(validProposal({ ...base, scopeFiles: "index.html فقط" }));
  assert.equal(result.ok, false);
  assert.ok(codes(result).includes("proposal_scope_exact_invalid"),
    "free-text scope_files rejected at proposal gate, not after Ali approval");
  result = validate(validProposal({ ...base, scopeFiles: ".env" }));
  assert.ok(codes(result).includes("proposal_scope_exact_invalid"));
  result = validate(validProposal({ ...base, scopeFiles: "index.html",
    externalActionMode: "declared",
    externalActions: "إرسال بريد خارجي إلى عميل محدد بعد اعتماد Ali للمهمة" }));
  assert.ok(codes(result).includes("proposal_scope_exact_invalid"),
    "external action ban for antigravity executor stays at proposal gate");
  result = validate(validProposal({ ...base, scopeKind: "internal",
    workspacePath: "", workspaceAccess: "none", scopeFiles: "index.html" }));
  assert.ok(codes(result).includes("proposal_scope_exact_invalid"));
  result = validate(validProposal({ ...base,
    scopeFiles: "index.html\nsrc/**" }));
  assert.equal(result.ok, true, JSON.stringify(result.errors));
});

test("reviewer equals executor, disconnected seats, and missing deputy are rejected", () => {
  let result = validate(validProposal({ reviewerSeatId: "instinct" }));
  assert.equal(result.ok, false);
  assert.ok(codes(result).includes("proposal_executor_reviewer_independent_invalid"));

  result = validate(validProposal({ executorSeatId: "chatgpt" }));
  assert.equal(result.ok, false);
  assert.ok(codes(result).includes("proposal_executor_reviewer_independent_invalid"));

  const noDeputySeats = seats.map((seat) => seat.id === "antigravity"
    ? { ...seat, connectionStatus: "unconnected" } : seat);
  result = proposals.validateProposal(validProposal({
    executorSeatId: "instinct",
    reviewerSeatId: "instinct-2",
  }), {
    proposerSeatId: "muse",
    seats: noDeputySeats,
    projects,
    existingProposals: [],
    existingTasks: [],
  });
  assert.equal(result.ok, false);
  assert.equal(result.gateReviewerSeatId, "");
  assert.ok(codes(result).includes("proposal_executor_reviewer_independent_invalid"));
});

test("Muse proposal gets an independent deputy and never self-review", () => {
  let result = proposals.validateProposal(validProposal(), {
    proposerSeatId: "muse", seats, projects,
    existingProposals: [], existingTasks: [],
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  // المنفذ instinct ومراجع النتيجة instinct-2، فالنائب التالي antigravity.
  assert.equal(result.gateReviewerSeatId, "antigravity");

  result = proposals.validateProposal(validProposal({
    executorSeatId: "gemini",
    reviewerSeatId: "antigravity",
  }), {
    proposerSeatId: "muse", seats, projects,
    existingProposals: [], existingTasks: [],
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.gateReviewerSeatId, "instinct");

  result = proposals.validateProposal(validProposal({
    executorSeatId: "muse",
    reviewerSeatId: "instinct",
  }), {
    proposerSeatId: "gemini", seats, projects,
    existingProposals: [], existingTasks: [],
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.gateReviewerSeatId, "instinct-2");
});

test("exact duplicate proposal/task is rejected; near duplicate is president work", () => {
  const existing = {
    ...validProposal(),
    id: "proposal-existing",
    proposerSeatId: "instinct",
    status: "awaiting_president",
  };
  let result = validate(validProposal(), { existingProposals: [existing] });
  assert.equal(result.ok, false);
  assert.ok(codes(result).includes("proposal_duplicate_checked_invalid"));

  result = validate(validProposal(), {
    existingTasks: [{
      id: "task-existing", roomId: "general",
      title: "تدقيق بوابة اقتراحات المهام",
      assignee: "instinct", status: "مسندة",
    }],
  });
  assert.equal(result.ok, false);
  assert.ok(codes(result).includes("proposal_duplicate_checked_invalid"));

  result = validate(validProposal({
    title: "تدقيق بوابة اقتراحات مهام الفريق",
    scopeFiles: "حدود مختلفة تمامًا لفحص العنوان القريب فقط داخل المقر.",
  }), { existingProposals: [existing] });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.match(
    result.checks.find((check) => check.key === "duplicate_checked").detail,
    /عنوان قريب|التكرار المعنوي/,
  );
});

test("president checklist is complete, evidenced, and cannot pass a failure", () => {
  const passChecklist = proposals.CRITERIA.map((criterion) => ({
    key: criterion.key,
    verdict: "pass",
    note: "فحصت الدليل المكتوب في البطاقة لهذا المعيار.",
  }));
  assert.equal(
    proposals.validatePresidentChecklist(passChecklist, "pass").ok, true);

  const failed = passChecklist.map((item) => item.key === "risks_permissions"
    ? { ...item, verdict: "fail", note: "المخاطر لا تغطي صلاحية النشر المطلوبة." }
    : item);
  let result = proposals.validatePresidentChecklist(failed, "pass");
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) =>
    error.code === "president_cannot_pass_failed_criterion"));
  assert.equal(
    proposals.validatePresidentChecklist(failed, "changes").ok, true);
  assert.equal(
    proposals.validatePresidentChecklist(failed, "reject").ok, true);

  result = proposals.validatePresidentChecklist(passChecklist, "changes");
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) =>
    error.code === "president_reason_required"));

  result = proposals.validatePresidentChecklist(
    passChecklist.slice(0, 14), "pass");
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) =>
    error.code === "president_checklist_incomplete"));
});

test("proposal SQL is least-privilege, append-only, idempotent-shaped, and mirrored", () => {
  const sql = readFileSync("supabase/task-proposals.sql", "utf8");
  const schema = readFileSync("supabase/schema.sql", "utf8");
  const body = sql.replace(/\s+/g, " ").toLowerCase();

  assert.match(sql, /create table if not exists public\.task_proposals/);
  assert.match(sql, /create table if not exists public\.task_proposal_evidence_events/);
  assert.match(sql, /status in \(\s*'awaiting_president','president_changes_requested','president_rejected',\s*'awaiting_ali','ali_changes_requested','ali_rejected',\s*'approved_task_created'\)/);
  assert.match(sql, /gate_reviewer_seat_id <> proposer_seat_id/);
  assert.match(sql, /executor_seat_id <> reviewer_seat_id/);
  assert.match(sql, /president_reviewed_version = proposal_version/);
  assert.match(sql, /president_reviewed_hash = content_hash/);
  assert.match(sql, /task_proposals_active_fingerprint_uidx/);
  assert.match(sql, /task_proposals_client_request_uidx/);
  assert.match(sql, /task_proposals_converted_task_uidx/);
  assert.match(sql, /tasks_source_proposal_uidx/);
  assert.match(sql, /source_proposal_id uuid/);
  assert.match(sql, /sha256\(convert_to\(jsonb_build_object/);
  assert.doesNotMatch(sql, /\bdigest\(/);
  assert.match(sql, /hq_choose_proposal_gate_reviewer/);
  assert.match(sql, /array\['muse','instinct','instinct-2','antigravity'\]/);
  assert.match(sql, /proposal_self_review_forbidden/);
  assert.match(sql, /proposal_not_awaiting_ali/);
  assert.match(sql, /proposal_president_pass_mismatch/);
  assert.match(sql, /proposal_version_mismatch/);
  assert.match(sql, /proposal_duplicate_existing/);
  assert.match(sql, /proposal_secret_detected/);
  assert.match(sql, /alter table public\.task_proposals enable row level security/);
  assert.match(sql, /alter table public\.task_proposal_evidence_events enable row level security/);
  assert.match(body, /revoke all on public\.task_proposals from public, anon, authenticated, service_role/);
  assert.match(body, /grant select on public\.task_proposals to authenticated, service_role/);
  assert.match(body, /grant select on public\.task_proposal_evidence_events to authenticated, service_role/);
  assert.match(body, /revoke insert, update, delete, truncate, references, trigger on public\.task_proposals from anon, authenticated, service_role/);
  assert.doesNotMatch(body, /grant (insert|update|delete|truncate)[^;]*task_proposals/);
  assert.doesNotMatch(body, /grant (insert|update|delete|truncate)[^;]*task_proposal_evidence_events/);
  assert.match(sql, /before update on public\.task_proposal_evidence_events/);
  assert.match(sql, /before delete on public\.task_proposal_evidence_events/);
  assert.match(sql, /raise exception 'task_proposal_evidence_append_only'/);
  assert.match(body, /grant execute on function public\.create_hq_task_proposal/);
  assert.match(body, /grant execute on function public\.review_hq_task_proposal/);
  assert.match(body, /grant execute on function public\.decide_hq_task_proposal/);
  assert.match(sql, /auth\.uid\(\) is null/);
  assert.match(sql, /insert into public\.activity_log\(project_id, actor, action, details\)/);
  assert.doesNotMatch(sql, /activity_log\(project_id, actor, kind, body\)/);
  const updateSignatures = [...sql.matchAll(
    /(?:revoke all on function|grant execute on function) public\.update_hq_task_proposal\(([^;]*?)\)\s*(?:from|to)/gs,
  )].map((match) => match[1].split(",").filter((arg) => arg.trim()).length);
  assert.deepEqual(updateSignatures, [29, 29]);
  assert.match(sql, /for update/);
  assert.match(sql, /إعادة اعتماد Ali على نفس النسخة والبصمة/);
  assert.match(sql, /لا allow-always/);
  assert.match(sql, /سر عائلة الجسر/);
  assert.doesNotMatch(sql, /\b(drop table|truncate table|delete from)\b/i);
  assert.ok(schema.includes(sql.trim()),
    "schema.sql must embed task-proposals.sql verbatim");
  assert.ok(
    schema.indexOf("task_evidence_events") <
      schema.lastIndexOf("create table if not exists public.task_proposals"),
    "proposal migration must come after task evidence in schema.sql",
  );
  assert.match(createHash("sha256").update(sql).digest("hex"), /^[0-9a-f]{64}$/);
});

test("UI separates president oversight from Ali decision and wires refresh indices", () => {
  const app = readFileSync("app.js", "utf8");
  const store = readFileSync("store.js", "utf8");
  const index = readFileSync("index.html", "utf8");
  const css = readFileSync("styles.css", "utf8");

  assert.match(index, /اقتراحات مستنية مراجعتك/);
  assert.match(index, /عند الرئيس \/ نائب البوابة — إشراف فقط/);
  assert.match(index, /ليست في «مستني اعتمادك»/);
  assert.ok(index.indexOf('src="task-proposals.js"') <
    index.indexOf('src="store.js"'));
  assert.ok(index.indexOf('src="task-evidence.js"') <
    index.indexOf('src="task-proposals.js"'));

  assert.match(app, /store\.listTaskProposals\s*\? store\.listTaskProposals\(\)/);
  assert.match(app, /store\.listTaskProposalEvidence\s*\? store\.listTaskProposalEvidence\(\)/);
  assert.match(app, /state\.taskProposals = \(parts\[12\] && parts\[12\]\.proposals\)/);
  assert.match(app, /state\.taskProposalEvidence = \(parts\[13\] && parts\[13\]\.events\)/);
  // خطأ parts[11] السابق لا يتكرر: أدلة المهام ما زالت تُجلب وتُقرأ.
  assert.match(app, /store\.listTaskEvidence\s*\? store\.listTaskEvidence\(\)/);
  assert.match(app, /state\.taskEvidenceAvailable = !!\(parts\[11\] && parts\[11\]\.available\)/);
  assert.match(app, /p\.status === "awaiting_ali"/);
  assert.match(app, /pendingTasks \+ pendingProposals/);
  assert.match(app, /إشراف فقط: قرار التمرير\/التعديل\/الرفض يتم من كرسي الرئيس أو النائب/);
  assert.match(app, /data-proposal-act="approve">اعتماد كتاسك/);
  assert.match(app, /ما لم يُثبت بعد/);
  assert.match(app, /سجل أدلة الاقتراح الخام/);
  assert.match(app, /store\.decideTaskProposal\(/);

  assert.match(store, /listTaskProposals/);
  assert.match(store, /listTaskProposalEvidence/);
  assert.match(store, /decide_hq_task_proposal/);
  assert.match(store, /record_hq_task_proposal_ali_attempt/);
  assert.match(store, /appendLocalProposalEvidence/);
  assert.match(css, /\.proposal-checklist/);
  assert.match(css, /@media \(max-width:760px\)[\s\S]*\.proposal-checklist\{grid-template-columns:1fr\}/);
  assert.match(css, /\.member-chips:hover::-webkit-scrollbar-thumb/);
});

function loadLocalStore() {
  const storage = new Map();
  const context = {
    console, Intl, Date, Promise, JSON, Math, Object, Array, String, Number,
    Boolean, RegExp, Error,
    localStorage: {
      getItem: (key) => storage.has(key) ? storage.get(key) : null,
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
  };
  context.window = context;
  context.globalThis = context;
  context.HQ_CONFIG = {};
  vm.createContext(context);
  for (const file of ["task-workflow.js", "task-proposals.js", "store.js"]) {
    vm.runInContext(readFileSync(file, "utf8"), context, { filename: file });
  }
  return { store: context.HQStore, storage };
}
function localProposal(overrides = {}) {
  const base = validProposal();
  return {
    id: "proposal-local-1",
    clientRequestId: base.clientRequestId,
    roomId: base.roomId,
    proposerSeatId: "gemini",
    title: base.title,
    goal: base.goal,
    whyNow: base.whyNow,
    description: base.description,
    acceptanceCriteria: base.acceptanceCriteria,
    scopeKind: "execution",
    workspacePath: "D:\\Ali Things\\antigravity-test",
    workspaceAccess: "read",
    scopeFiles: "index.html\nREADME.md",
    externalActionMode: "none",
    externalActions: "",
    expectedResult: base.expectedResult,
    artifactPlan: base.artifactPlan,
    executorSeatId: "antigravity",
    reviewerSeatId: "instinct",
    gateReviewerSeatId: "muse",
    risks: base.risks,
    permissionsNeeded: base.permissionsNeeded,
    costEstimate: base.costEstimate,
    timeEstimate: base.timeEstimate,
    dependencies: base.dependencies,
    evidenceSources: base.evidenceSources,
    unknowns: base.unknowns,
    stopConditions: base.stopConditions,
    noAllowAlwaysAck: true,
    status: "awaiting_ali",
    proposalVersion: 2,
    contentHash: "a".repeat(64),
    automatedChecks: [],
    presidentDecision: "pass",
    presidentChecklist: [],
    presidentNote: "مرر بعد فحص المعايير كلها على النسخة الدقيقة.",
    presidentReviewedVersion: 2,
    presidentReviewedHash: "a".repeat(64),
    presidentReviewedAt: "2026-12-24T18:00:00.000Z",
    aliDecision: "", aliNote: "", aliReviewedVersion: null,
    aliReviewedHash: "", aliDecidedAt: null,
    convertedTaskId: "", convertedAt: null,
    createdAt: "2026-12-24T17:00:00.000Z",
    updatedAt: "2026-12-24T18:00:00.000Z",
    ...overrides,
  };
}

test("local Ali decision cannot bypass president and double approval creates one task", async () => {
  const { store, storage } = loadLocalStore();
  await store.listTaskProposals();
  const db = JSON.parse(storage.get("aiTeamHq.v2"));
  const awaitingPresident = localProposal({
    id: "proposal-local-president",
    status: "awaiting_president",
    presidentDecision: "",
    presidentReviewedVersion: null,
    presidentReviewedHash: "",
  });
  const awaitingAli = localProposal();
  db.taskProposals = [awaitingPresident, awaitingAli];
  db.taskProposalEvidence = [];
  storage.set("aiTeamHq.v2", JSON.stringify(db));

  await assert.rejects(
    store.claimTask(awaitingAli.id, "antigravity", 3600),
    /غير موجودة/,
    "proposal id is not a claimable task before Ali approval",
  );
  await assert.rejects(
    store.decideTaskProposal(
      awaitingPresident.id, "approve", 2, "a".repeat(64), ""),
    (err) => err.code === "proposal_not_awaiting_ali",
  );
  await assert.rejects(
    store.decideTaskProposal(
      awaitingAli.id, "approve", 1, "b".repeat(64), ""),
    (err) => err.code === "proposal_version_mismatch",
  );

  const first = await store.decideTaskProposal(
    awaitingAli.id, "approve", 2, "a".repeat(64), "اعتمد كتاسك مرة واحدة");
  const second = await store.decideTaskProposal(
    awaitingAli.id, "approve", 2, "a".repeat(64), "ضغطة مكررة");
  assert.equal(first.status, "approved_task_created");
  assert.equal(second.convertedTaskId, first.convertedTaskId);

  const after = JSON.parse(storage.get("aiTeamHq.v2"));
  const created = after.tasks.filter((task) =>
    task.sourceProposalId === awaitingAli.id);
  assert.equal(created.length, 1);
  assert.equal(created[0].approvalStatus, "approved");
  assert.equal(created[0].approvedScopeVersion, 1);
  assert.equal(created[0].workspacePath, "D:\\Ali Things\\antigravity-test");
  assert.equal(created[0].externalActions, "");

  const evidence = after.taskProposalEvidence;
  assert.ok(evidence.some((event) =>
    event.action === "ali_decision" && event.outcome === "rejected" &&
    event.errorCode === "proposal_not_awaiting_ali"));
  assert.ok(evidence.some((event) =>
    event.action === "ali_decision" && event.outcome === "rejected" &&
    event.errorCode === "proposal_version_mismatch"));
  assert.equal(evidence.filter((event) =>
    event.action === "convert" && event.outcome === "success").length, 2);
  assert.ok(evidence.every((event) => event.occurredAt));
});

test("local Ali changes/reject require reasons and create no task", async () => {
  const { store, storage } = loadLocalStore();
  await store.listTaskProposals();
  const db = JSON.parse(storage.get("aiTeamHq.v2"));
  const proposal = localProposal({ id: "proposal-local-changes" });
  db.taskProposals = [proposal];
  db.taskProposalEvidence = [];
  storage.set("aiTeamHq.v2", JSON.stringify(db));

  await assert.rejects(
    store.decideTaskProposal(proposal.id, "changes", 2, "a".repeat(64), "قصير"),
    (err) => err.code === "proposal_decision_note_required",
  );
  const changed = await store.decideTaskProposal(
    proposal.id, "changes", 2, "a".repeat(64),
    "ضيّق نطاق الملفات واذكر نتيجة قابلة للقياس أوضح.");
  assert.equal(changed.status, "ali_changes_requested");
  const after = JSON.parse(storage.get("aiTeamHq.v2"));
  assert.equal(after.tasks.filter((task) =>
    task.sourceProposalId === proposal.id).length, 0);
  assert.ok(after.taskProposalEvidence.some((event) =>
    event.action === "ali_decision" && event.outcome === "success" &&
    event.decision === "changes"));
});
