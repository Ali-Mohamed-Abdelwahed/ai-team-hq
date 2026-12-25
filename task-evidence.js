/* task-evidence.js — عرض وحزمة سجل أدلة المهام الخام.
 *
 * وحدة نقية بلا DOM ولا شبكة. مصدر الوقائع هو صفوف
 * public.task_evidence_events كما رجعت من قاعدة البيانات، مرتبة
 * بوقت الخادم. ملخص المنفذ ليس واقعة مسجلة ويُعرض منفصلًا دائمًا.
 * السجل داخلي append-only، لا توقيع تشفيري مستقل، وهوية Instinct
 * ما زالت بسر عائلة جسر مشترك حتى فصل الأسرار.
 */
(function (global) {
  "use strict";

  var ACTION_LABELS = {
    claim: "استلام claim",
    submit: "تسليم submit",
    review: "مراجعة review",
    approval: "قرار اعتماد approval",
    scope: "نطاق scope",
    distribute: "توزيع distribute",
    reassign: "إعادة إسناد reassign",
    cancel: "إلغاء cancel",
    review_package_generated: "توليد حزمة مراجعة review_package_generated"
  };
  var OUTCOME_LABELS = {
    success: "نجاح success",
    rejected: "رفض rejected"
  };

  function text(value, max) {
    var out = String(value == null ? "" : value).trim();
    return max ? out.slice(0, max) : out;
  }

  function normalizeEvent(event) {
    event = event || {};
    return {
      id: text(event.id, 120),
      taskId: text(event.taskId || event.task_id, 120),
      attemptedTaskId: text(
        event.attemptedTaskId || event.attempted_task_id || event.taskId || event.task_id,
        120),
      roomId: text(event.roomId || event.project_id, 120),
      actorSeatId: text(event.actorSeatId || event.actor_seat_id, 120),
      actorLabel: text(event.actorLabel || event.actor_label, 160),
      action: text(event.action, 40),
      outcome: text(event.outcome, 40),
      errorCode: text(event.errorCode || event.error_code, 120),
      decision: text(event.decision, 40),
      scopeVersion: event.scopeVersion == null && event.scope_version == null
        ? null : Number(event.scopeVersion == null ? event.scope_version : event.scopeVersion),
      claimVersion: event.claimVersion == null && event.claim_version == null
        ? null : Number(event.claimVersion == null ? event.claim_version : event.claimVersion),
      artifactRef: text(event.artifactRef || event.artifact_ref, 1000),
      artifactVersion: text(event.artifactVersion || event.artifact_version, 500),
      artifactDigest: text(event.artifactDigest || event.artifact_digest, 80),
      packageId: text(event.packageId || event.package_id, 120),
      packageDigest: text(event.packageDigest || event.package_digest, 80),
      summary: text(event.summary, 500),
      occurredAt: text(event.occurredAt || event.occurred_at, 80)
    };
  }

  function sortEvents(events) {
    return (Array.isArray(events) ? events : []).map(normalizeEvent).sort(function (a, b) {
      return String(a.occurredAt).localeCompare(String(b.occurredAt)) ||
        String(a.id).localeCompare(String(b.id));
    });
  }

  function eventsForTask(events, taskId) {
    var wanted = text(taskId, 120);
    return sortEvents(events).filter(function (event) {
      return event.taskId === wanted || event.attemptedTaskId === wanted;
    });
  }

  function formatEvidenceTime(iso) {
    var date = new Date(iso);
    if (!iso || Number.isNaN(date.getTime())) return "وقت غير صالح: " + (iso || "غير مذكور");
    var cairo;
    try {
      cairo = new Intl.DateTimeFormat("ar-EG", {
        timeZone: "Africa/Cairo",
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit",
        hourCycle: "h23"
      }).format(date);
    } catch (e) {
      cairo = date.toISOString();
    }
    return cairo + " بتوقيت القاهرة (Africa/Cairo) · " +
      date.toISOString() + " UTC";
  }

  function actorName(event, seatNames) {
    seatNames = seatNames || {};
    return seatNames[event.actorSeatId] || event.actorLabel ||
      event.actorSeatId || "فاعل غير مذكور";
  }

  function formatEvidenceEvent(event, seatNames) {
    var e = normalizeEvent(event);
    var parts = [
      formatEvidenceTime(e.occurredAt),
      "الفاعل: " + actorName(e, seatNames) +
        (e.actorSeatId ? " (" + e.actorSeatId + ")" : ""),
      "الفعل: " + (ACTION_LABELS[e.action] || e.action || "غير مذكور"),
      "النتيجة: " + (OUTCOME_LABELS[e.outcome] || e.outcome || "غير مذكورة")
    ];
    if (e.errorCode) parts.push("كود الرفض: " + e.errorCode);
    if (e.decision) parts.push("القرار: " + e.decision);
    if (e.scopeVersion != null && Number.isFinite(e.scopeVersion)) {
      parts.push("نسخة النطاق: " + e.scopeVersion);
    }
    if (e.claimVersion != null && Number.isFinite(e.claimVersion)) {
      parts.push("نسخة القفل: " + e.claimVersion);
    }
    if (e.artifactRef || e.artifactVersion) {
      parts.push("artifact: " + (e.artifactRef || "غير مذكور") +
        " · نسخة " + (e.artifactVersion || "غير مذكورة"));
    }
    if (e.artifactDigest) parts.push("بصمة محتوى artifact: " + e.artifactDigest);
    if (e.packageId || e.packageDigest) {
      parts.push("حزمة مراجعة: " + (e.packageId || "غير مذكورة") +
        " · بصمة الحزمة " + (e.packageDigest || "غير مذكورة"));
    }
    if (e.summary) parts.push("وصف الحدث المسجل: " + e.summary);
    if (e.id) parts.push("معرّف الحدث: " + e.id);
    return parts.join(" · ");
  }

  function seatDisplay(seatId, seatNames) {
    if (!seatId) return "غير محدد";
    return (seatNames && seatNames[seatId]) || seatId;
  }


  // التسلسل القانوني للحزمة/المانيفست: مفاتيح كائن مرتبة أبجديًا
  // في كل مستوى، مصفوفات بترتيبها، نصوص NFC بسطور LF موحدة،
  // وأرقام منتهية فقط. البصمة SHA-256 على بايتات UTF-8 لهذا النص
  // القانوني؛ أي تعديل محتوى بعده يغير البصمة فيُرفض عند المراجعة.
  function canonicalString(value) {
    return String(value).normalize("NFC").replace(/\r\n?/g, "\n");
  }
  function canonicalizePacketValue(value) {
    if (value === null || value === undefined) return "null";
    if (typeof value === "string") return JSON.stringify(canonicalString(value));
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        var numErr = new Error("رقم غير منتهٍ لا يدخل تسلسلًا قانونيًا.");
        numErr.code = "packet_canonical_invalid";
        throw numErr;
      }
      return JSON.stringify(value);
    }
    if (typeof value === "boolean") return value ? "true" : "false";
    if (Array.isArray(value)) {
      return "[" + value.map(canonicalizePacketValue).join(",") + "]";
    }
    if (typeof value === "object") {
      return "{" + Object.keys(value).sort().map(function (key) {
        return JSON.stringify(canonicalString(key)) + ":" +
          canonicalizePacketValue(value[key]);
      }).join(",") + "}";
    }
    var typeErr = new Error("نوع لا يدخل تسلسلًا قانونيًا: " + typeof value);
    typeErr.code = "packet_canonical_invalid";
    throw typeErr;
  }
  // نص الحزمة القانوني: سطور LF، بلا سطر أخير زائد، وبلا تغيير
  // أي محتوى آخر. ترويسة التسجيل (package_id/البصمات) خارج هذا
  // النص فلا تدخل بصمتها في نفسها.
  function canonicalPacketText(packetText) {
    return canonicalString(packetText == null ? "" : packetText)
      .replace(/\n+$/, "");
  }
  function reviewPackageHeader(registration) {
    registration = registration || {};
    return [
      "[حزمة مراجعة مسجلة — خارج نص الحزمة القانوني]",
      "package_id: " + (registration.packageId || registration.package_id || ""),
      "package_digest: " +
        (registration.packageDigest || registration.package_digest || ""),
      "artifact_digest: " +
        (registration.artifactDigest || registration.artifact_digest || ""),
      "generating_seat: " +
        (registration.generatingSeatId || registration.generating_seat_id || ""),
      "generated_at: " +
        (registration.generatedAt || registration.generated_at || ""),
      "--- نص الحزمة القانوني يبدأ بعد هذا السطر ---"
    ].join("\n");
  }

  function buildReviewEvidencePacket(input) {
    input = input || {};
    if (input.evidenceAvailable !== true) {
      var unavailable = new Error(
        "سجل الأدلة الخام غير مفعّل بعد؛ طبّق supabase/task-evidence.sql أولًا. " +
        "لا تُولَّد حزمة تدّعي أنها خام قبل ذلك.");
      unavailable.code = "task_evidence_unavailable";
      throw unavailable;
    }
    var task = input.task || {};
    var room = input.room || {};
    var seatNames = input.seatNames || {};
    var events = eventsForTask(input.events || [], task.id);
    var reviewerId = text(task.reviewerSeatId || task.reviewer_seat_id, 120);
    var executorId = text(
      task.artifactSubmittedBySeatId || task.artifact_submitted_by_seat_id ||
      task.claimedBySeatId || task.claimed_by_seat_id || task.assignee ||
      task.assignee_seat_id, 120);
    var artifactRef = text(task.artifactRef || task.artifact_ref, 1000);
    var artifactVersion = text(task.artifactVersion || task.artifact_version, 500);
    var artifactDigest = text(task.artifactDigest || task.artifact_digest, 80);
    var lines = [
      "طلب مراجعة مستقلة بالأدلة الخام — مقر فريق AI",
      "إلى المراجع المحدد: " + seatDisplay(reviewerId, seatNames) +
        (reviewerId ? " (" + reviewerId + ")" : ""),
      "الغرفة: " + (room.name || task.roomId || task.project_id || "غير مذكورة"),
      "",
      "بطاقة المهمة والنطاق المعتمد كما هي مسجلة:",
      "- معرّف المهمة: " + (task.id || "غير مذكور"),
      "- العنوان: " + (task.title || "غير مذكور"),
      "- الوصف: " + (task.description || "غير مذكور"),
      "- معايير القبول: " + (task.criteria || task.acceptance_criteria || "غير مذكورة"),
      "- نوع المهمة: " + ((task.scopeKind || task.scope_kind) === "execution"
        ? "تنفيذ" : "داخلية آمنة"),
      "- نسخة النطاق: " + (task.scopeVersion || task.scope_version || 1) +
        " · النسخة المعتمدة: " +
        (task.approvedScopeVersion == null && task.approved_scope_version == null
          ? "لا اعتماد مسجل"
          : (task.approvedScopeVersion == null
            ? task.approved_scope_version : task.approvedScopeVersion)) +
        " · حالة الاعتماد: " + (task.approvalStatus || task.approval_status || "غير مذكورة"),
      "- الفولدر الدقيق: " + (task.workspacePath || task.workspace_path || "لا فولدر") +
        " · الوصول: " + (task.workspaceAccess || task.workspace_access || "none"),
      "- الملفات/النطاق: " + (task.scopeFiles || task.scope_files || "غير مذكورة"),
      "- فعل خارجي معتمد في البطاقة: " +
        (task.externalActions || task.external_actions ||
          "لا إرسال ولا نشر ولا دفع ولا تغيير حساب"),
      "- النتيجة المتوقعة: " + (task.expectedResult || task.expected_result || "غير مذكورة"),
      "- المنفذ: " + seatDisplay(executorId, seatNames) +
        (executorId ? " (" + executorId + ")" : ""),
      "- مرجع artifact المطلوب الحكم عليه: " + (artifactRef || "غير مسلم بعد"),
      "- نسخة artifact الدقيقة: " + (artifactVersion || "غير مسلمة بعد"),
      "- بصمة محتوى artifact (SHA-256): " +
        (artifactDigest || "غير مسلمة — نسخة قديمة بلا بصمة لا تُغلق بمراجعة جديدة؛ يلزم إعادة تسليم بنفس المرجع والنسخة مع البصمة"),
      "",
      "وقائع مسجلة خام من task_evidence_events، مرتبة بوقت الخادم:",
    ];
    if (events.length) {
      events.forEach(function (event, index) {
        lines.push((index + 1) + ". " + formatEvidenceEvent(event, seatNames));
      });
    } else {
      lines.push("لا أحداث أدلة مسجلة لهذه المهمة بعد. غياب الحدث ليس دليل نجاح أو رفض.");
    }
    lines.push(
      "",
      "ملخص المنفذ — ادعاء منفصل، ليس واقعة مسجلة ولا جزءًا من السجل الخام:",
      text(task.resultSummary || task.result_summary, 4000) || "لا ملخص منفذ مسجل.",
      "",
      "حدود ما يثبته السجل:",
      "- السجل يثبت ما سجله نظام المقر عن محاولات claim/submit/review وانتقالات النطاق/الاعتماد، بتواقيت خادمية وأكواد رفض كما هي.",
      "- هو سجل نظام داخلي append-only، لا توقيع تشفيري مستقل، ولا يثبت وحده صحة محتوى artifact أو وقوع فعل خارج النظام.",
      "- هوية Instinct ما زالت بسر عائلة جسر مشترك حتى فصل الأسرار؛ actor_seat_id هو كرسي الجسر المطابق للسر، لا إثبات تشفيري منفصل لكل حساب Instinct.",
      "- أي حدث غائب أو evidence_log_failed ظاهر في رد الجسر يعني فجوة دليل يجب التحفظ عليها، لا افتراض أن المحاولة لم تحدث.",
      "- بصمة المحتوى تربط الحكم بمحتوى artifact أو manifestه القانوني كما سلّمه المنفذ؛ هي لا تثبت وحدها أن المحتوى صحيح، وعلى المراجع حساب بصمة ما فحصه فعلًا ومقارنتها قبل GO.",
      "- هذه الحزمة لا تُقبل للمراجعة عبر الجسر حتى تُسجل بحدث review_package_generated يرجع package_id وبصمة حزمة SHA-256 على نصها القانوني (مفاتيح مرتبة إن كانت كائنًا، UTF-8، سطور LF). حزمة غير مسجلة أو معدلة بعد التوليد تُرفض، وترويسة التسجيل خارج النص القانوني.",
      "",
      "المطلوب منك:",
      "ابدأ ردك بسطر واحد فقط: GO أو NO-GO، على مرجع artifact ونسخته وبصمة محتواه الدقيقة أعلاه فقط، وردد في طلب المراجعة عبر الجسر artifact_digest وpackage_id وبصمة الحزمة كما في ترويسة التسجيل حرفيًا؛ اختلاف أي بصمة يرفض الحكم. ثم سبب قصير يميز الوقائع المسجلة من ملخص المنفذ ويذكر أي تحفظ على فجوات السجل أو حدوده. لا تنفذ فعلًا خارجيًا ولا تعدل ملفات."
    );
    return lines.join("\n");
  }

  var api = {
    ACTION_LABELS: ACTION_LABELS,
    OUTCOME_LABELS: OUTCOME_LABELS,
    normalizeEvent: normalizeEvent,
    sortEvents: sortEvents,
    eventsForTask: eventsForTask,
    formatEvidenceTime: formatEvidenceTime,
    formatEvidenceEvent: formatEvidenceEvent,
    canonicalizePacketValue: canonicalizePacketValue,
    canonicalPacketText: canonicalPacketText,
    reviewPackageHeader: reviewPackageHeader,
    buildReviewEvidencePacket: buildReviewEvidencePacket
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.HQTaskEvidence = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
