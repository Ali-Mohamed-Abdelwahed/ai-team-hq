/* task-workflow.js — منطق اعتماد واستلام ومراجعة مهام مقر فريق AI.
 *
 * وحدة نقية بلا DOM ولا شبكة: LocalStore يستخدمها على نسخة المهمة،
 * والواجهة تستخدم تعريفاتها للعرض. في Supabase الحارس الحقيقي هو
 * RPCs ذرية في supabase/task-approvals.sql، لا هذا الملف وحده.
 *
 * تعريف المهمة الداخلية الآمنة: نقاش/بحث/اقتراح داخل المقر فقط،
 * بلا فولدر حقيقي وبلا قراءة/تعديل ملفات وبلا أي إرسال أو نشر أو
 * دفع أو تغيير حساب خارجي. أي فولدر (حتى فولدر اختبار Antigravity)
 * أو وصول ملفات أو فعل خارجي يجعلها مهمة تنفيذ تحتاج بطاقة اعتماد
 * Ali مرة واحدة لنطاقها ونسختها بالضبط. لا allow-always هنا أبدًا.
 */
(function (global) {
  "use strict";

  var SCOPE_KINDS = ["internal", "execution"];
  var WORKSPACE_ACCESSES = ["none", "read", "edit"];
  var APPROVAL_STATUSES = ["not_required", "pending", "approved", "changes_requested", "rejected"];
  var REVIEW_STATUSES = ["not_started", "pending", "go", "no_go"];
  // بصمة محتوى artifact: sha256:<64 hex> لمحتوى فعلي أو manifest
  // قانوني. artifact_version وحده ليبل نسخة، لا يثبت أن المحتوى
  // تحت الاسم نفسه لم يتغير؛ البصمة هي ما يردده المراجع حرفيًا.
  var ARTIFACT_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
  var PACKAGE_ID_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function validArtifactDigest(value) {
    return ARTIFACT_DIGEST_RE.test(text(value, 80));
  }
  function shortDigest(value) {
    var digest = text(value, 80);
    if (!validArtifactDigest(digest)) return digest ? digest.slice(0, 12) + "…" : "";
    return digest.slice(7, 19) + "…";
  }

  function text(value, max) {
    var out = String(value == null ? "" : value).trim();
    return max ? out.slice(0, max) : out;
  }

  function workflowError(code, message) {
    var err = new Error(message || code);
    err.code = code;
    return err;
  }

  function normalizeScope(input) {
    input = input || {};
    var scope = {
      scopeKind: text(input.scopeKind || input.scope_kind || "internal", 20),
      workspacePath: text(input.workspacePath || input.workspace_path, 500),
      workspaceAccess: text(input.workspaceAccess || input.workspace_access || "none", 20),
      scopeFiles: text(input.scopeFiles || input.scope_files, 2000),
      externalActions: text(input.externalActions || input.external_actions, 2000),
      expectedResult: text(input.expectedResult || input.expected_result, 2000),
      reviewerSeatId: text(input.reviewerSeatId || input.reviewer_seat_id, 120)
    };
    if (SCOPE_KINDS.indexOf(scope.scopeKind) === -1) {
      throw workflowError("invalid_scope_kind", "نوع نطاق المهمة لازم يكون internal أو execution.");
    }
    if (WORKSPACE_ACCESSES.indexOf(scope.workspaceAccess) === -1) {
      throw workflowError("invalid_workspace_access", "وصول الفولدر لازم يكون none أو read أو edit.");
    }
    if (scope.workspaceAccess !== "none" && !scope.workspacePath) {
      throw workflowError("workspace_path_required", "القراءة أو التعديل يحتاجان فولدرًا دقيقًا مكتوبًا في بطاقة الاعتماد.");
    }
    if (scope.workspacePath && scope.workspaceAccess === "none") {
      throw workflowError("workspace_access_required", "الفولدر المذكور يحتاج تحديد قراءة أم تعديل.");
    }
    if (scope.scopeKind === "internal" &&
        (scope.workspacePath || scope.workspaceAccess !== "none" || scope.externalActions)) {
      throw workflowError(
        "internal_scope_has_execution",
        "المهمة الداخلية الآمنة لا تشمل فولدرًا ولا وصول ملفات ولا فعلًا خارجيًا؛ اجعلها مهمة تنفيذ لتمر ببطاقة اعتماد Ali."
      );
    }
    if (scope.scopeKind === "execution") {
      if (!scope.expectedResult) {
        throw workflowError("expected_result_required", "مهمة التنفيذ تحتاج نتيجة متوقعة واضحة في بطاقة الاعتماد.");
      }
      if (!scope.workspacePath && !scope.externalActions && !scope.scopeFiles) {
        throw workflowError(
          "execution_scope_required",
          "مهمة التنفيذ تحتاج نطاقًا صريحًا: فولدر دقيق أو ملفات/نطاق أو فعل خارجي محدد."
        );
      }
    }
    return scope;
  }

  function requiresApproval(taskOrScope) {
    var scope = normalizeScope(taskOrScope || {});
    return scope.scopeKind === "execution" || !!scope.workspacePath ||
      scope.workspaceAccess !== "none" || !!scope.externalActions;
  }

  function defaultsForTask(task, nowIso) {
    task = task || {};
    var scope;
    try {
      scope = normalizeScope(task);
    } catch (e) {
      // مهام قديمة قبل الترحيل بلا حقول نطاق: داخلية افتراضيًا،
      // ولا نخترع لها فولدرًا أو فعلًا خارجيًا أو اعتمادًا سابقًا.
      scope = normalizeScope({});
    }
    var approvalRequired = requiresApproval(scope);
    return Object.assign({}, task, scope, {
      scopeVersion: Math.max(1, Number(task.scopeVersion || task.scope_version) || 1),
      approvalStatus: APPROVAL_STATUSES.indexOf(task.approvalStatus || task.approval_status) !== -1
        ? (task.approvalStatus || task.approval_status)
        : (approvalRequired ? "pending" : "not_required"),
      approvedScopeVersion: task.approvedScopeVersion == null && task.approved_scope_version == null
        ? null : Number(task.approvedScopeVersion == null
          ? task.approved_scope_version : task.approvedScopeVersion),
      approvalNote: text(task.approvalNote || task.approval_note, 2000),
      approvalDecidedAt: task.approvalDecidedAt || task.approval_decided_at || null,
      claimedBySeatId: text(task.claimedBySeatId || task.claimed_by_seat_id, 120),
      claimVersion: Math.max(0, Number(task.claimVersion || task.claim_version) || 0),
      claimedAt: task.claimedAt || task.claimed_at || null,
      claimExpiresAt: task.claimExpiresAt || task.claim_expires_at || null,
      artifactRef: text(task.artifactRef || task.artifact_ref, 1000),
      artifactVersion: text(task.artifactVersion || task.artifact_version, 500),
      artifactDigest: text(task.artifactDigest || task.artifact_digest, 80),
      reviewPackageId: text(task.reviewPackageId || task.review_package_id, 120),
      reviewPackageDigest: text(
        task.reviewPackageDigest || task.review_package_digest, 80),
      artifactSubmittedBySeatId: text(
        task.artifactSubmittedBySeatId || task.artifact_submitted_by_seat_id, 120),
      artifactSubmittedAt: task.artifactSubmittedAt || task.artifact_submitted_at || null,
      resultSummary: text(task.resultSummary || task.result_summary, 4000),
      reviewStatus: REVIEW_STATUSES.indexOf(task.reviewStatus || task.review_status) !== -1
        ? (task.reviewStatus || task.review_status) : "not_started",
      reviewedArtifactRef: text(task.reviewedArtifactRef || task.reviewed_artifact_ref, 1000),
      reviewedArtifactVersion: text(
        task.reviewedArtifactVersion || task.reviewed_artifact_version, 500),
      reviewedArtifactDigest: text(
        task.reviewedArtifactDigest || task.reviewed_artifact_digest, 80),
      reviewedPackageId: text(
        task.reviewedPackageId || task.reviewed_package_id, 120),
      reviewedPackageDigest: text(
        task.reviewedPackageDigest || task.reviewed_package_digest, 80),
      reviewedBySeatId: text(task.reviewedBySeatId || task.reviewed_by_seat_id, 120),
      reviewNote: text(task.reviewNote || task.review_note, 2000),
      reviewedAt: task.reviewedAt || task.reviewed_at || null,
      updatedAt: task.updatedAt || task.updated_at || nowIso || null
    });
  }

  function assertReviewerIndependent(task, executorSeatId) {
    if (task.reviewerSeatId && executorSeatId && task.reviewerSeatId === executorSeatId) {
      throw workflowError(
        "reviewer_is_executor",
        "المراجع المستقل لا يمكن أن يكون هو المنفذ نفسه."
      );
    }
  }

  function prepareNewTask(task, nowIso) {
    var scope = normalizeScope(task || {});
    var prepared = defaultsForTask(Object.assign({}, task, scope), nowIso);
    assertReviewerIndependent(prepared, prepared.assignee || "");
    prepared.scopeVersion = 1;
    prepared.approvalStatus = requiresApproval(scope) ? "pending" : "not_required";
    prepared.approvedScopeVersion = null;
    prepared.approvalNote = "";
    prepared.approvalDecidedAt = null;
    prepared.claimedBySeatId = "";
    prepared.claimVersion = 0;
    prepared.claimedAt = null;
    prepared.claimExpiresAt = null;
    prepared.artifactRef = "";
    prepared.artifactVersion = "";
    prepared.artifactDigest = "";
    prepared.reviewPackageId = "";
    prepared.reviewPackageDigest = "";
    prepared.artifactSubmittedBySeatId = "";
    prepared.artifactSubmittedAt = null;
    prepared.resultSummary = "";
    prepared.reviewStatus = "not_started";
    prepared.reviewedArtifactRef = "";
    prepared.reviewedArtifactVersion = "";
    prepared.reviewedArtifactDigest = "";
    prepared.reviewedPackageId = "";
    prepared.reviewedPackageDigest = "";
    prepared.reviewedBySeatId = "";
    prepared.reviewNote = "";
    prepared.reviewedAt = null;
    prepared.status = prepared.approvalStatus === "pending"
      ? "بانتظار الاعتماد"
      : (prepared.assignee ? "مسندة" : "جديدة");
    return prepared;
  }

  function approvalGateSatisfied(task) {
    var normalized = defaultsForTask(task || {});
    if (!requiresApproval(normalized)) return true;
    return normalized.approvalStatus === "approved" &&
      normalized.approvedScopeVersion === normalized.scopeVersion;
  }

  function decideApproval(task, decision, expectedScopeVersion, note, nowIso) {
    var next = defaultsForTask(task || {}, nowIso);
    if (!requiresApproval(next)) {
      throw workflowError("approval_not_required", "المهمة الداخلية الآمنة لا تحتاج بطاقة اعتماد.");
    }
    if (next.approvalStatus !== "pending") {
      throw workflowError("approval_not_pending", "بطاقة الاعتماد دي لم تعد بانتظار قرار Ali.");
    }
    if (Number(expectedScopeVersion) !== next.scopeVersion) {
      throw workflowError(
        "approval_scope_changed",
        "نطاق المهمة تغيّر بعد عرض البطاقة؛ راجع النسخة الحالية قبل الاعتماد."
      );
    }
    if (["approve_once", "changes", "reject"].indexOf(decision) === -1) {
      throw workflowError("invalid_approval_decision", "قرار الاعتماد لازم يكون اعتمد مرة أو عدّل أو ارفض.");
    }
    next.approvalNote = text(note, 2000);
    next.approvalDecidedAt = nowIso || new Date().toISOString();
    if (decision === "approve_once") {
      next.approvalStatus = "approved";
      next.approvedScopeVersion = next.scopeVersion;
      next.status = next.assignee ? "مسندة" : "جديدة";
    } else if (decision === "changes") {
      next.approvalStatus = "changes_requested";
      next.approvedScopeVersion = null;
      next.status = "بانتظار الاعتماد";
    } else {
      next.approvalStatus = "rejected";
      next.approvedScopeVersion = null;
      next.status = "مرفوضة";
    }
    next.updatedAt = next.approvalDecidedAt;
    return next;
  }

  function editScope(task, patch, nowIso) {
    var current = defaultsForTask(task || {}, nowIso);
    patch = patch || {};
    var merged = Object.assign({}, current, patch);
    var scope = normalizeScope(merged);
    var next = defaultsForTask(Object.assign({}, merged, scope), nowIso);
    assertReviewerIndependent(next, next.assignee || "");
    next.scopeVersion = current.scopeVersion + 1;
    // أي تعديل في تعريف المهمة أو نطاقها أو منفذها/مراجعها لا يرث
    // اعتماد النسخة السابقة، ويوقف أي استلام جارٍ حتى يعتمد Ali
    // النسخة الجديدة إن كانت تنفيذًا. النتيجة القديمة تبقى ظاهرة
    // كسجل، لكن GO القديم يبطل ولا يصلح للنسخة المعدلة.
    next.approvalStatus = requiresApproval(scope) ? "pending" : "not_required";
    next.approvedScopeVersion = null;
    next.approvalNote = "";
    next.approvalDecidedAt = null;
    next.claimedBySeatId = "";
    next.claimedAt = null;
    next.claimExpiresAt = null;
    next.reviewStatus = next.artifactRef && next.artifactVersion ? "pending" : "not_started";
    next.reviewedArtifactRef = "";
    next.reviewedArtifactVersion = "";
    next.reviewedArtifactDigest = "";
    next.reviewedPackageId = "";
    next.reviewedPackageDigest = "";
    // حزمة المراجعة المسجلة على نسخة النطاق السابقة لا تسري هنا.
    next.reviewPackageId = "";
    next.reviewPackageDigest = "";
    next.reviewedBySeatId = "";
    next.reviewNote = "";
    next.reviewedAt = null;
    next.status = next.approvalStatus === "pending"
      ? "بانتظار الاعتماد"
      : (next.assignee ? "مسندة" : "جديدة");
    next.updatedAt = nowIso || new Date().toISOString();
    return next;
  }

  function claimTask(task, seatId, leaseSeconds, now) {
    var at = now instanceof Date ? now : new Date(now || Date.now());
    var next = defaultsForTask(task || {}, at.toISOString());
    seatId = text(seatId, 120);
    if (!seatId) throw workflowError("seat_required", "استلام المهمة يحتاج كرسي منفذ معروفًا.");
    if (next.status === "منجزة" || next.status === "مرفوضة") {
      throw workflowError("task_closed", "المهمة مغلقة ولا يمكن استلامها.");
    }
    if (!approvalGateSatisfied(next)) {
      throw workflowError(
        "task_not_approved",
        "المهمة دي فيها فولدر أو تنفيذ خارجي ولسه ما اعتمدش Ali نطاقها الحالي؛ النقاش والاقتراح داخل المقر بس هو المسموح قبل الاعتماد."
      );
    }
    if (next.assignee && next.assignee !== seatId) {
      throw workflowError("task_assigned_to_other", "المهمة مسندة لعضو آخر، فلا يستلمها منفذ ثانٍ.");
    }
    assertReviewerIndependent(next, seatId);
    var expiresAt = next.claimExpiresAt ? Date.parse(next.claimExpiresAt) : NaN;
    if (next.claimedBySeatId && next.claimedBySeatId !== seatId &&
        Number.isFinite(expiresAt) && expiresAt > at.getTime()) {
      throw workflowError("task_already_claimed", "المهمة مستلمة بقفل سارٍ لمنفذ آخر حتى انتهاء lease.");
    }
    var lease = Math.max(60, Math.min(86400, Number(leaseSeconds) || 3600));
    next.assignee = seatId;
    next.claimedBySeatId = seatId;
    next.claimVersion += 1;
    next.claimedAt = at.toISOString();
    next.claimExpiresAt = new Date(at.getTime() + lease * 1000).toISOString();
    next.status = "قيد التنفيذ";
    next.updatedAt = at.toISOString();
    return next;
  }

  function submitArtifact(task, seatId, claimVersion, artifact, now) {
    var at = now instanceof Date ? now : new Date(now || Date.now());
    var next = defaultsForTask(task || {}, at.toISOString());
    seatId = text(seatId, 120);
    artifact = artifact || {};
    var artifactRef = text(artifact.artifactRef || artifact.artifact_ref, 1000);
    var artifactVersion = text(artifact.artifactVersion || artifact.artifact_version, 500);
    var artifactDigest = text(
      artifact.artifactDigest || artifact.artifact_digest, 80);
    // توافق محدود معلن: Antigravity يسلّم بصمة manifest أصلًا في
    // artifact_version بصيغة sha256:<64hex>؛ تُعتمد هي نفسها بصمة
    // المحتوى إن غاب حقل البصمة، ولا يُقبل ليبل نسخة وحده من غيرها.
    if (!artifactDigest && validArtifactDigest(artifactVersion)) {
      artifactDigest = artifactVersion;
    }
    if (!artifactRef || !artifactVersion) {
      throw workflowError(
        "artifact_version_required",
        "تسليم النتيجة يحتاج مرجع artifact ونسخة دقيقة، لا وصفًا عامًا."
      );
    }
    if (!validArtifactDigest(artifactDigest)) {
      throw workflowError(
        "artifact_digest_required",
        "تسليم النتيجة يحتاج بصمة محتوى artifact_digest بصيغة sha256:<64 hex> لمحتوى فعلي أو manifest قانوني؛ ليبل النسخة وحده لا يثبت المحتوى."
      );
    }
    if (!approvalGateSatisfied(next)) {
      throw workflowError("task_not_approved", "لا تسليم تنفيذ قبل اعتماد Ali لنطاق المهمة الحالي.");
    }
    if (next.claimedBySeatId !== seatId || Number(claimVersion) !== next.claimVersion) {
      throw workflowError("claim_version_mismatch", "تسليم النتيجة لا يطابق صاحب الاستلام أو نسخة قفله الحالية.");
    }
    if (!next.claimExpiresAt || Date.parse(next.claimExpiresAt) <= at.getTime()) {
      throw workflowError("claim_lease_expired", "انتهى lease الاستلام؛ أعد استلام المهمة قبل تسليم نتيجة جديدة.");
    }
    next.artifactRef = artifactRef;
    next.artifactVersion = artifactVersion;
    next.artifactDigest = artifactDigest;
    // أي تسليم جديد يبطل حزمة المراجعة المسجلة على التسليم السابق.
    next.reviewPackageId = "";
    next.reviewPackageDigest = "";
    next.artifactSubmittedBySeatId = seatId;
    next.artifactSubmittedAt = at.toISOString();
    next.resultSummary = text(artifact.resultSummary || artifact.result_summary, 4000);
    // كل نسخة جديدة تبطل أي GO/NO-GO سابق وتبدأ مراجعة مستقلة جديدة.
    next.reviewStatus = "pending";
    next.reviewedArtifactRef = "";
    next.reviewedArtifactVersion = "";
    next.reviewedArtifactDigest = "";
    next.reviewedPackageId = "";
    next.reviewedPackageDigest = "";
    next.reviewedBySeatId = "";
    next.reviewNote = "";
    next.reviewedAt = null;
    next.status = "بانتظار الرد";
    next.updatedAt = at.toISOString();
    return next;
  }

  function reviewArtifact(task, reviewerSeatId, decision, artifact, note, now) {
    var at = now instanceof Date ? now : new Date(now || Date.now());
    var next = defaultsForTask(task || {}, at.toISOString());
    reviewerSeatId = text(reviewerSeatId, 120);
    artifact = artifact || {};
    var artifactRef = text(artifact.artifactRef || artifact.artifact_ref, 1000);
    var artifactVersion = text(artifact.artifactVersion || artifact.artifact_version, 500);
    var artifactDigest = text(
      artifact.artifactDigest || artifact.artifact_digest, 80);
    var packageId = text(artifact.packageId || artifact.package_id, 120);
    var packageDigest = text(
      artifact.packageDigest || artifact.package_digest, 80);
    if (["go", "no_go"].indexOf(decision) === -1) {
      throw workflowError("invalid_review_decision", "قرار المراجعة لازم يكون GO أو NO-GO.");
    }
    if (!next.artifactRef || !next.artifactVersion) {
      throw workflowError("artifact_missing", "لا نتيجة مسلمة بعد لمراجعتها.");
    }
    if (artifactRef !== next.artifactRef || artifactVersion !== next.artifactVersion) {
      throw workflowError(
        "review_artifact_version_mismatch",
        "المراجعة لا تطابق مرجع ونسخة النتيجة الحالية بالضبط؛ GO على نسخة قديمة لا يسري."
      );
    }
    // نسخة قديمة مسلمة قبل البصمة لا تُغلق بمراجعة جديدة: مسار
    // التوافق الوحيد المعلن إعادة تسليم نفس المرجع/النسخة مع
    // بصمة المحتوى، ثم حزمة مسجلة، ثم مراجعة تردد البصمة.
    if (!validArtifactDigest(next.artifactDigest)) {
      throw workflowError(
        "artifact_digest_required",
        "النتيجة الحالية مسلمة بلا بصمة محتوى (قبل ترحيل البصمة)؛ أعد تسليم نفس المرجع والنسخة مع artifact_digest قبل أي GO/NO-GO جديد."
      );
    }
    if (artifactDigest !== next.artifactDigest) {
      throw workflowError(
        "artifact_digest_mismatch",
        "بصمة المحتوى التي رددها المراجع لا تطابق بصمة artifact المسلمة بالضبط؛ الحكم على محتوى مختلف تحت اسم النسخة نفسه مرفوض."
      );
    }
    if (!PACKAGE_ID_RE.test(packageId) || !validArtifactDigest(packageDigest)) {
      throw workflowError(
        "review_package_not_registered",
        "المراجعة تحتاج حزمة مسجلة: package_id وبصمة حزمة من حدث review_package_generated؛ حزمة غير مسجلة أو معدلة بعد التوليد لا تُقبل."
      );
    }
    // محليًا لا سجل خادمي هنا؛ إن عرفت المهمة آخر حزمة مسجلة
    // فلا تُقبل حزمة أخرى. التحقق الكامل من حدث التسجيل في SQL.
    if (next.reviewPackageId &&
        (packageId !== next.reviewPackageId ||
         packageDigest !== next.reviewPackageDigest)) {
      throw workflowError(
        "review_package_digest_mismatch",
        "معرّف أو بصمة حزمة المراجعة لا يطابقان آخر حزمة مسجلة على هذه المهمة."
      );
    }
    if (!reviewerSeatId || reviewerSeatId === next.artifactSubmittedBySeatId ||
        reviewerSeatId === next.claimedBySeatId) {
      throw workflowError("reviewer_is_executor", "المنفذ لا يراجع نتيجته بنفسه؛ لازم مراجع مستقل.");
    }
    if (next.reviewerSeatId && next.reviewerSeatId !== reviewerSeatId) {
      throw workflowError("reviewer_mismatch", "المهمة لها مراجع محدد في بطاقة الاعتماد، ولا يراجعها غيره.");
    }
    if (!approvalGateSatisfied(next)) {
      throw workflowError("task_not_approved", "لا مراجعة تنفيذ قبل اعتماد Ali لنطاق المهمة الحالي.");
    }
    next.reviewerSeatId = reviewerSeatId;
    next.reviewStatus = decision;
    next.reviewedArtifactRef = artifactRef;
    next.reviewedArtifactVersion = artifactVersion;
    next.reviewedArtifactDigest = artifactDigest;
    next.reviewedPackageId = packageId;
    next.reviewedPackageDigest = packageDigest;
    next.reviewedBySeatId = reviewerSeatId;
    next.reviewNote = text(note, 2000);
    next.reviewedAt = at.toISOString();
    if (decision === "go") {
      next.status = "منجزة";
      next.claimedBySeatId = "";
      next.claimedAt = null;
      next.claimExpiresAt = null;
    } else {
      next.status = "قيد التنفيذ";
    }
    next.updatedAt = at.toISOString();
    return next;
  }

  var api = {
    SCOPE_KINDS: SCOPE_KINDS,
    WORKSPACE_ACCESSES: WORKSPACE_ACCESSES,
    APPROVAL_STATUSES: APPROVAL_STATUSES,
    REVIEW_STATUSES: REVIEW_STATUSES,
    normalizeScope: normalizeScope,
    requiresApproval: requiresApproval,
    defaultsForTask: defaultsForTask,
    prepareNewTask: prepareNewTask,
    approvalGateSatisfied: approvalGateSatisfied,
    decideApproval: decideApproval,
    editScope: editScope,
    claimTask: claimTask,
    submitArtifact: submitArtifact,
    reviewArtifact: reviewArtifact,
    validArtifactDigest: validArtifactDigest,
    shortDigest: shortDigest,
    workflowError: workflowError
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.HQTaskWorkflow = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
