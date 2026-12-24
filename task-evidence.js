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
    scope: "نطاق scope"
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
    if (e.summary) parts.push("وصف الحدث المسجل: " + e.summary);
    if (e.id) parts.push("معرّف الحدث: " + e.id);
    return parts.join(" · ");
  }

  function seatDisplay(seatId, seatNames) {
    if (!seatId) return "غير محدد";
    return (seatNames && seatNames[seatId]) || seatId;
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
      "",
      "المطلوب منك:",
      "ابدأ ردك بسطر واحد فقط: GO أو NO-GO، على مرجع artifact ونسخته الدقيقة أعلاه فقط، ثم سبب قصير يميز الوقائع المسجلة من ملخص المنفذ ويذكر أي تحفظ على فجوات السجل أو حدوده. لا تنفذ فعلًا خارجيًا ولا تعدل ملفات."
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
    buildReviewEvidencePacket: buildReviewEvidencePacket
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.HQTaskEvidence = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
