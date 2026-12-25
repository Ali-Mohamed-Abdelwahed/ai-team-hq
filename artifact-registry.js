/* سجل ملفات الغرفة القانوني v17.
 *
 * الواجهة تقرأ metadata فقط بأعمدة مسماة صراحة (column grants في SQL
 * تمنع select * وتمنع content_text/private_attachment_ref من القوائم).
 * النص أو مرجع المرفق الخاص يخرج لنسخة واحدة فقط عبر RPC
 * get_artifact_version_content وبجلسة المالك الوحيد. «المعتمد المطبق»
 * لا يُستنتج من بطاقة مهمة أو حكم شات: مؤشر applied_version_id في
 * السجل وحده، وبعد إعادة فحص الاكتمال والهوية وأحدث حكم GO مطابق.
 * قبل تشغيل SQL ترجع fetch بحالة unavailable صادقة ولا تكسر الشات
 * أو ملفات بطاقات المهام في «كل الملفات».
 */
(function (global) {
  "use strict";

  var DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
  var FAMILY_COLUMNS = [
    "id", "project_id", "family_key", "display_title",
    "applied_version_id", "created_at", "updated_at"
  ].join(",");
  var VERSION_COLUMNS = [
    "id", "family_id", "project_id", "task_id", "artifact_ref",
    "artifact_version", "artifact_digest", "artifact_digest_kind",
    "content_state", "content_format", "content_byte_length",
    "content_sha256", "attachment_name", "attachment_mime",
    "attachment_size", "attachment_sha256", "source_kind",
    "source_message_id", "source_verified_by_seat_id",
    "source_verified_at", "source_part_index", "source_part_count",
    "submitted_by_kind", "submitted_by_seat_id", "submitted_at",
    "claim_version", "scope_version", "result_summary",
    "lifecycle_status", "created_at"
  ].join(",");
  var REVIEW_COLUMNS = [
    "id", "artifact_version_id", "reviewer_seat_id", "decision",
    "reviewed_ref", "reviewed_version", "reviewed_digest",
    "review_package_id", "review_package_digest", "source_message_id",
    "source_kind", "reviewed_at", "created_at"
  ].join(",");

  function text(value) {
    return String(value == null ? "" : value).trim();
  }
  function digest(value) {
    var clean = text(value).toLowerCase();
    return DIGEST_RE.test(clean) ? clean : "";
  }
  function timeOf(value) {
    var parsed = Date.parse(value || "");
    return Number.isFinite(parsed) ? parsed : null;
  }
  function viewer() {
    return global.HQArtifactViewer || null;
  }

  function isMissingRegistryError(error) {
    if (!error) return false;
    var code = text(error.code).toUpperCase();
    if (["42P01", "42703", "42501", "PGRST200", "PGRST204",
      "PGRST205"].indexOf(code) !== -1) return true;
    var raw = [error.message, error.details, error.hint, error]
      .map(function (part) { return String(part || ""); }).join(" ");
    return /artifact_(families|versions|reviews)|get_artifact_version_content|relation .* does not exist|table .* not found|schema cache|could not find the table|permission denied/i
      .test(raw);
  }
  function registryUnavailable(error) {
    return {
      status: "unavailable",
      roomId: "",
      families: [], versions: [], reviews: [],
      error: error ? String(error.message || error) : "",
      message: "سجل ملفات الغرفة غير مفعّل بعد؛ المعروض الآن ملفات بطاقات المهام فقط، ولا نسخة تدخل «المعتمد المطبق» قبل تفعيل السجل واستيرادها بحكم مسجل."
    };
  }
  function rowsOf(result) {
    if (!result) return [];
    if (result.error) throw result.error;
    return Array.isArray(result.data) ? result.data : [];
  }
  async function fetchRoomRegistry(client, roomId) {
    if (!client || typeof client.from !== "function" || !text(roomId)) {
      return registryUnavailable(new Error("artifact registry client unavailable"));
    }
    try {
      var familyResult = await client.from("artifact_families")
        .select(FAMILY_COLUMNS)
        .eq("project_id", roomId)
        .order("updated_at", { ascending: false })
        .limit(500);
      var families = rowsOf(familyResult);
      var versionResult = await client.from("artifact_versions")
        .select(VERSION_COLUMNS)
        .eq("project_id", roomId)
        .order("submitted_at", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(1000);
      var versions = rowsOf(versionResult);
      var reviews = [];
      var versionIds = versions.map(function (row) { return row.id; })
        .filter(Boolean);
      // reviews بلا project_id في SQL؛ العزل هنا بمعرفات نسخ الغرفة
      // نفسها فقط، على دفعات حتى لا يطول URL الاستعلام بلا حد.
      for (var i = 0; i < versionIds.length; i += 100) {
        var chunk = versionIds.slice(i, i + 100);
        var reviewResult = await client.from("artifact_reviews")
          .select(REVIEW_COLUMNS)
          .in("artifact_version_id", chunk)
          .order("reviewed_at", { ascending: false })
          .order("created_at", { ascending: false })
          .limit(2000);
        reviews = reviews.concat(rowsOf(reviewResult));
      }
      return {
        status: "ready", roomId: roomId,
        families: families, versions: versions, reviews: reviews,
        error: "", message: ""
      };
    } catch (error) {
      if (isMissingRegistryError(error)) {
        var unavailable = registryUnavailable(error);
        unavailable.roomId = roomId;
        return unavailable;
      }
      return {
        status: "error", roomId: roomId,
        families: [], versions: [], reviews: [],
        error: String((error && error.message) || error || ""),
        message: "تعذر قراءة سجل ملفات الغرفة الآن؛ ملفات بطاقات المهام ما زالت معروضة، ولا نسخة تُعتمد من هذا الفشل."
      };
    }
  }
  async function fetchVersionContent(client, versionId) {
    if (!client || typeof client.rpc !== "function" || !text(versionId)) {
      throw new Error("artifact_registry_content_unavailable");
    }
    var result = await client.rpc("get_artifact_version_content", {
      p_version_id: versionId
    });
    if (result && result.error) throw result.error;
    var rows = Array.isArray(result && result.data)
      ? result.data : (result && result.data ? [result.data] : []);
    return rows[0] || null;
  }

  function latestReview(version, reviews) {
    var matching = (Array.isArray(reviews) ? reviews : []).filter(
      function (review) {
        return review && review.artifact_version_id === version.id;
      });
    matching.sort(function (a, b) {
      var reviewed = (timeOf(b.reviewed_at) || 0) -
        (timeOf(a.reviewed_at) || 0);
      if (reviewed) return reviewed;
      var created = (timeOf(b.created_at) || 0) -
        (timeOf(a.created_at) || 0);
      if (created) return created;
      return String(b.id || "").localeCompare(String(a.id || ""));
    });
    return matching[0] || null;
  }
  function reviewMatchesVersion(review, version) {
    return !!review && !!version &&
      text(review.reviewed_ref) === text(version.artifact_ref) &&
      text(review.reviewed_version) === text(version.artifact_version) &&
      !!digest(version.artifact_digest) &&
      digest(review.reviewed_digest) === digest(version.artifact_digest);
  }
  function versionComplete(version) {
    if (!version || version.content_state !== "complete") return false;
    if (version.artifact_digest_kind !== "content") return false;
    var expected = digest(version.artifact_digest);
    if (!expected) return false;
    return digest(version.content_sha256) === expected ||
      digest(version.attachment_sha256) === expected;
  }
  function versionOpenable(version) {
    if (!version || version.content_state !== "complete") return false;
    return !!(digest(version.content_sha256) ||
      digest(version.attachment_sha256));
  }
  function appliedEligible(version, family, review) {
    return !!family && !!version &&
      family.applied_version_id === version.id &&
      family.id === version.family_id &&
      family.project_id === version.project_id &&
      version.lifecycle_status === "go" &&
      version.submitted_by_kind !== "unknown_legacy" &&
      versionComplete(version) &&
      !!review && review.decision === "go" &&
      reviewMatchesVersion(review, version) &&
      review.reviewer_seat_id !== version.submitted_by_seat_id &&
      review.reviewer_seat_id !== version.source_verified_by_seat_id;
  }
  function registryState(version, family, review, applied) {
    if (applied) return "applied";
    if (version.lifecycle_status === "superseded") return "superseded";
    if (version.lifecycle_status === "cancelled") return "cancelled";
    if (version.content_state === "summary_only" ||
        version.lifecycle_status === "summary_only") return "summary_only";
    if (review && reviewMatchesVersion(review, version)) {
      if (review.decision === "no_go") return "no_go";
      if (review.decision === "go") {
        return family && family.applied_version_id === version.id
          ? "applied_invalid" : "go_unapplied";
      }
    }
    if (version.lifecycle_status === "go") return "unrecorded";
    if (version.lifecycle_status === "no_go") return "no_go";
    return "pending";
  }
  function stateText(state, available) {
    var label = {
      applied: "معتمد مطبق من سجل الغرفة",
      superseded: "مستبدلة في سجل الغرفة",
      cancelled: "ملغية في سجل الغرفة",
      summary_only: "ملخص تاريخي فقط — لا أصل كامل في السجل",
      no_go: "NO-GO مسجل في السجل",
      go_unapplied: "GO مسجل في السجل — غير مطبق بعد",
      applied_invalid: "مؤشر مطبق غير صالح — لا يدخل المعتمد",
      unrecorded: "الحكم غير مسجل نظاميًا على هذه النسخة",
      pending: "في سجل الغرفة — قيد المراجعة",
      unimported_go: "GO على بطاقة المهمة — غير مستورد للسجل بعد"
    }[state] || "حالة غير مؤكدة";
    if (!available && state !== "summary_only") {
      label += " · النص الكامل غير محفوظ";
    }
    return label;
  }
  function badgeText(state, available) {
    return {
      applied: "معتمد مطبق",
      superseded: "مستبدلة",
      cancelled: "ملغية",
      summary_only: "ملخص فقط",
      no_go: "NO-GO",
      go_unapplied: "GO غير مطبق",
      applied_invalid: "مؤشر غير صالح",
      unrecorded: available ? "الحكم غير مسجل" : "ملخص فقط",
      pending: available ? "قيد المراجعة" : "ملخص فقط",
      unimported_go: "غير مستورد"
    }[state] || "غير مؤكد";
  }
  // display_title اسم عائلة، لا مصدر نسخة. قد يكون مستوردًا من
  // عنوان بطاقة قديمة ويحمل v1/v2 في أوله أو وسطه بينما صف النسخة
  // المطبقة v5/v3. ننظفه محليًا هنا أيضًا (لا اعتماد على ترتيب
  // تحميل العارض) وتبقى artifact_version وحدها سلطة النسخة.
  function cleanFamilyTitle(value) {
    var mod = viewer();
    if (mod && mod.stripVersionTokens) return mod.stripVersionTokens(value);
    return text(value)
      .replace(/(^|[\s([{:،؛—–-])(?:النسخة|نسخة|الإصدار|إصدار|version)\s+v\d+(?=$|[\s)\]}:،؛.!?—–-])/gi, "$1")
      .replace(/(^|[\s([{:،؛—–-])v\d+(?=$|[\s)\]}:،؛.!?—–-])/gi, "$1")
      .replace(/\s+([،؛:.-])/g, "$1")
      .replace(/\s+/g, " ")
      .replace(/^[\s،؛:.-]+|[\s،؛:.-]+$/g, "")
      .trim();
  }
  function registryDisplayName(version, family, task) {
    var actualVersion = text(version && version.artifact_version);
    var mod = viewer();
    var name = mod && mod.shortDisplayName
      ? mod.shortDisplayName(task)
      : cleanFamilyTitle(family && family.display_title) ||
        text(version && version.artifact_ref) || "ملف من سجل الغرفة";
    if (!actualVersion) return name;
    // فرض أخير: الاسم ينتهي بنسخة صف السجل نفسها، بلا رمز نسخة
    // آخر قبلها حتى لو جاء من عنوان عائلة قديم أو عارض قديم.
    var base = cleanFamilyTitle(name.replace(/…\s*$/, ""));
    return (base || "ملف من سجل الغرفة") + " " + actualVersion;
  }
  function pseudoTask(version, family, review) {
    var familyTitle = cleanFamilyTitle(family && family.display_title);
    return {
      id: version.task_id || ("registry:" + version.id),
      registryVersionId: version.id,
      registryFamilyId: version.family_id,
      roomId: version.project_id,
      title: familyTitle || version.artifact_ref,
      artifactTitle: familyTitle,
      artifactRef: version.artifact_ref,
      artifactVersion: version.artifact_version,
      artifactDigest: version.artifact_digest,
      artifactSubmittedBySeatId: version.submitted_by_seat_id || "",
      artifactSubmittedAt: version.submitted_at || version.created_at || "",
      resultSummary: version.result_summary || "",
      reviewStatus: review ? review.decision : "pending",
      reviewerSeatId: review && review.reviewer_seat_id || "",
      reviewedAt: review && review.reviewed_at || "",
      reviewedArtifactRef: review && review.reviewed_ref || "",
      reviewedArtifactVersion: review && review.reviewed_version || "",
      reviewedArtifactDigest: review && review.reviewed_digest || ""
    };
  }
  function registryEntries(registry, roomId) {
    if (!registry || registry.status !== "ready") return [];
    var families = {};
    (registry.families || []).forEach(function (family) {
      if (family && family.project_id === roomId) families[family.id] = family;
    });
    var versions = (registry.versions || []).filter(function (version) {
      return version && version.project_id === roomId &&
        families[version.family_id];
    });
    var entries = versions.map(function (version) {
      var family = families[version.family_id];
      var review = latestReview(version, registry.reviews || []);
      var applied = appliedEligible(version, family, review);
      var state = registryState(version, family, review, applied);
      var available = versionOpenable(version);
      var task = pseudoTask(version, family, review);
      var activityAt = version.submitted_at || version.created_at || "";
      return {
        source: "registry",
        task: task,
        versionRow: version,
        family: family,
        review: review,
        versionId: version.id,
        familyId: version.family_id,
        familyKey: "registry:" + version.family_id,
        dedupeKey: [roomId, text(version.artifact_ref),
          text(version.artifact_version),
          digest(version.artifact_digest)].join("\n"),
        // نفس النسخة والبصمة على بطاقة بـref alias هي الأصل نفسه؛
        // السجل ينتصر ولا تظهر مرتين. اختلاف النسخة أو البصمة
        // يبقي البطاقة القديمة في «كل الملفات».
        dedupeKeys: [
          [roomId, text(version.artifact_ref),
            text(version.artifact_version),
            digest(version.artifact_digest)].join("\n"),
          digest(version.artifact_digest)
            ? [roomId, "alias", text(version.artifact_version),
              digest(version.artifact_digest)].join("\n") : "",
          version.task_id && digest(version.artifact_digest)
            ? [roomId, "task", text(version.task_id),
              text(version.artifact_version),
              digest(version.artifact_digest)].join("\n") : ""
        ].filter(Boolean),
        name: registryDisplayName(version, family, task),
        versionLabel: text(version.artifact_version),
        version: text(version.artifact_version),
        available: available,
        textStatusLabel: available
          ? "الأصل الكامل في سجل الغرفة"
          : "ملخص فقط — الأصل الكامل غير محفوظ في السجل",
        reviewStatus: review ? review.decision : "pending",
        reviewMatches: reviewMatchesVersion(review, version),
        cancelled: state === "cancelled",
        eligibleFinal: applied,
        applied: applied,
        state: state,
        statusLabel: stateText(state, available),
        badgeLabel: badgeText(state, available),
        newerWarning: "",
        lastActivityAt: activityAt,
        lastActivityLabel: "تسجيل في السجل",
        activityTimestamp: timeOf(activityAt)
      };
    });
    entries.forEach(function (entry) {
      if (!entry.applied) return;
      var newer = entries.filter(function (candidate) {
        return candidate.familyId === entry.familyId &&
          candidate !== entry &&
          (candidate.activityTimestamp || 0) >
            (entry.activityTimestamp || 0);
      }).sort(function (a, b) {
        return (b.activityTimestamp || 0) - (a.activityTimestamp || 0);
      })[0];
      if (!newer) return;
      entry.newerWarning = newer.state === "no_go"
        ? "فيه نسخة أحدث NO-GO"
        : newer.state === "pending"
          ? "فيه نسخة أحدث قيد المراجعة"
          : newer.state === "go_unapplied"
            ? "فيه نسخة أحدث GO غير مطبقة بعد"
            : "فيه نسخة أحدث في السجل";
    });
    return entries;
  }
  function artifactRefBase(ref) {
    return text(ref).replace(/[-_:\/]v\d+$/i, "").toLowerCase();
  }
  function versionNumber(version) {
    var match = /^v(\d+)$/i.exec(text(version));
    return match ? Number(match[1]) : null;
  }
  function taskEntries(tasks, messages, roomId, regEntries) {
    var mod = viewer();
    if (!mod || !mod.classifyRoomArtifactFiles) return [];
    var registryKeys = {};
    (regEntries || []).forEach(function (entry) {
      (entry.dedupeKeys || [entry.dedupeKey]).forEach(function (key) {
        if (key) registryKeys[key] = true;
      });
    });
    var appliedEntries = (regEntries || []).filter(function (entry) {
      return entry.applied;
    });
    function appliedForTask(task) {
      return appliedEntries.filter(function (entry) {
        var row = entry.versionRow || {};
        return (row.task_id && text(row.task_id) === text(task.id)) ||
          (artifactRefBase(row.artifact_ref) &&
            artifactRefBase(row.artifact_ref) ===
              artifactRefBase(task.artifactRef));
      })[0] || null;
    }
    var classified = mod.classifyRoomArtifactFiles(tasks, messages, roomId);
    return classified.all.filter(function (entry) {
      var task = entry.task || {};
      var keys = [
        [roomId, text(task.artifactRef), text(task.artifactVersion),
          digest(task.artifactDigest)].join("\n"),
        digest(task.artifactDigest)
          ? [roomId, "alias", text(task.artifactVersion),
            digest(task.artifactDigest)].join("\n") : "",
        digest(task.artifactDigest)
          ? [roomId, "task", text(task.id), text(task.artifactVersion),
            digest(task.artifactDigest)].join("\n") : ""
      ];
      return !keys.some(function (key) { return key && registryKeys[key]; });
    }).map(function (entry) {
      var next = Object.assign({}, entry);
      var task = next.task || {};
      next.source = "task";
      next.versionId = "";
      next.familyId = "";
      // بطاقة المهمة وحدها لا تصنع applied بعد v17؛ السجل وحده.
      if (next.state === "applied" || next.applied) {
        next.state = "unimported_go";
        next.applied = false;
        next.eligibleFinal = false;
        next.statusLabel = stateText(next.state, next.available);
        next.badgeLabel = badgeText(next.state, next.available);
        next.newerWarning = "";
      } else if (next.state === "superseded") {
        next.state = "unrecorded";
        next.statusLabel = stateText(next.state, next.available);
        next.badgeLabel = badgeText(next.state, next.available);
      }
      // بطاقة أقدم لنفس مهمة/عائلة نسخة سجل مطبقة تبقى ظاهرة في
      // «كل الملفات» لكن كمستبدلة، لا كمنافس للمعتمد. NO-GO
      // والملغية تحتفظان بحكمهما، والأحدث غير المستورد لا يُخفى
      // تحت مطبق أقدم بل ينبه عليه.
      var appliedMatch = appliedForTask(task);
      if (appliedMatch && next.state !== "cancelled" &&
          next.state !== "no_go") {
        var taskVersion = versionNumber(task.artifactVersion);
        var appliedVersion = versionNumber(appliedMatch.version);
        var taskIsNewer = taskVersion != null && appliedVersion != null
          ? taskVersion > appliedVersion
          : (next.activityTimestamp || 0) >
            (appliedMatch.activityTimestamp || 0);
        if (taskIsNewer) {
          if (!appliedMatch.newerWarning) {
            appliedMatch.newerWarning =
              "فيه نسخة أحدث على بطاقة مهمة غير مستوردة للسجل";
          }
        } else {
          next.state = "superseded";
          next.applied = false;
          next.eligibleFinal = false;
          next.statusLabel = stateText(next.state, next.available);
          next.badgeLabel = badgeText(next.state, next.available);
          next.newerWarning = "";
        }
      }
      return next;
    });
  }
  function classifyMergedRoomFiles(tasks, messages, roomId, registry) {
    var regEntries = registryEntries(registry, roomId);
    var all = regEntries.concat(
      taskEntries(tasks, messages, roomId, regEntries));
    all.sort(function (a, b) {
      var at = a.activityTimestamp == null ? -1 : a.activityTimestamp;
      var bt = b.activityTimestamp == null ? -1 : b.activityTimestamp;
      if (at !== bt) return bt - at;
      return String(a.name || "").localeCompare(String(b.name || ""), "ar");
    });
    all.forEach(function (entry, index) { entry.index = index; });
    var applied = all.filter(function (entry) {
      return entry.source === "registry" && entry.applied;
    });
    return {
      roomId: roomId,
      all: all,
      applied: applied,
      counts: { all: all.length, applied: applied.length },
      registryStatus: registry && registry.status || "idle",
      registryMessage: registry && registry.message || "",
      registryError: registry && registry.error || ""
    };
  }

  var api = {
    FAMILY_COLUMNS: FAMILY_COLUMNS,
    VERSION_COLUMNS: VERSION_COLUMNS,
    REVIEW_COLUMNS: REVIEW_COLUMNS,
    isMissingRegistryError: isMissingRegistryError,
    fetchRoomRegistry: fetchRoomRegistry,
    fetchVersionContent: fetchVersionContent,
    latestReview: latestReview,
    reviewMatchesVersion: reviewMatchesVersion,
    versionComplete: versionComplete,
    versionOpenable: versionOpenable,
    appliedEligible: appliedEligible,
    cleanFamilyTitle: cleanFamilyTitle,
    registryDisplayName: registryDisplayName,
    registryEntries: registryEntries,
    classifyMergedRoomFiles: classifyMergedRoomFiles
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.HQArtifactRegistry = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
