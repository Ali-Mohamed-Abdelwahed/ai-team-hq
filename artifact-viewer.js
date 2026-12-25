/* عارض ملفات/نتائج المهام داخل المقر.
 *
 * الحقيقة الحالية: صف المهمة يحفظ artifact_ref/version/digest
 * وresult_summary فقط، لا النص الكامل. النص الكامل إن وجد يكون
 * في رسالة تسليم العضو بالشات. لا نربط رسالة بمهمة إلا إذا
 * احتوت حرفيًا على ref وversion وdigest الكاملين معًا؛ ref وحده
 * أو بصمة قصيرة لا يكفيان ولا نخترع محتوى مفقودًا.
 */
(function (global) {
  "use strict";

  var DIGEST_RE = /^sha256:[0-9a-f]{64}$/i;
  var MARKER_RE = /(?:^|\s)ref=([^\s]+)\s+version=([^\s]+)\s+digest=(sha256:[0-9a-f]{64})(?=$|\s)/i;

  function text(value) {
    return String(value == null ? "" : value).trim();
  }
  function parseMarker(body) {
    var match = String(body || "").match(MARKER_RE);
    if (!match) return null;
    return {
      ref: match[1],
      version: match[2],
      digest: match[3].toLowerCase(),
      raw: match[0].trim()
    };
  }
  function taskMarker(task) {
    if (!task || !text(task.artifactRef) || !text(task.artifactVersion) ||
        !DIGEST_RE.test(text(task.artifactDigest))) return null;
    return {
      ref: text(task.artifactRef),
      version: text(task.artifactVersion),
      digest: text(task.artifactDigest).toLowerCase()
    };
  }
  function markerMatchesTask(marker, task) {
    var expected = taskMarker(task);
    return !!marker && !!expected &&
      marker.ref === expected.ref &&
      marker.version === expected.version &&
      marker.digest.toLowerCase() === expected.digest;
  }
  function stripMarker(body) {
    return String(body || "")
      .replace(/(?:^|\n)[^\n]*\bref=[^\s]+\s+version=[^\s]+\s+digest=sha256:[0-9a-f]{64}[^\n]*(?:\n|$)/i, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  function messageTime(message) {
    var value = Date.parse(message && message.createdAt || "");
    return Number.isFinite(value) ? value : 0;
  }
  function findArtifactMessage(task, messages) {
    var expected = taskMarker(task);
    if (!expected || !Array.isArray(messages)) return null;
    var candidates = messages.filter(function (message) {
      if (!message || message.roomId !== task.roomId) return false;
      return markerMatchesTask(parseMarker(message.body), task);
    });
    if (!candidates.length) return null;
    var submittedAt = Date.parse(task.artifactSubmittedAt || "");
    candidates.sort(function (a, b) {
      var aExecutor = task.artifactSubmittedBySeatId &&
        a.senderId === task.artifactSubmittedBySeatId ? 0 : 1;
      var bExecutor = task.artifactSubmittedBySeatId &&
        b.senderId === task.artifactSubmittedBySeatId ? 0 : 1;
      if (aExecutor !== bExecutor) return aExecutor - bExecutor;
      if (Number.isFinite(submittedAt)) {
        var aDistance = Math.abs(messageTime(a) - submittedAt);
        var bDistance = Math.abs(messageTime(b) - submittedAt);
        if (aDistance !== bDistance) return aDistance - bDistance;
      }
      return messageTime(b) - messageTime(a);
    });
    return candidates[0];
  }
  function resolveArtifact(task, messages) {
    var marker = taskMarker(task);
    if (!marker) {
      return {
        available: false, source: "none", text: "", message: null,
        reason: "لا نتيجة مسلمة بمرجع ونسخة وبصمة كاملة بعد."
      };
    }
    if (text(task.artifactContent)) {
      return {
        available: true, source: "task", text: String(task.artifactContent),
        message: null, marker: marker,
        reason: "النص الكامل محفوظ في بطاقة المهمة."
      };
    }
    var message = findArtifactMessage(task, messages);
    if (message) {
      var body = stripMarker(message.body);
      if (body) {
        return {
          available: true, source: "message", text: body,
          message: message, marker: marker,
          reason: "وُجد نص رسالة التسليم المرتبطة يقينًا بالمرجع والنسخة والبصمة الكاملة."
        };
      }
    }
    return {
      available: false, source: "missing", text: "", message: message,
      marker: marker,
      reason: "النص الكامل غير محفوظ في بطاقة المهمة، ولم توجد رسالة تسليم مرتبطة يقينًا بالمرجع والنسخة والبصمة الكاملة."
    };
  }

  function versionLabel(task, marker) {
    var version = text(marker && marker.version || task && task.artifactVersion);
    if (!version) return "";
    return /^v\d+$/i.test(version) ? version.toLowerCase() : version;
  }
  // عنوان العائلة/المهمة قد يحمل رمز نسخة قديمة في أوله أو وسطه
  // (مثل display_title مستورد من بطاقة v2 بينما نسخة السجل v3).
  // عند وجود نسخة موثوقة من artifact_version/marker نزيل كل رموز
  // النسخ من العنوان قبل إضافة النسخة الحقيقية، فلا تظهر نسختان
  // ولا تُستنتج النسخة من العنوان أبدًا.
  function stripVersionTokens(value) {
    return text(value)
      .replace(/(^|[\s([{:،؛—–-])(?:النسخة|نسخة|الإصدار|إصدار|version)\s+v\d+(?=$|[\s)\]}:،؛.!?—–-])/gi, "$1")
      .replace(/(^|[\s([{:،؛—–-])v\d+(?=$|[\s)\]}:،؛.!?—–-])/gi, "$1")
      .replace(/\s+([،؛:.-])/g, "$1")
      .replace(/([([{:])\s+/g, "$1")
      .replace(/\s+/g, " ")
      .replace(/^[\s،؛:.-]+|[\s،؛:.-]+$/g, "")
      .trim();
  }
  function truncateName(value, limit) {
    var clean = text(value).replace(/\s+/g, " ");
    if (clean.length <= limit) return clean;
    var cut = clean.slice(0, limit + 1);
    var space = cut.lastIndexOf(" ");
    if (space >= 18) cut = cut.slice(0, space);
    return cut.replace(/[،؛:.-]+$/, "") + "…";
  }
  function slugDisplayName(ref) {
    var slug = text(ref).toLowerCase()
      .replace(/^hq[-_:]/, "")
      .replace(/[-_:]v\d+$/, "");
    if (slug.indexOf("delivery-channels-matrix") !== -1) {
      return "مصفوفة قنوات التسليم";
    }
    if (slug.indexOf("antigravity") !== -1 &&
        /(spec|original|attachment|file)/.test(slug)) {
      return "مواصفة وصول الأصل لAntigravity";
    }
    if (/(email|mail)/.test(slug) && /(attachment|receipt|acceptance)/.test(slug)) {
      return "قبول مرفق الإيميل وسطر الاستلام";
    }
    if (/(manifest|no-go|go)/.test(slug) && /(test|acceptance)/.test(slug)) {
      return "اختبارات منع GO بلا أصل";
    }
    var words = {
      delivery: "التسليم", channels: "قنوات", channel: "قناة",
      matrix: "مصفوفة", attachment: "المرفقات", attachments: "المرفقات",
      receipt: "الاستلام", email: "الإيميل", acceptance: "قبول",
      test: "اختبارات", tests: "اختبارات", spec: "مواصفة",
      audit: "تدقيق", report: "تقرير", plan: "خطة",
      review: "مراجعة", artifact: "ملف", result: "نتيجة",
      original: "الأصل", file: "الملف", security: "الأمان",
      memory: "الذاكرة", room: "الغرفة", suggestion: "الاقتراح",
      task: "المهمة", proposal: "المقترح"
    };
    var translated = slug.split(/[-_:]+/).map(function (part) {
      return words[part] || "";
    }).filter(Boolean);
    // إزالة تكرار متتالٍ مثل قنوات قنوات مع الحفاظ على الترتيب.
    translated = translated.filter(function (word, index) {
      return index === 0 || word !== translated[index - 1];
    });
    return translated.length >= 2 ? translated.join(" ") : "";
  }
  function shortDisplayName(task, marker) {
    var version = versionLabel(task, marker);
    var explicit = text(task && (task.artifactTitle || task.artifact_title));
    var fromSlug = slugDisplayName(marker && marker.ref || task && task.artifactRef);
    var title = explicit || fromSlug || text(task && task.title) || "ملف نتيجة المهمة";
    title = title.replace(/^(تدقيق|تنفيذ|إعداد|كتابة|عمل)\s+/, "").trim();
    // النسخة المعروضة من artifact_version/marker فقط. إن غابت لا
    // نمسح رمزًا قد يكون معلومة العنوان الوحيدة؛ وإن حضرت نمسح
    // كل رموز العنوان حتى لا تنافس النسخة الحقيقية.
    if (version) title = stripVersionTokens(title);
    if (!title) title = fromSlug || "ملف نتيجة المهمة";
    var base = truncateName(title, 42);
    return version ? base + " " + version : base;
  }
  function fullDisplayTitle(task, marker) {
    var version = versionLabel(task, marker);
    var title = text(task && (task.artifactTitle || task.title)) ||
      slugDisplayName(marker && marker.ref || task && task.artifactRef) ||
      "ملف نتيجة المهمة";
    if (!version) return title;
    title = stripVersionTokens(title) ||
      slugDisplayName(marker && marker.ref || task && task.artifactRef) ||
      "ملف نتيجة المهمة";
    return title + " " + version;
  }
  function safeFilename(task) {
    var base = [task && task.artifactRef, task && task.artifactVersion]
      .filter(Boolean).join("-") || "hq-artifact";
    base = base.replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "").slice(0, 100) || "hq-artifact";
    return base + ".md";
  }
  function metadataText(task) {
    var marker = taskMarker(task) || {};
    return [
      "ref=" + (marker.ref || text(task && task.artifactRef)),
      "version=" + (marker.version || text(task && task.artifactVersion)),
      "digest=" + (marker.digest || text(task && task.artifactDigest))
    ].join(" ");
  }
  function downloadText(task, resolved) {
    var marker = taskMarker(task) || {};
    var head = [
      "# " + (text(task && task.title) || "نتيجة مهمة"),
      "",
      "- المرجع: `" + (marker.ref || "") + "`",
      "- النسخة: `" + (marker.version || "") + "`",
      "- البصمة: `" + (marker.digest || "") + "`",
      ""
    ].join("\n");
    if (resolved && resolved.available) return head + resolved.text + "\n";
    return head + [
      "## النص الكامل غير محفوظ",
      "",
      resolved && resolved.reason ? resolved.reason : "النص الكامل غير محفوظ في بطاقة المهمة.",
      "",
      "## ملخص النتيجة المحفوظ فقط",
      "",
      text(task && task.resultSummary) || "لا ملخص محفوظ.",
      ""
    ].join("\n");
  }
  function reattachRequest(task, executorMention) {
    var marker = taskMarker(task) || {};
    return [
      executorMention || "@Muse",
      "طلب كامل: أعد إرفاق النص الكامل لنتيجة مهمة «" +
        (text(task && task.title) || "غير مذكورة") + "» داخل المقر.",
      "الهدف: أن يقدر Ali يفتح الملف من زر «عرض الملف» بلا بحث خارجي.",
      "النطاق: نفس النتيجة المسلمة فقط، بلا تغيير محتوى أو نسخة أو بصمة؛ الصق النص الكامل في رسالة واحدة أو أرفقه ملف .md داخل نفس الغرفة.",
      "المدخلات المؤكدة: ref=" + (marker.ref || "") +
        " version=" + (marker.version || "") +
        " digest=" + (marker.digest || "") + ".",
      "معايير القبول: النص الكامل ظاهر داخل المقر، والمرجع والنسخة والبصمة الكاملة مطابقة حرفيًا، ولا رابط خارجي ولا ادعاء أن الملخص هو الملف.",
      "الناتج: رسالة تسليم واحدة فيها النص الكامل ثم سطر ref/version/digest، أو مرفق .md مع نفس السطر.",
      "ما لا يُفعل: لا تنفيذ جديد، لا نشر، لا إرسال خارجي، لا تغيير النتيجة، ولا منشن إضافي ناقص.",
      "شروط التوقف: لو النص الأصلي غير موجود أو بصمته لا تطابق، قل ذلك صراحة ولا تخترع بديلًا؛ يحتاج تسليم نسخة جديدة ومراجعة جديدة."
    ].join("\n");
  }

  // آخر نشاط فعلي من timestamps موجودة فعلًا في task object
  // بعد mapping في store.js. لا نستخدم dueAt/claimExpiresAt لأنهما
  // موعد مستقبلي/انتهاء قفل، لا نشاط حدث. عند غياب الكل نرجع
  // null ولا ندّعي تاريخًا.
  var ACTIVITY_FIELDS = [
    ["updatedAt", "تحديث"],
    ["artifactSubmittedAt", "تسليم نتيجة"],
    ["reviewedAt", "حكم مراجع"],
    ["approvalDecidedAt", "قرار اعتماد"],
    ["claimedAt", "استلام مهمة"],
    ["cancelledAt", "إلغاء"],
    ["createdAt", "إنشاء"]
  ];
  function taskLastActivity(task) {
    var best = null;
    ACTIVITY_FIELDS.forEach(function (field) {
      var raw = task && task[field[0]];
      var at = Date.parse(raw || "");
      if (!Number.isFinite(at)) return;
      if (!best || at > best.timestamp) {
        best = { at: String(raw), timestamp: at, field: field[0], label: field[1] };
      }
    });
    return best;
  }
  function sortTasksByLastActivity(tasks) {
    return (Array.isArray(tasks) ? tasks : []).map(function (task, index) {
      var activity = taskLastActivity(task);
      var created = Date.parse(task && task.createdAt || "");
      return {
        task: task, index: index,
        activityAt: activity ? activity.timestamp : null,
        createdAt: Number.isFinite(created) ? created : null
      };
    }).sort(function (a, b) {
      if (a.activityAt != null && b.activityAt != null &&
          a.activityAt !== b.activityAt) return b.activityAt - a.activityAt;
      if (a.activityAt != null && b.activityAt == null) return -1;
      if (a.activityAt == null && b.activityAt != null) return 1;
      if (a.createdAt != null && b.createdAt != null &&
          a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
      return a.index - b.index;
    }).map(function (entry) { return entry.task; });
  }
  // عائلة الملف: نفس artifactRef بعد حذف لاحقة نسخة صريحة فقط.
  // لا ندمج بعنوان متشابه؛ وغياب ref يجعل كل مهمة عائلة وحدها.
  function artifactFamilyKey(task) {
    var ref = text(task && task.artifactRef);
    if (!ref) return "task:" + text(task && task.id);
    return "ref:" + ref.replace(/[-_:\/]v\d+$/i, "").toLowerCase();
  }
  function normalizedDigest(value) {
    var digest = text(value).toLowerCase();
    return DIGEST_RE.test(digest) ? digest : "";
  }
  function reviewMatchesCurrentArtifact(task) {
    return !!task &&
      text(task.reviewedArtifactRef) === text(task.artifactRef) &&
      text(task.reviewedArtifactVersion) === text(task.artifactVersion) &&
      !!normalizedDigest(task.artifactDigest) &&
      normalizedDigest(task.reviewedArtifactDigest) ===
        normalizedDigest(task.artifactDigest);
  }
  function isCancelledTask(task) {
    var status = text(task && task.status).toLowerCase();
    return !!(task && task.cancelledAt) ||
      status === "cancelled" || status === "canceled" ||
      status === "ملغاة" || status === "ملغية" || status === "ملغي";
  }
  function baseArtifactState(task, available) {
    var reviewStatus = text(task && task.reviewStatus).toLowerCase();
    if (isCancelledTask(task)) return "cancelled";
    if (reviewStatus === "no_go") return "no_go";
    if (reviewStatus === "pending") return "pending";
    if (reviewStatus === "go" && reviewMatchesCurrentArtifact(task)) {
      return available ? "eligible" : "go_incomplete";
    }
    // GO على نسخة/بصمة مختلفة أو لا حكم مسجل أصلًا: لا يدخل
    // المعتمد، ولا نستنتج حكمًا من الشات أو العنوان.
    return "unrecorded";
  }
  function stateLabel(state, available) {
    var label = {
      applied: "معتمد مطبق",
      superseded: "مستبدلة بنسخة معتمدة أحدث",
      pending: "قيد المراجعة",
      no_go: "NO-GO",
      cancelled: "ملغية",
      go_incomplete: "GO مسجل على هذه النسخة",
      unrecorded: "الحكم غير مسجل نظاميًا على هذه النسخة"
    }[state] || "الحكم غير مسجل نظاميًا على هذه النسخة";
    if (!available && state !== "applied") {
      label += " · ملخص فقط — النص الكامل غير محفوظ";
    }
    return label;
  }
  function stateBadge(state, available) {
    if (state === "applied") return "معتمد مطبق";
    if (state === "superseded") return "مستبدلة";
    if (state === "pending") return available ? "قيد المراجعة" : "ملخص فقط";
    if (state === "no_go") return "NO-GO";
    if (state === "cancelled") return "ملغية";
    if (state === "go_incomplete") return "ملخص فقط";
    return available ? "الحكم غير مسجل" : "ملخص فقط";
  }
  function newerVersionWarning(entry) {
    if (!entry) return "";
    if (entry.state === "pending") return "فيه نسخة أحدث قيد المراجعة";
    if (entry.state === "no_go") return "فيه نسخة أحدث NO-GO";
    if (entry.state === "cancelled") return "فيه نسخة أحدث ملغية";
    if (!entry.available) {
      return "فيه نسخة أحدث غير مكتملة — النص الكامل غير محفوظ";
    }
    return "فيه نسخة أحدث حكمها غير مسجل نظاميًا";
  }
  function classifyRoomArtifactFiles(tasks, messages, roomId) {
    var roomTasks = (Array.isArray(tasks) ? tasks : []).filter(function (task) {
      return task && task.roomId === roomId && text(task.artifactRef);
    });
    var all = sortTasksByLastActivity(roomTasks).map(function (task, index) {
      var resolved = resolveArtifact(task, messages);
      var activity = taskLastActivity(task);
      var available = !!resolved.available;
      return {
        task: task,
        index: index,
        familyKey: artifactFamilyKey(task),
        name: shortDisplayName(task),
        version: versionLabel(task),
        available: available,
        textStatusLabel: available
          ? "النص الكامل متاح"
          : "ملخص فقط — النص الكامل غير محفوظ",
        reviewStatus: text(task.reviewStatus).toLowerCase(),
        reviewMatches: reviewMatchesCurrentArtifact(task),
        cancelled: isCancelledTask(task),
        eligibleFinal: false,
        applied: false,
        state: baseArtifactState(task, available),
        statusLabel: "",
        badgeLabel: "",
        newerWarning: "",
        lastActivityAt: activity ? activity.at : "",
        lastActivityLabel: activity ? activity.label : "",
        activityTimestamp: activity ? activity.timestamp : null
      };
    });

    var families = {};
    all.forEach(function (entry) {
      if (!families[entry.familyKey]) families[entry.familyKey] = [];
      families[entry.familyKey].push(entry);
      entry.eligibleFinal = entry.state === "eligible";
    });
    Object.keys(families).forEach(function (familyKey) {
      var entries = families[familyKey];
      var applied = entries.filter(function (entry) {
        return entry.eligibleFinal;
      })[0] || null;
      entries.forEach(function (entry) {
        if (applied && entry === applied) {
          entry.state = "applied";
          entry.applied = true;
          var newer = entries.filter(function (candidate) {
            return candidate.index < applied.index && candidate !== applied;
          })[0] || null;
          entry.newerWarning = newerVersionWarning(newer);
        } else if (applied && entry.eligibleFinal) {
          entry.state = "superseded";
        }
        entry.statusLabel = stateLabel(entry.state, entry.available);
        entry.badgeLabel = stateBadge(entry.state, entry.available);
      });
    });

    var appliedFiles = all.filter(function (entry) { return entry.applied; });
    return {
      roomId: roomId,
      all: all,
      applied: appliedFiles,
      counts: { all: all.length, applied: appliedFiles.length }
    };
  }
  function roomArtifactFiles(tasks, messages, roomId) {
    return classifyRoomArtifactFiles(tasks, messages, roomId).all;
  }

  var api = {
    parseMarker: parseMarker,
    taskMarker: taskMarker,
    markerMatchesTask: markerMatchesTask,
    stripMarker: stripMarker,
    findArtifactMessage: findArtifactMessage,
    resolveArtifact: resolveArtifact,
    stripVersionTokens: stripVersionTokens,
    shortDisplayName: shortDisplayName,
    fullDisplayTitle: fullDisplayTitle,
    safeFilename: safeFilename,
    metadataText: metadataText,
    downloadText: downloadText,
    reattachRequest: reattachRequest,
    taskLastActivity: taskLastActivity,
    sortTasksByLastActivity: sortTasksByLastActivity,
    artifactFamilyKey: artifactFamilyKey,
    reviewMatchesCurrentArtifact: reviewMatchesCurrentArtifact,
    classifyRoomArtifactFiles: classifyRoomArtifactFiles,
    roomArtifactFiles: roomArtifactFiles
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.HQArtifactViewer = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
