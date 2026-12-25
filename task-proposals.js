/* task-proposals.js — اقتراح مهمة من العضو ببوابة رئيس قبل Ali.
 *
 * وحدة نقية بلا DOM ولا شبكة. التحقق الآلي هنا يفحص الاكتمال
 * والصيغ والتعارضات القابلة للبرمجة فقط؛ لا يدّعي أن الهدف مهم
 * أو أن المخاطر مقبولة أو أن الأولوية صحيحة. تلك أحكام الرئيس
 * المسجلة في قائمة معايير مربوطة بنسخة الاقتراح وبصمته.
 * الحارس الخادمي الحقيقي هو RPCs في supabase/task-proposals.sql،
 * والجسر يكرر التحقق قبل النداء حتى يرجع أخطاء دقيقة مبكرًا.
 */
(function (global) {
  "use strict";

  var CRITERIA = [
    { key: "goal_why_now", label: "هدف واضح ولماذا الآن",
      president: "هل الهدف يستحق وقت الفريق الآن، لا مجرد فكرة ممكنة؟" },
    { key: "room_fit", label: "الغرفة / المشروع الصحيح",
      president: "هل الغرفة هي مكان القرار والمتابعة الصحيح؟" },
    { key: "scope_exact", label: "نطاق دقيق وحدود صريحة",
      president: "هل ما داخل النطاق وخارجه واضح بلا توسع صامت؟" },
    { key: "workspace_access_files", label: "الفولدر والوصول والملفات",
      president: "هل الفولدر الدقيق وقراءة/تعديل والملفات كافية وآمنة؟" },
    { key: "external_action_explicit", label: "الفعل الخارجي مصرح أو منفي",
      president: "هل كل إرسال/نشر/دفع/تغيير حساب مسمى بوجهته، أو منفي صراحة؟" },
    { key: "artifact_verifiable", label: "نتيجة وartifact قابلان للتحقق",
      president: "هل سيُسلَّم مرجع ونسخة/بصمة يمكن للمراجع فحصهما؟" },
    { key: "acceptance_measurable", label: "معايير قبول قابلة للقياس",
      president: "هل يمكن الحكم GO/NO-GO بلا ذوق أو ادعاء عام؟" },
    { key: "executor_reviewer_independent", label: "منفذ ومراجع مستقل ومتصلان",
      president: "هل المنفذ مناسب، والمراجع مستقل فعلًا وقادر على الفحص؟" },
    { key: "risks_permissions", label: "المخاطر والصلاحيات",
      president: "هل المخاطر والصلاحيات متناسبة، ولا صلاحية أوسع من الحاجة؟" },
    { key: "cost_time_dependencies", label: "التكلفة والوقت والاعتماديات",
      president: "هل التكلفة والوقت والاعتماديات واقعية ومعلنة؟" },
    { key: "duplicate_checked", label: "عدم تكرار مهمة أو اقتراح قائم",
      president: "هل فُحص التكرار القريب، لا العنوان المطابق فقط؟" },
    { key: "evidence_sources", label: "أدلة أو مصادر خام عند الحاجة",
      president: "هل الأدلة/المصادر كافية للادعاءات التي يبنى عليها الاقتراح؟" },
    { key: "no_secrets", label: "لا أسرار في الاقتراح",
      president: "هل النص خالٍ من مفاتيح وكلمات سر وبيانات اعتماد؟" },
    { key: "stop_conditions", label: "شروط إيقاف واضحة",
      president: "هل يعرف المنفذ متى يتوقف ويرجع بدل التوسع أو التخمين؟" },
    { key: "no_allow_always", label: "لا allow-always",
      president: "هل الاعتماد المطلوب لهذه المهمة ونطاقها ونسختها فقط؟" }
  ];

  var STATUSES = [
    "awaiting_president",
    "president_changes_requested",
    "president_rejected",
    "awaiting_ali",
    "ali_changes_requested",
    "ali_rejected",
    "approved_task_created"
  ];
  var ACTIVE_SEATS = ["muse", "gemini", "instinct", "instinct-2", "antigravity"];
  var RETIRED_SEATS = ["chatgpt", "claude"];
  var GATE_CANDIDATES = ["muse", "instinct", "instinct-2", "antigravity"];
  var SECRET_PATTERNS = [
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i,
    /\bAIza[0-9A-Za-z_-]{20,}\b/,
    /\bsb_(?:secret|publishable)_[0-9A-Za-z_-]{12,}\b/,
    /\bsk-(?:proj-)?[0-9A-Za-z_-]{20,}\b/,
    /\beyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\b/,
    /\bBearer\s+[0-9A-Za-z._~+\/-]{16,}/i,
    /\b(?:password|passwd|api[_ -]?key|access[_ -]?token|secret)\s*[:=]\s*\S{6,}/i,
    /(?:كلمة\s*السر|كلمة\s*المرور|مفتاح\s*API|توكن)\s*[:=]\s*\S{6,}/i
  ];
  var PLACEHOLDER_RE = /(^|\s)(todo|tbd|placeholder|لاحقًا|لاحقا|غير معروف|مش معروف|هنشوف|يُحدد لاحقًا)(\s|$|[.،:؛])/i;

  function text(value, max) {
    var out = String(value == null ? "" : value).trim().replace(/\r\n?/g, "\n");
    return max ? out.slice(0, max) : out;
  }
  function bool(value) {
    return value === true || value === "true" || value === 1 || value === "1";
  }
  function pick(input, camel, snake) {
    if (!input) return "";
    return input[camel] != null ? input[camel] : input[snake];
  }

  // --- حزمة بصرية (طلب Ali 2026-12-25، تعديل 08:33) ---
  // Muse يلتقط/يرفع افتراضيًا من مصدر مشروع متاح؛ Ali fallback
  // فقط بعد 3 محاولات Muse مختلفة وموثقة فشلت. الصيغة الكاملة
  // في visual-evidence.js (حتى 3 PNG/JPG، كل واحدة ≤5MB أصلية،
  // metadata وخصوصية لكل صورة). إن غابت الوحدة في اختبار قديم،
  // لا نخترع قبولًا: manifest يُرفض كغير قابل للتحقق الكامل.
  var VISUAL_STRONG_RE =
    /مراجعة بصرية|فحص بصري|تدقيق بصري|visual review|visual inspection|screenshot|سكرين ?شوت|لقطة شاشة|قارن الشاشة|شكل الشاشة/i;
  var VISUAL_BROAD_RE =
    /واجهة|تصميم|شاشة|\bUI\b|\bUX\b|layout|mockup|prototype|نموذج أولي/i;
  function visualModule() {
    return global.HQVisualEvidence || null;
  }
  function normalizeVisualEvidence(input) {
    var raw = pick(input || {}, "visualEvidence", "visual_evidence");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    var mod = visualModule();
    return mod ? mod.normalizeManifest(raw) : raw;
  }
  function visualEvidenceErrors(manifest) {
    var mod = visualModule();
    if (!mod) {
      return [{ code: "visual_evidence_module_missing",
        criterion: "evidence_sources",
        detail: "وحدة visual-evidence.js غير محملة، فلا تحقق كامل من الحزمة البصرية ولا توزيع بصري." }];
    }
    return mod.visualEvidenceErrors(manifest);
  }
  function visualSignals(p) {
    var joined = [p.title, p.goal, p.description, p.acceptanceCriteria,
      p.expectedResult, p.artifactPlan].join("\n");
    return {
      strong: VISUAL_STRONG_RE.test(joined),
      broad: VISUAL_BROAD_RE.test(joined)
    };
  }
  function visualManifestText(manifest) {
    var mod = visualModule();
    return manifest && mod ? mod.manifestText(manifest) : "";
  }
  function normalizeProposal(input, proposerSeatId) {
    input = input || {};
    var externalMode = text(pick(input, "externalActionMode", "external_action_mode"), 20);
    var externalActions = text(pick(input, "externalActions", "external_actions"), 2000);
    if (!externalMode) externalMode = externalActions ? "declared" : "";
    var proposal = {
      clientRequestId: text(pick(input, "clientRequestId", "client_request_id"), 120),
      proposerSeatId: text(proposerSeatId || pick(input, "proposerSeatId", "proposer_seat_id"), 120),
      roomId: text(pick(input, "roomId", "project_id") || input.room_id, 120),
      title: text(input.title, 200),
      goal: text(input.goal, 2000),
      whyNow: text(pick(input, "whyNow", "why_now"), 2000),
      description: text(input.description, 6000),
      acceptanceCriteria: text(
        pick(input, "acceptanceCriteria", "acceptance_criteria"), 4000),
      scopeKind: text(pick(input, "scopeKind", "scope_kind") || "internal", 20),
      workspacePath: text(pick(input, "workspacePath", "workspace_path"), 500),
      workspaceAccess: text(
        pick(input, "workspaceAccess", "workspace_access") || "none", 20),
      scopeFiles: text(pick(input, "scopeFiles", "scope_files"), 2000),
      externalActionMode: externalMode,
      externalActions: externalActions,
      expectedResult: text(pick(input, "expectedResult", "expected_result"), 2000),
      artifactPlan: text(pick(input, "artifactPlan", "artifact_plan"), 2000),
      executorSeatId: text(pick(input, "executorSeatId", "executor_seat_id"), 120),
      reviewerSeatId: text(pick(input, "reviewerSeatId", "reviewer_seat_id"), 120),
      risks: text(input.risks, 3000),
      permissionsNeeded: text(
        pick(input, "permissionsNeeded", "permissions_needed"), 2000),
      costEstimate: text(pick(input, "costEstimate", "cost_estimate"), 500),
      timeEstimate: text(pick(input, "timeEstimate", "time_estimate"), 500),
      dependencies: text(input.dependencies, 2000),
      evidenceSources: text(
        pick(input, "evidenceSources", "evidence_sources"), 4000),
      unknowns: text(input.unknowns, 3000),
      stopConditions: text(pick(input, "stopConditions", "stop_conditions"), 3000),
      noAllowAlwaysAck: bool(pick(input, "noAllowAlwaysAck", "no_allow_always_ack"))
    };
    proposal.visualEvidence = normalizeVisualEvidence(input);
    var signals = visualSignals(proposal);
    // عبارة بصرية صريحة (مراجعة بصرية/سكرين شوت...) تفرض الحزمة
    // حتى لو نسي الموزع العلم؛ كلمة واجهة/تصميم العامة وحدها
    // تعليم «ناقص بصريًا» كتحذير لا رفض، فمهام نقاش التصميم
    // النصية لا تنكسر، لكن لا يمر النقص صامتًا.
    proposal.visualRequired =
      bool(pick(input, "visualRequired", "visual_required")) || signals.strong;
    proposal.visualSuspected =
      !proposal.visualRequired && signals.broad && !proposal.visualEvidence;
    return proposal;
  }
  function normalizeComparable(value) {
    return String(value || "")
      .normalize("NFKD")
      .replace(/[\u064b-\u065f\u0670\u0640]/g, "")
      .replace(/[إأآٱ]/g, "ا")
      .replace(/ى/g, "ي")
      .replace(/ة/g, "ه")
      .replace(/[٠-٩]/g, function (d) { return String("٠١٢٣٤٥٦٧٨٩".indexOf(d)); })
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()
      .replace(/\s+/g, " ");
  }
  function duplicateFingerprint(p) {
    return [p.roomId, normalizeComparable(p.title), p.executorSeatId,
      normalizeComparable(p.scopeFiles), normalizeComparable(p.externalActions)]
      .join("|");
  }
  function canonicalProposal(p) {
    return [
      p.proposerSeatId, p.roomId, p.title, p.goal, p.whyNow, p.description,
      p.acceptanceCriteria, p.scopeKind, p.workspacePath, p.workspaceAccess,
      p.scopeFiles, p.externalActionMode, p.externalActions, p.expectedResult,
      p.artifactPlan, p.executorSeatId, p.reviewerSeatId, p.risks,
      p.permissionsNeeded, p.costEstimate, p.timeEstimate, p.dependencies,
      p.evidenceSources, p.unknowns, p.stopConditions,
      p.noAllowAlwaysAck ? "no-allow-always" : "",
      p.visualRequired ? "visual-required" : "",
      visualManifestText(p.visualEvidence)
    ].map(function (part) {
      part = String(part || "");
      return part.length + ":" + part;
    }).join("\n");
  }
  // بصمة محلية سريعة للوضع التجريبي فقط؛ SQL يستخدم SHA-256 خادميًا.
  function localContentHash(p) {
    var canonical = canonicalProposal(p);
    var hash = 1469598103934665603n;
    var prime = 1099511628211n;
    var mask = (1n << 64n) - 1n;
    for (var i = 0; i < canonical.length; i++) {
      hash ^= BigInt(canonical.charCodeAt(i));
      hash = (hash * prime) & mask;
    }
    return "fnv1a64:" + hash.toString(16).padStart(16, "0");
  }
  function isActiveSeat(seatId) { return ACTIVE_SEATS.indexOf(seatId) !== -1; }
  function seatConnected(seat) {
    if (!seat || !isActiveSeat(seat.id) || seat.enabled === false) return false;
    var status = seat.connectionStatus || seat.connection_status || seat.connection || "";
    return status === "connected";
  }
  function chooseGateReviewer(p, seats) {
    var byId = {};
    (seats || []).forEach(function (seat) { byId[seat.id] = seat; });
    for (var i = 0; i < GATE_CANDIDATES.length; i++) {
      var id = GATE_CANDIDATES[i];
      if (id === p.proposerSeatId || id === p.executorSeatId ||
          id === p.reviewerSeatId) continue;
      if (seatConnected(byId[id])) return id;
    }
    return "";
  }
  function hasSecret(p) {
    var joined = Object.keys(p).map(function (key) {
      return typeof p[key] === "string" ? p[key] : "";
    }).join("\n") + "\n" + visualManifestText(p.visualEvidence);
    return SECRET_PATTERNS.some(function (pattern) { return pattern.test(joined); });
  }
  function hasPlaceholder(value) {
    return PLACEHOLDER_RE.test(String(value || ""));
  }
  function measurable(criteria) {
    var lines = String(criteria || "").split(/\n|؛|;/)
      .map(function (line) { return line.trim(); }).filter(Boolean);
    var token = /[0-9٠-٩%]|\bGO\b|\bNO-GO\b|pass|fail|اختبار|ناجح|فاشل|صفر|كل\s|جميع|على الأقل|لا يزيد|لا يقل/i;
    return lines.length >= 2 && token.test(criteria);
  }
  function artifactVerifiable(p) {
    return p.expectedResult.length >= 15 && p.artifactPlan.length >= 20 &&
      /artifact|مرجع|نسخة|بصمة|hash|sha|تقرير|ملف|رابط|اختبار|commit|version/i
        .test(p.artifactPlan);
  }
  function similarTitle(a, b) {
    var left = new Set(normalizeComparable(a).split(" ").filter(function (w) {
      return w.length > 2;
    }));
    var right = new Set(normalizeComparable(b).split(" ").filter(function (w) {
      return w.length > 2;
    }));
    if (!left.size || !right.size) return false;
    var common = 0;
    left.forEach(function (word) { if (right.has(word)) common++; });
    return common / Math.min(left.size, right.size) >= 0.8;
  }


  // مرآة صيغة scope_files الصارمة لمنفذ Antigravity
  // (antigravity-watcher/task-executor-core.mjs و
  // hq_antigravity_scope_files_valid في SQL): مسار نسبي دقيق في كل
  // سطر أو مجلد /**، بلا مسافات/مطلق/../wildcards أخرى/أسرار/تكرار.
  // تُفحص عند بوابة الاقتراح حتى لا يعتمد Ali بطاقة سيرفضها المنفذ،
  // ولا تلغي فحص الجهاز: فولدر إعدادات الجهاز وpreflight والبصمات
  // وحظر الفعل الخارجي تبقى عند التنفيذ، واعتماد الاقتراح لا يضيف
  // فولدرًا جديدًا لإعدادات الجهاز.
  function antigravityScopeFilesValid(scopeFiles) {
    var entries = String(scopeFiles || "").split(/[\n;]+/).map(function (e) {
      return e.trim().replace(/\\/g, "/");
    }).filter(Boolean);
    if (!entries.length || entries.length > 100) return false;
    var seen = {};
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      if (entry.length > 300 || /\s/.test(entry) || entry.charAt(0) === "/" ||
          /^[A-Za-z]:/.test(entry) || entry.indexOf("//") !== -1) return false;
      var segments = entry.split("/");
      if (segments.some(function (seg) {
        return seg === "" || seg === "." || seg === "..";
      })) return false;
      var base = entry;
      if (entry.slice(-3) === "/**") {
        base = entry.slice(0, -3);
        if (!base || base.indexOf("*") !== -1) return false;
      } else if (entry.indexOf("*") !== -1) return false;
      var baseSegments = base.split("/");
      var basename = baseSegments[baseSegments.length - 1] || "";
      if (baseSegments[0] === ".git" || baseSegments[0] === ".ssh" ||
          /^(\.env(\..*)?|credentials?(\..*)?|.*secret.*|.*\.pem|.*\.key|id_rsa.*|id_ed25519.*)$/i
            .test(basename)) return false;
      var key = entry.toLowerCase();
      if (seen[key]) return false;
      seen[key] = true;
    }
    return true;
  }
  function antigravityProposalOk(p) {
    return p.executorSeatId !== "antigravity" || (
      p.scopeKind === "execution" &&
      (p.workspaceAccess === "read" || p.workspaceAccess === "edit") &&
      !!String(p.workspacePath || "").trim() &&
      p.externalActionMode === "none" && !p.externalActions &&
      antigravityScopeFilesValid(p.scopeFiles));
  }

  function validateProposal(input, context) {
    context = context || {};
    var p = normalizeProposal(input, context.proposerSeatId);
    var seats = context.seats || [];
    var projects = context.projects || [];
    var bySeat = {};
    seats.forEach(function (seat) { bySeat[seat.id] = seat; });
    var checks = [];
    var errors = [];
    function check(key, ok, detail, manualWhenOk) {
      var criterion = CRITERIA.filter(function (item) { return item.key === key; })[0];
      var status = !ok ? "fail" : (manualWhenOk ? "needs_president" : "pass");
      checks.push({
        key: key,
        label: criterion ? criterion.label : key,
        status: status,
        detail: detail || ""
      });
      if (!ok) errors.push({ code: "proposal_" + key + "_invalid", criterion: key, detail: detail });
      return ok;
    }
    function present(value, min) {
      return String(value || "").trim().length >= min && !hasPlaceholder(value);
    }

    check("goal_why_now",
      present(p.title, 8) && present(p.goal, 20) && present(p.whyNow, 15) &&
        present(p.description, 30),
      "العنوان 8+ والهدف 20+ ولماذا الآن 15+ والوصف 30+ حرفًا، بلا عبارات مؤجلة/مجهولة. الجودة والأولوية حكم الرئيس.",
      true);
    check("room_fit",
      !!p.roomId && (!projects.length || projects.some(function (room) {
        return room.id === p.roomId;
      })),
      "الغرفة يجب أن توجد فعلًا؛ ملاءمتها للمشروع حكم الرئيس.", true);

    var scopeOk = antigravityProposalOk(p) &&
      ["internal", "execution"].includes(p.scopeKind) &&
      present(p.description, 30) &&
      (p.scopeKind === "internal"
        ? !p.workspacePath && p.workspaceAccess === "none" &&
          p.externalActionMode === "none" && !p.externalActions
        : present(p.scopeFiles, 5) || p.externalActionMode === "declared");
    check("scope_exact", scopeOk,
      "الداخلية بلا فولدر/وصول/فعل خارجي؛ التنفيذ يحتاج ملفات/نطاقًا أو فعلًا خارجيًا مصرحًا. منفذ Antigravity تحديدًا: تنفيذ بفولدر وread/edit وscope_files آلي صارم وبلا فعل خارجي، واعتماد Ali لا يتجاوز فولدر إعدادات الجهاز ولا preflight. كفاية الحدود حكم الرئيس.",
      true);

    var workspaceOk = ["none", "read", "edit"].includes(p.workspaceAccess) &&
      (p.workspaceAccess === "none"
        ? !p.workspacePath
        : present(p.workspacePath, 3) && present(p.scopeFiles, 5));
    check("workspace_access_files", workspaceOk,
      "أي قراءة/تعديل يحتاج فولدرًا دقيقًا وملفات/نطاقًا؛ الفولدر بلا وصول أو الوصول بلا فولدر مرفوض.",
      true);

    var externalOk = p.externalActionMode === "none"
      ? !p.externalActions
      : p.externalActionMode === "declared" && present(p.externalActions, 20);
    check("external_action_explicit", externalOk,
      "external_action_mode إلزامي: none مع نص فارغ، أو declared مع الفعل والوجهة/المستلم بالتفصيل. لا فعل خارجي أثناء الاقتراح أو المراجعة.",
      true);

    check("artifact_verifiable", artifactVerifiable(p),
      "النتيجة المتوقعة وخطة artifact يجب أن تسميا مرجعًا ونسخة/بصمة أو تقريرًا/ملفًا/اختبارًا قابلًا للفحص.",
      true);
    check("acceptance_measurable", measurable(p.acceptanceCriteria),
      "معايير القبول بندين على الأقل وفيها رقم/نسبة/اختبار/GO/حد قابل للقياس؛ كفايتها حكم الرئيس.",
      true);

    var gateReviewerSeatId = chooseGateReviewer(p, seats);
    var peopleOk = isActiveSeat(p.proposerSeatId) &&
      seatConnected(bySeat[p.proposerSeatId]) &&
      isActiveSeat(p.executorSeatId) && seatConnected(bySeat[p.executorSeatId]) &&
      isActiveSeat(p.reviewerSeatId) && seatConnected(bySeat[p.reviewerSeatId]) &&
      p.executorSeatId !== p.reviewerSeatId && !!gateReviewerSeatId;
    check("executor_reviewer_independent", peopleOk,
      gateReviewerSeatId
        ? "المقترح والمنفذ والمراجع متصلون ومفعّلون، والمراجع غير المنفذ، ومراجع البوابة المستقل: " + gateReviewerSeatId + "."
        : "يلزم مقترح ومنفذ ومراجع متصلون ومفعّلون، مراجع غير المنفذ، ونائب بوابة مستقل متصل عبر الجسر إن كان المقترح Muse أو تعارض الرئيس مع التنفيذ/المراجعة.",
      true);

    check("risks_permissions",
      present(p.risks, 20) && present(p.permissionsNeeded, 8) &&
        present(p.unknowns, 8),
      "المخاطر والصلاحيات المطلوبة وما لم يُثبت بعد يجب أن تكون مكتوبة، ولو بنفي صريح للصلاحيات الإضافية.",
      true);
    var costOk = present(p.costEstimate, 3) &&
      /[0-9٠-٩]|مجاني|صفر|لا تكلفة|بدون تكلفة/i.test(p.costEstimate);
    var timeOk = /[0-9٠-٩]/.test(p.timeEstimate) &&
      /دقيقة|دقائق|ساعة|ساعات|يوم|أيام|minute|hour|day/i.test(p.timeEstimate);
    check("cost_time_dependencies",
      costOk && timeOk && present(p.dependencies, 5),
      "التكلفة رقم أو صفر/مجاني صريح، والوقت رقم ووحدة، والاعتماديات مكتوبة ولو «لا اعتماديات».",
      true);

    var fingerprint = duplicateFingerprint(p);
    var existingProposals = (context.existingProposals || []).filter(function (item) {
      return item.id !== context.excludeProposalId &&
        !["president_rejected", "ali_rejected"].includes(item.status);
    });
    var existingTasks = (context.existingTasks || []).filter(function (item) {
      return item.status !== "منجزة" && item.status !== "مرفوضة";
    });
    var exactDuplicate = existingProposals.some(function (item) {
      var other = normalizeProposal(item, item.proposerSeatId || item.proposer_seat_id);
      return duplicateFingerprint(other) === fingerprint;
    }) || existingTasks.some(function (item) {
      return (item.roomId || item.project_id) === p.roomId &&
        normalizeComparable(item.title) === normalizeComparable(p.title) &&
        (item.assignee || item.assignee_seat_id || "") === p.executorSeatId;
    });
    var nearDuplicate = !exactDuplicate && (
      existingProposals.some(function (item) {
        return (item.roomId || item.project_id) === p.roomId &&
          similarTitle(item.title, p.title);
      }) || existingTasks.some(function (item) {
        return (item.roomId || item.project_id) === p.roomId &&
          similarTitle(item.title, p.title);
      }));
    check("duplicate_checked", !exactDuplicate,
      exactDuplicate
        ? "يوجد اقتراح نشط أو مهمة مفتوحة بنفس الغرفة والعنوان والمنفذ والنطاق تقريبًا."
        : nearDuplicate
          ? "لا تكرار مطابق آليًا، لكن يوجد عنوان قريب في الغرفة؛ الرئيس يفحصه يدويًا."
          : "لا تكرار مطابق في الاقتراحات النشطة أو المهام المفتوحة المقدمة للتحقق؛ التكرار المعنوي حكم الرئيس.",
      true);

    // حزمة بصرية: إلزامية عند visual_required أو عبارة بصرية
    // صريحة، وصيغتها تُفحص دائمًا إن حضرت حتى في مهمة نصية.
    // كلمة واجهة/تصميم العامة بلا حزمة تحذير «ناقص بصريًا» يظهر
    // في النتيجة والتنبيه والبطاقة، لا رفض ولا مرور صامت.
    var visualErrors = (p.visualRequired || p.visualEvidence)
      ? visualEvidenceErrors(p.visualEvidence) : [];
    var warnings = p.visualSuspected ? [{
      code: "visual_evidence_suspected_missing",
      criterion: "evidence_sources",
      detail: "النص يذكر واجهة/تصميم/شاشة بلا visual_required ولا حزمة بصرية؛ معلّمة ناقصة بصريًا. إن كان الحكم على الشكل فأضف سكرين manifest قبل التوزيع، وإلا صرّح أن المهمة نصية."
    }] : [];
    var evidenceOk = present(p.evidenceSources, 15) &&
      (p.externalActionMode !== "declared" ||
        /https?:\/\/|مصدر|رسمي|دليل|source|official/i.test(p.evidenceSources)) &&
      visualErrors.length === 0;
    check("evidence_sources", evidenceOk,
      visualErrors.length
        ? visualErrors.map(function (e) { return e.detail; }).join(" ")
        : "الأدلة/المصادر مكتوبة؛ الفعل الخارجي يحتاج مصدرًا أو دليلًا خامًا قابلًا للرجوع، أو نفيًا صريحًا للحاجة مع سبب. المهمة البصرية تحتاج حزمة سكرين manifest كاملة.",
      true);
    visualErrors.forEach(function (e) { errors.push(e); });
    check("no_secrets", !hasSecret(p),
      "فحص أنماط مفاتيح وتوكنات وكلمات سر معروفة؛ غياب النمط لا يثبت خلو كل صيغة غريبة، والرئيس يراجع النص.");
    check("stop_conditions",
      present(p.stopConditions, 20) &&
        /توقف|إيقاف|ارجع|لا تكمل|stop|halt|abort/i.test(p.stopConditions),
      "شروط الإيقاف تسمي متى يتوقف المنفذ ويرجع بدل التوسع أو التخمين.", true);
    var affirmativeAllowAlways =
      /(^|[^لا]\s)(allow\s+always|سماح\s+دائم|اعتماد\s+دائم)/i.test(
        [p.description, p.scopeFiles, p.externalActions, p.stopConditions].join("\n"));
    check("no_allow_always", p.noAllowAlwaysAck && !affirmativeAllowAlways,
      "إقرار صريح أن اعتماد Ali لهذه المهمة ونطاقها ونسختها فقط، ولا سماح دائم.");

    // كود البصري أولًا حتى يقرأ الموزع السبب الحقيقي لا معيارًا عامًا.
    errors = visualErrors.concat(errors.filter(function (e) {
      return visualErrors.indexOf(e) === -1;
    }));
    return {
      ok: errors.length === 0,
      proposal: p,
      checks: checks,
      errors: errors,
      warnings: warnings,
      gateReviewerSeatId: gateReviewerSeatId,
      duplicateFingerprint: fingerprint,
      contentHash: localContentHash(p)
    };
  }

  function validatePresidentChecklist(checklist, decision) {
    var errors = [];
    if (!Array.isArray(checklist)) {
      return { ok: false, errors: [{ code: "president_checklist_required" }], checklist: [] };
    }
    var byKey = {};
    checklist.forEach(function (item) {
      if (item && item.key) byKey[item.key] = item;
    });
    var normalized = CRITERIA.map(function (criterion) {
      var item = byKey[criterion.key] || {};
      var verdict = text(item.verdict, 20);
      var note = text(item.note, 2000);
      if (!["pass", "fail", "na"].includes(verdict)) {
        errors.push({ code: "president_checklist_incomplete", criterion: criterion.key });
      }
      if (note.length < 3) {
        errors.push({ code: "president_checklist_note_required", criterion: criterion.key });
      }
      return { key: criterion.key, label: criterion.label, verdict: verdict, note: note };
    });
    if (decision === "pass" && normalized.some(function (item) {
      return item.verdict === "fail";
    })) {
      errors.push({ code: "president_cannot_pass_failed_criterion" });
    }
    if ((decision === "changes" || decision === "reject") &&
        !normalized.some(function (item) { return item.verdict === "fail"; })) {
      errors.push({ code: "president_reason_required" });
    }
    return { ok: errors.length === 0, errors: errors, checklist: normalized };
  }

  function proposalError(code, message) {
    var err = new Error(message || code);
    err.code = code;
    return err;
  }

  var api = {
    CRITERIA: CRITERIA,
    STATUSES: STATUSES,
    GATE_CANDIDATES: GATE_CANDIDATES,
    normalizeProposal: normalizeProposal,
    normalizeComparable: normalizeComparable,
    duplicateFingerprint: duplicateFingerprint,
    canonicalProposal: canonicalProposal,
    localContentHash: localContentHash,
    ACTIVE_SEATS: ACTIVE_SEATS,
    RETIRED_SEATS: RETIRED_SEATS,
    isActiveSeat: isActiveSeat,
    seatConnected: seatConnected,
    chooseGateReviewer: chooseGateReviewer,
    validateProposal: validateProposal,
    normalizeVisualEvidence: normalizeVisualEvidence,
    visualEvidenceErrors: visualEvidenceErrors,
    visualSignals: visualSignals,
    visualManifestText: visualManifestText,
    validatePresidentChecklist: validatePresidentChecklist,
    proposalError: proposalError
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.HQTaskProposals = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
