/* suggestion-requests.js — طلب اقتراح تعديل موجه يدويًا من Ali.
 *
 * مكان يدوي واضح فقط: Ali يطلب وقت ما يحب من عضو بعينه اقتراح
 * تعديل واحد. لا جدولة ولا تناوب ولا إيقاع ولا طلب يتبعت من نفسه؛
 * تكرار الطلب قرار Ali كل مرة. رد العضو يذهب أولًا إلى Muse
 * الرئيس للفحص وكتابة رأي صريح، واللي يعدي بس يطلع Ali في
 * «مستنية قرارك». اعتماد Ali لا ينفذ شيئًا تلقائيًا: يحوّل
 * الاقتراح حسب نوعه لمهمة داخلية، أو مهمة صياغة نطاق تنفيذ دقيق
 * تمر ببوابة اقتراحات المهام/اعتماد النطاق القائمة، أو قرار ذاكرة
 * غرفة معتمد. اقتراح Muse نفسه لا يفحصه بنفسه.
 *
 * وحدة نقية بلا DOM ولا شبكة. الحارس الخادمي الحقيقي هو RPCs في
 * supabase/suggestion-requests.sql، والجسر يكرر الفحوص قبل النداء.
 */
(function (global) {
  "use strict";

  var STATUSES = [
    "awaiting_member",
    "awaiting_president",
    "president_changes_requested",
    "president_rejected",
    "awaiting_ali",
    "ali_changes_requested",
    "ali_rejected",
    "approved"
  ];
  var KINDS = ["internal_task", "execution_task", "room_memory", "process_ui"];
  var KIND_LABELS = {
    internal_task: "مهمة داخلية آمنة",
    execution_task: "تنفيذ — يمر ببوابة النطاق والاعتماد القائمة",
    room_memory: "قرار ذاكرة غرفة دائم",
    process_ui: "تعديل واجهة / عملية كمهمة داخلية"
  };
  var STATUS_LABELS = {
    awaiting_member: "عند العضو",
    awaiting_president: "عند Muse للفحص",
    president_changes_requested: "Muse طلب تعديلًا من العضو",
    president_rejected: "Muse رفضه بعد الفحص",
    awaiting_ali: "مستنية قرارك",
    ali_changes_requested: "طلبت تعديلًا",
    ali_rejected: "رفضته",
    approved: "اعتمدته وحُوّل"
  };
  // قوالب موضوع اختيارية بسيطة تملأ خانة الموضوع فقط، بلا أي
  // إرسال أو تكرار تلقائي. Ali يعدل النص بحرية قبل الإرسال.
  var TOPIC_TEMPLATES = [
    { key: "general", label: "عام — اقتراح تعديل واحد",
      topic: "اقتراح تعديل واحد يفيد المشروع دلوقتي" },
    { key: "ux", label: "تجربة استخدام / واجهة",
      topic: "اقتراح تعديل واحد يقلل لخبطة الواجهة أو خطواتها" },
    { key: "quality", label: "جودة / مراجعة",
      topic: "اقتراح تعديل واحد يرفع جودة الشغل أو يقلل أخطاءه" },
    { key: "speed", label: "سرعة / إزعاج أقل",
      topic: "اقتراح تعديل واحد يوفر وقت Ali أو يقلل إزعاجه" },
    { key: "risk", label: "مخاطرة / أمان",
      topic: "اقتراح تعديل واحد يسد مخاطرة أو ثغرة عملية" }
  ];
  var ACTIVE_SEATS = ["muse", "gemini", "instinct", "instinct-2", "antigravity"];
  var RETIRED_SEATS = ["chatgpt", "claude"];
  // لا مقاعد يدوية بعد قرار Ali الإداري 2026-12-25: الفريق النشط
  // خمسة متصلون فقط، والطلب الجديد لغيرهم مرفوض لا «يدوي للنسخ».
  var MANUAL_SEATS = [];
  var REVIEW_CHECKS = [
    { key: "clarity", label: "الوضوح" },
    { key: "feasibility", label: "الجدوى" },
    { key: "cost_risk", label: "التكلفة والمخاطرة" },
    { key: "duplicate_conflict", label: "لا تكرار ولا تعارض مع قرارات ومهام" },
    { key: "evidence", label: "الدليل أو المثال" },
    { key: "worth_ali_time", label: "يستحق وقت Ali" }
  ];
  var SECRET_PATTERNS = [
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i,
    /\bAIza[0-9A-Za-z_-]{20,}\b/,
    /\bsb_(?:secret|publishable)_[0-9A-Za-z_-]{12,}\b/,
    /\bsk-(?:proj-)?[0-9A-Za-z_-]{20,}\b/,
    /\beyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\b/,
    /\bBearer\s+[0-9A-Za-z._~+/-]{16,}/i,
    /(password|passwd|api[_ -]?key|access[_ -]?token|secret)\s*[:=]\s*\S{6,}/i,
    /(كلمة\s*السر|كلمة\s*المرور|مفتاح\s*API|توكن)\s*[:=]\s*\S{6,}/
  ];

  function text(value) { return String(value == null ? "" : value).trim(); }
  function hasSecret(value) {
    var body = String(value || "");
    return SECRET_PATTERNS.some(function (pattern) { return pattern.test(body); });
  }
  function seatConnected(seat) {
    return !!seat && seat.enabled !== false && seat.connection === "connected";
  }
  function isManualSeat(seatId) { return MANUAL_SEATS.indexOf(seatId) !== -1; }
  function isActiveSeat(seatId) { return ACTIVE_SEATS.indexOf(seatId) !== -1; }
  function isRetiredSeat(seatId) { return RETIRED_SEATS.indexOf(seatId) !== -1; }

  function normalizeRequest(input) {
    input = input || {};
    return {
      memberSeatId: text(input.memberSeatId || input.member_seat_id),
      roomId: text(input.roomId || input.project_id || input.projectId),
      topic: text(input.topic) || "اقتراح تعديل واحد يفيد المشروع دلوقتي",
      reason: text(input.reason),
      constraints: text(input.constraints),
      kind: KINDS.indexOf(input.kind) !== -1 ? input.kind : "internal_task",
      dueAt: text(input.dueAt || input.due_at) || null
    };
  }

  // طلب يدوي فقط لعضو نشط متصل من الخمسة؛ أي معرّف قديم خارجهم
  // مرفوض صراحة ولا يتحول لطلب يدوي أو نص للنسخ.
  function validateRequest(input, seats, rooms) {
    var req = normalizeRequest(input);
    var errors = [];
    var seat = (seats || []).filter(function (s) { return s.id === req.memberSeatId; })[0];
    var room = (rooms || []).filter(function (r) { return r.id === req.roomId; })[0];
    if (!isActiveSeat(req.memberSeatId) || !seat || seat.enabled === false) {
      errors.push({ code: isRetiredSeat(req.memberSeatId)
          ? "suggestion_member_retired" : "suggestion_member_invalid",
        message: "اختر عضوًا نشطًا من الفريق الحالي: Muse أو Gemini أو Instinct ١ أو Instinct ٢ أو Antigravity." });
    } else if (!seatConnected(seat)) {
      errors.push({ code: "suggestion_member_not_connected",
        message: "العضو النشط ده غير متصل حاليًا، فلا منشن يوقظه ولا طلب يدوي بديل." });
    }
    if (!room) {
      errors.push({ code: "suggestion_room_invalid",
        message: "اختر غرفة أو مشروعًا موجودًا." });
    }
    if (req.topic.length < 8 || req.topic.length > 300) {
      errors.push({ code: "suggestion_topic_invalid",
        message: "الموضوع من 8 إلى 300 حرف، أو سيبه عامًا." });
    }
    if (req.reason.length > 1000 || req.constraints.length > 1000) {
      errors.push({ code: "suggestion_context_too_long",
        message: "السبب والقيود كل واحد حتى 1000 حرف." });
    }
    if (req.dueAt && isNaN(Date.parse(req.dueAt))) {
      errors.push({ code: "suggestion_due_invalid",
        message: "موعد الرد الاختياري غير صالح." });
    }
    if (hasSecret([req.topic, req.reason, req.constraints].join("\n"))) {
      errors.push({ code: "suggestion_secret_detected",
        message: "فيه نمط سر في الطلب؛ شيله قبل الإرسال." });
    }
    return {
      ok: errors.length === 0,
      errors: errors,
      request: req,
      manual: false
    };
  }

  function requestMarker(requestId) {
    return "[طلب اقتراح تعديل: " + text(requestId) + "]";
  }

  // كود قصير للعرض فقط (#D0F5 من أول 4 hex): Ali والعضو يشوفوا
  // رقمًا صغيرًا يميز الطلب، والUUID الكامل يفضل داخليًا في
  // العلامة الخادمية والربط بين الرد والفحص والقرار والتحويل.
  // الكود مش مفتاح ولا يغني عن UUID في أي منطق.
  function shortCode(requestId) {
    var hex = text(requestId).replace(/[^0-9a-f]/gi, "");
    return hex.length >= 4 ? "#" + hex.slice(0, 4).toUpperCase() : "";
  }

  var MARKER_RE =
    /\[طلب اقتراح تعديل:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/i;
  function parseRequestMarker(body) {
    var match = MARKER_RE.exec(String(body || ""));
    if (!match) return null;
    return { id: match[1].toLowerCase(), code: shortCode(match[1]) };
  }

  // رسالة الإيقاظ مولّدة من قالبنا (طلب أول أو إعادة إيقاظ بطلب
  // تعديل)، فتتعرف بجمل القالب الثابتة مع العلامة. رد العضو
  // بالعناوين الستة لا يحمل جمل القالب، فلا يُطوى ولا يختفي
  // اقتراحه من الشات. العرض فقط: النص الأصلي والعلامة كما هما.
  function isWakeMessage(body) {
    var value = String(body || "");
    return !!parseRequestMarker(value) &&
      (value.indexOf("ده طلب اقتراح تعديل واحد من Ali") !== -1 ||
        value.indexOf("طلب تعديل اقتراحك قبل ما يكمل") !== -1);
  }

  // ملخص عرض من نص الإيقاظ نفسه لو سجل الطلب مش محمل بعد:
  // الموضوع والغرفة من سطور القالب، وملحوظة طلب التعديل إن وجدت.
  function wakeSummary(body) {
    var value = String(body || "");
    var parsed = parseRequestMarker(value);
    function line(label) {
      var match = new RegExp("^" + label + ":\\s*(.+)$", "m").exec(value);
      return match ? match[1].trim() : "";
    }
    var change = /طلب تعديل اقتراحك قبل ما يكمل:\s*(.+)/.exec(value);
    return {
      id: parsed ? parsed.id : "",
      code: parsed ? parsed.code : "",
      topic: line("الموضوع"),
      room: line("الغرفة/المشروع"),
      changeNote: change ? change[1].trim() : ""
    };
  }

  // نص الإيقاظ: request اقتراح لا تنفيذ، بصيغة رد ثابتة حتى يقدر
  // Muse يفحصه ويقارنه. الرد يرجع بمنشن Muse وبالعلامة نفسها.
  function buildRequestMessage(request, seat, room) {
    var req = normalizeRequest(request);
    var handle = seat && seat.handle ? seat.handle : req.memberSeatId;
    var lines = [
      "@" + handle + " " + requestMarker(request && request.id),
      "ده طلب اقتراح تعديل واحد من Ali، وMuse الرئيس هيفحص ردك الأول ويكتب رأيه، وبعدين اللي يعدي بس يطلع Ali يقول تمام أو لا. ده request اقتراح بس: لا تنفيذ، ولا نشر، ولا إرسال برا، ولا اعتماد ضمني.",
      "الغرفة/المشروع: " + (room && room.name ? room.name : req.roomId),
      "الموضوع: " + req.topic
    ];
    if (req.reason) lines.push("ليه دلوقتي: " + req.reason);
    if (req.constraints) lines.push("قيود: " + req.constraints);
    if (req.dueAt) lines.push("موعد رد مقترح: " + req.dueAt);
    lines.push(
      "رد باقتراح تعديل واحد محدد بس، واذكر العلامة " +
      requestMarker(request && request.id) + " واعمل منشن @Muse، بالعناوين دي:",
      "المشكلة: ...",
      "التعديل المقترح: ...",
      "الفائدة: ...",
      "التكلفة/المخاطرة: ...",
      "الدليل/المثال: ...",
      "ما يحتاجه للتنفيذ: ...",
      "لو مفيش اقتراح يستحق، قول كده صراحة وسببه بدل اقتراح ضعيف."
    );
    return lines.join("\n");
  }

  function normalizeReply(input) {
    input = input || {};
    return {
      problem: text(input.problem),
      change: text(input.change || input.proposed_change),
      benefit: text(input.benefit),
      costRisk: text(input.costRisk || input.cost_risk),
      evidence: text(input.evidence),
      needs: text(input.needs || input.execution_needs),
      sourceMessageId: text(input.sourceMessageId || input.source_message_id) || null
    };
  }

  function validateReply(input) {
    var reply = normalizeReply(input);
    var errors = [];
    var fields = [
      ["problem", "المشكلة", 15, 2000],
      ["change", "التعديل المقترح", 15, 3000],
      ["benefit", "الفائدة", 10, 2000],
      ["costRisk", "التكلفة/المخاطرة", 10, 2000],
      ["evidence", "الدليل/المثال", 10, 3000],
      ["needs", "ما يحتاجه للتنفيذ", 5, 2000]
    ];
    fields.forEach(function (field) {
      var value = reply[field[0]];
      if (value.length < field[2] || value.length > field[3]) {
        errors.push({ code: "suggestion_reply_" + field[0] + "_invalid",
          message: field[1] + " من " + field[2] + " إلى " + field[3] + " حرف." });
      }
    });
    if (hasSecret(fields.map(function (f) { return reply[f[0]]; }).join("\n"))) {
      errors.push({ code: "suggestion_secret_detected",
        message: "فيه نمط سر في الرد؛ لا يُسجل." });
    }
    return { ok: errors.length === 0, errors: errors, reply: reply };
  }

  // فحص Muse: قرار pass يطلع Ali بتوصية اعتماد أو تعديل محسّن،
  // وchanges يرجع للعضو بسؤال محدد، وreject يقفل بسجل شفاف.
  // اقتراح Muse نفسه ممنوع من فحص نفسه هنا وخادميًا.
  function validatePresidentReview(request, input) {
    input = input || {};
    var errors = [];
    var decision = text(input.decision);
    var recommendation = text(input.recommendation);
    var note = text(input.note);
    var improvedText = text(input.improvedText || input.improved_text);
    var checks = input.checks && typeof input.checks === "object" ? input.checks : {};
    if (request && request.memberSeatId === "muse") {
      errors.push({ code: "suggestion_self_review_forbidden",
        message: "اقتراح Muse لا يفحصه بنفسه؛ يطلع Ali موسومًا بلا فحص رئيس." });
    }
    if (["pass", "changes", "reject"].indexOf(decision) === -1) {
      errors.push({ code: "suggestion_review_decision_invalid",
        message: "قرار الفحص pass أو changes أو reject." });
    }
    if (decision === "pass" &&
        ["approve", "changes"].indexOf(recommendation) === -1) {
      errors.push({ code: "suggestion_recommendation_invalid",
        message: "التمرير لAli يحتاج توصية: أوصي بالاعتماد أو أوصي بتعديل محسّن." });
    }
    if (decision === "pass" && recommendation === "changes" &&
        improvedText.length < 15) {
      errors.push({ code: "suggestion_improved_text_required",
        message: "توصية التعديل تحتاج النسخة المحسنة مكتوبة لAli." });
    }
    if (note.length < 15 || note.length > 3000) {
      errors.push({ code: "suggestion_review_note_required",
        message: "رأي Muse مكتوب صراحة من 15 إلى 3000 حرف." });
    }
    var normalizedChecks = {};
    REVIEW_CHECKS.forEach(function (check) {
      var value = checks[check.key];
      normalizedChecks[check.key] =
        value === true || value === "pass" ? "pass"
        : value === false || value === "fail" ? "fail" : "";
      if (!normalizedChecks[check.key]) {
        errors.push({ code: "suggestion_review_check_missing",
          message: "فحص «" + check.label + "» ناقص." });
      }
    });
    if (decision === "pass" && REVIEW_CHECKS.some(function (check) {
      return normalizedChecks[check.key] === "fail";
    })) {
      errors.push({ code: "suggestion_cannot_pass_failed_check",
        message: "لا تمرير لAli وفحص من الستة فاشل؛ ارجع للعضو أو ارفض بسبب." });
    }
    if (hasSecret(note + "\n" + improvedText)) {
      errors.push({ code: "suggestion_secret_detected",
        message: "فيه نمط سر في رأي الفحص؛ لا يُسجل." });
    }
    return {
      ok: errors.length === 0,
      errors: errors,
      review: {
        decision: decision,
        recommendation: decision === "pass" ? recommendation
          : decision === "reject" ? "reject" : "changes",
        note: note,
        improvedText: improvedText,
        checks: normalizedChecks
      }
    };
  }

  function validateAliDecision(request, decision, note) {
    var errors = [];
    decision = text(decision);
    note = text(note);
    if (!request || request.status !== "awaiting_ali") {
      errors.push({ code: "suggestion_not_awaiting_ali",
        message: "الاقتراح لسه ما عدّاش فحص Muse، فلا قرار لAli عليه الآن." });
    }
    if (["approve", "changes", "reject"].indexOf(decision) === -1) {
      errors.push({ code: "suggestion_ali_decision_invalid",
        message: "قرار Ali: اعتماد أو طلب تعديل أو رفض." });
    }
    if (decision === "changes" && note.length < 5) {
      errors.push({ code: "suggestion_ali_note_required",
        message: "طلب التعديل يحتاج ملحوظة محددة ترجع للعضو عبر Muse." });
    }
    if (note.length > 2000 || hasSecret(note)) {
      errors.push({ code: "suggestion_ali_note_invalid",
        message: "ملاحظة القرار حتى 2000 حرف وبلا أسرار." });
    }
    return { ok: errors.length === 0, errors: errors, decision: decision, note: note };
  }

  function suggestionTitle(request) {
    var change = text(request && request.reply && request.reply.change) ||
      text(request && request.topic);
    var first = change.split(/\n/)[0].trim();
    return ("اقتراح تعديل: " + first).slice(0, 140);
  }

  function suggestionBody(request) {
    var reply = (request && request.reply) || {};
    var lines = [
      "طلب اقتراح تعديل يدوي من Ali [suggestion:" + text(request && request.id) + "]",
      "الموضوع: " + text(request && request.topic),
      "المشكلة: " + text(reply.problem),
      "التعديل المقترح: " + text(reply.change),
      "الفائدة: " + text(reply.benefit),
      "التكلفة/المخاطرة: " + text(reply.costRisk),
      "الدليل/المثال: " + text(reply.evidence),
      "ما يحتاجه للتنفيذ: " + text(reply.needs)
    ];
    if (request && request.presidentNote) {
      lines.push("رأي Muse بعد الفحص: " + text(request.presidentNote));
    }
    if (request && request.improvedText) {
      lines.push("النسخة المحسنة التي أوصى بها Muse: " +
        text(request.improvedText));
    }
    if (request && request.aliNote) {
      lines.push("ملاحظة اعتماد Ali: " + text(request.aliNote));
    }
    return lines.join("\n\n");
  }

  // خطة التحويل بعد اعتماد Ali. الاعتماد وحده لا ينفذ: التنفيذي
  // يتحول لمهمة داخلية لصياغة نطاق دقيق واقتراح مهمة عبر البوابة
  // القائمة، فلا فولدر ولا فعل خارجي يبدأ من اقتراح غامض.
  function conversionPlan(request) {
    var kind = request && KINDS.indexOf(request.kind) !== -1
      ? request.kind : "internal_task";
    if (kind === "room_memory") {
      return {
        type: "room_memory",
        roomId: request.roomId,
        memoryKind: "decision",
        body: text(request.improvedText) ||
          text(request.reply && request.reply.change),
        proposedBy: request.memberSeatId,
        presidentNote: text(request.presidentNote),
        presidentRecommendation: request.memberSeatId === "muse" ? null : "pass"
      };
    }
    if (kind === "execution_task") {
      return {
        type: "task",
        task: {
          roomId: request.roomId,
          title: ("صياغة نطاق تنفيذ: " + suggestionTitle(request)).slice(0, 140),
          description: suggestionBody(request) +
            "\n\nالمطلوب هنا داخلي فقط: صياغة نطاق تنفيذ دقيق " +
            "(فولدر/ملفات/فعل خارجي/نتيجة/مخاطر/شروط إيقاف) ثم تقديمه " +
            "كاقتراح مهمة عبر بوابة الرئيس ونائب مستقل واعتماد Ali على " +
            "النطاق الدقيق. لا تنفيذ ولا فولدر ولا فعل خارجي قبل ذلك.",
          criteria: "اقتراح مهمة كامل الحقول مرّ ببوابة الرئيس/النائب، " +
            "أو رفض موثق بسبب؛ ولا تنفيذ قبل اعتماد Ali على النطاق الدقيق.",
          assignee: "muse",
          reviewerSeatId: request.memberSeatId === "muse" ? "" : request.memberSeatId,
          scopeKind: "internal",
          workspacePath: "",
          workspaceAccess: "none",
          scopeFiles: "",
          externalActions: "",
          expectedResult: "اقتراح مهمة تنفيذ بنطاق دقيق جاهز لبوابة الاعتماد القائمة."
        }
      };
    }
    return {
      type: "task",
      task: {
        roomId: request.roomId,
        title: suggestionTitle(request),
        description: suggestionBody(request),
        criteria: "تنفيذ التعديل المعتمد داخل المقر فقط، وعرض النتيجة " +
          "بمرجع قابل للفحص؛ أي فولدر أو فعل خارجي يوقف العمل ويحتاج " +
          "بطاقة نطاق واعتماد Ali من جديد.",
        assignee: request.memberSeatId,
        reviewerSeatId: request.memberSeatId === "muse" ? "" : "muse",
        scopeKind: "internal",
        workspacePath: "",
        workspaceAccess: "none",
        scopeFiles: "",
        externalActions: "",
        expectedResult: "نتيجة التعديل المعتمد بمرجع/نسخة قابلة للمراجعة المستقلة."
      }
    };
  }

  function counts(requests) {
    var all = Array.isArray(requests) ? requests : [];
    function n(statuses) {
      return all.filter(function (r) { return statuses.indexOf(r.status) !== -1; }).length;
    }
    return {
      awaitingAli: n(["awaiting_ali"]),
      awaitingMember: n(["awaiting_member", "president_changes_requested",
        "ali_changes_requested"]),
      awaitingPresident: n(["awaiting_president"]),
      history: n(["president_rejected", "ali_rejected", "approved"]),
      total: all.length
    };
  }

  var api = {
    STATUSES: STATUSES,
    KINDS: KINDS,
    KIND_LABELS: KIND_LABELS,
    STATUS_LABELS: STATUS_LABELS,
    TOPIC_TEMPLATES: TOPIC_TEMPLATES,
    ACTIVE_SEATS: ACTIVE_SEATS,
    RETIRED_SEATS: RETIRED_SEATS,
    MANUAL_SEATS: MANUAL_SEATS,
    isActiveSeat: isActiveSeat,
    isRetiredSeat: isRetiredSeat,
    REVIEW_CHECKS: REVIEW_CHECKS,
    normalizeRequest: normalizeRequest,
    validateRequest: validateRequest,
    requestMarker: requestMarker,
    shortCode: shortCode,
    parseRequestMarker: parseRequestMarker,
    isWakeMessage: isWakeMessage,
    wakeSummary: wakeSummary,
    buildRequestMessage: buildRequestMessage,
    normalizeReply: normalizeReply,
    validateReply: validateReply,
    validatePresidentReview: validatePresidentReview,
    validateAliDecision: validateAliDecision,
    suggestionTitle: suggestionTitle,
    suggestionBody: suggestionBody,
    conversionPlan: conversionPlan,
    counts: counts,
    hasSecret: hasSecret
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.HQSuggestionRequests = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
