/* room-memory-context.js — اختيار سياق ذاكرة الغرفة المعتمدة بحد معلن.
 *
 * وحدة نقية بلا DOM ولا شبكة ولا توليد ملخص. لا تقرأ إلا بنودًا
 * status=approved صراحة، ولا تكتب ذاكرة جديدة ولا تحوّل مقترحًا إلى
 * حقيقة. «الضغط» هنا اختيار وحذف تكرار وقصّ معلّم عند الحد فقط؛
 * لا إعادة صياغة ولا تلخيص تلقائي، والنص الكامل يبقى في ذاكرة الغرفة.
 *
 * الأولوية صارمة: قرارات معتمدة، ثم حقائق معتمدة، ثم أسئلة مفتوحة
 * تبقى موسومة غير محسومة. داخل النوع الواحد الأحدث أولًا عند الاختيار،
 * ثم تُعرض المختارات زمنيًا من الأقدم للأحدث داخل كل نوع. إن لم يتسع
 * بند أعلى أولوية كاملًا قُصّ بعلامة صريحة بدل تخطيه لبند أقل أولوية.
 */
(function (global) {
  "use strict";

  var KIND_ORDER = { decision: 0, fact: 1, open_question: 2 };
  var KIND_LABELS = {
    decision: "قرار معتمد",
    fact: "حقيقة معتمدة",
    open_question: "سؤال مفتوح — غير محسوم"
  };
  var KIND_PLURALS = {
    decision: "قرارات",
    fact: "حقائق",
    open_question: "أسئلة مفتوحة"
  };

  /* حدود حروف للنص المُدخل نفسه (شاملًا الترويسة وإعلان الحذف/القص)،
   * لا لرسالة العضو ولا للسياق الحديث. الرموز تقدير تقريبي محافظ:
   * كل ٣ حروف ≈ رمز واحد، لأن العربية غالبًا أكثف رمزيًا من الإنجليزية.
   * الإيميل أضيق حتى لا تتضخم رسالة Instinct، وGemini أضيق لأن
   * سياقه يحمل أيضًا آخر رسائل الغرفة ونص المنشن. */
  var CHANNEL_BUDGETS = {
    muse: { maxChars: 6000, maxItemChars: 800 },
    instinct: { maxChars: 4500, maxItemChars: 650 },
    antigravity: { maxChars: 6000, maxItemChars: 800 },
    gemini: { maxChars: 4500, maxItemChars: 650 },
    packet: { maxChars: 4500, maxItemChars: 650 },
    default: { maxChars: 4500, maxItemChars: 650 }
  };
  var CHARS_PER_APPROX_TOKEN = 3;
  var MIN_USEFUL_EXCERPT_CHARS = 120;

  function text(value) {
    return String(value == null ? "" : value).trim();
  }

  function collapseWhitespace(value) {
    return text(value).replace(/\s+/g, " ");
  }

  function estimateTokens(chars) {
    var n = Number(chars) || 0;
    return n <= 0 ? 0 : Math.ceil(n / CHARS_PER_APPROX_TOKEN);
  }

  /* تطبيع للمقارنة وحذف التكرار فقط، لا يغيّر النص المعروض. */
  function normalizeMemoryText(value) {
    return collapseWhitespace(value)
      .replace(/[ً-ٰٟـ]/g, "")
      .replace(/[إأآٱ]/g, "ا")
      .replace(/ة/g, "ه")
      .replace(/ى/g, "ي")
      .replace(/[٠-٩]/g, function (d) {
        return String("٠١٢٣٤٥٦٧٨٩".indexOf(d));
      })
      .replace(/[۰-۹]/g, function (d) {
        return String("۰۱۲۳۴۵۶۷۸۹".indexOf(d));
      })
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function createdMs(item) {
    var ms = Date.parse(item.createdAt || "");
    return Number.isFinite(ms) ? ms : 0;
  }

  function normalizeItem(raw, index) {
    raw = raw || {};
    var body = collapseWhitespace(raw.body);
    return {
      id: text(raw.id) || ("memory-" + (index + 1)),
      kind: text(raw.kind),
      body: body,
      status: text(raw.status),
      roomId: text(raw.roomId || raw.project_id || raw.projectId),
      sourceMessageId: text(
        raw.sourceMessageId || raw.source_message_id || raw.sourceId),
      proposedBy: text(raw.proposedBy || raw.proposed_by),
      createdAt: text(raw.createdAt || raw.created_at),
      _index: index
    };
  }

  function candidateCompare(a, b) {
    return (KIND_ORDER[a.kind] - KIND_ORDER[b.kind]) ||
      (createdMs(b) - createdMs(a)) ||
      String(a.id).localeCompare(String(b.id)) ||
      (a._index - b._index);
  }

  function displayCompare(a, b) {
    return (KIND_ORDER[a.kind] - KIND_ORDER[b.kind]) ||
      (createdMs(a) - createdMs(b)) ||
      String(a.id).localeCompare(String(b.id)) ||
      (a._index - b._index);
  }

  function sourceLabel(item) {
    if (item.sourceMessageId) return "المصدر: رسالة " + item.sourceMessageId;
    if (item.id) return "المصدر: بند ذاكرة " + item.id;
    return "المصدر: غير مذكور";
  }

  function truncationMarker(shownChars, totalChars) {
    return " … [مقصوص عند حد السياق: عُرض " + shownChars +
      " من " + totalChars + " حرفًا؛ النص الكامل في ذاكرة الغرفة]";
  }

  function cutAtWord(body, targetChars) {
    var target = Math.max(0, Math.floor(targetChars));
    if (body.length <= target) return body;
    var cut = body.slice(0, target);
    var lastSpace = cut.lastIndexOf(" ");
    if (lastSpace >= Math.floor(target * 0.6)) cut = cut.slice(0, lastSpace);
    return cut.replace(/[\s،؛:,.!?؟-]+$/g, "");
  }

  function makeEntry(item, maxItemChars) {
    var total = item.body.length;
    var shown = item.body;
    var truncated = false;
    if (total > maxItemChars) {
      shown = cutAtWord(item.body, maxItemChars);
      truncated = true;
    }
    return {
      item: item,
      shownBody: shown,
      shownChars: shown.length,
      totalChars: total,
      truncated: truncated
    };
  }

  function entryLine(entry) {
    var item = entry.item;
    var body = entry.shownBody +
      (entry.truncated
        ? truncationMarker(entry.shownChars, entry.totalChars)
        : "");
    return "- [" + KIND_LABELS[item.kind] + "] " + body +
      " (" + sourceLabel(item) + "؛ بند " + item.id + ")";
  }

  function idsPreview(entries) {
    var ids = entries.slice(0, 10).map(function (e) {
      return e.item ? e.item.id : e.id;
    });
    if (entries.length > ids.length) {
      ids.push("و" + (entries.length - ids.length) + " أخرى");
    }
    return ids.join("، ");
  }

  function omittedCounts(omitted) {
    var counts = { decision: 0, fact: 0, open_question: 0 };
    omitted.forEach(function (entry) {
      if (counts[entry.item.kind] != null) counts[entry.item.kind] += 1;
    });
    return counts;
  }

  function renderContext(state) {
    if (!state.selected.length && !state.approvedCount) {
      return state.includeEmptyNotice
        ? "ذاكرة الغرفة المعتمدة: لا بنود معتمدة بعد. لا مقترحات غير معتمدة تدخل السياق."
        : "";
    }

    var lines = [
      "ذاكرة الغرفة المعتمدة فقط (اعتمدها Ali؛ لا مقترحات غير معتمدة، ولا ملخص تلقائي):"
    ];
    state.selected.slice().sort(function (a, b) {
      return displayCompare(a.item, b.item);
    }).forEach(function (entry) {
      lines.push(entryLine(entry));
    });
    if (!state.selected.length) {
      lines.push("- لم يدخل أي بند معتمد لأن حد السياق أصغر من أن يحمل مقتطفًا أمينًا.");
    }

    var omitted = state.omitted;
    var counts = omittedCounts(omitted);
    var truncated = state.selected.filter(function (e) { return e.truncated; });
    var notice = "حد سياق الذاكرة: " + state.maxChars +
      " حرفًا كحد أقصى (~" + estimateTokens(state.maxChars) +
      " رمز تقريبي).";
    if (state.duplicates.length) {
      notice += " حُذف تكرار معتمد: " + state.duplicates.length +
        " بندًا (المعرفات: " + idsPreview(state.duplicates) + ").";
    }
    if (omitted.length) {
      notice += " لم يدخل بسبب الحد: " +
        KIND_PLURALS.decision + " " + counts.decision + "، " +
        KIND_PLURALS.fact + " " + counts.fact + "، " +
        KIND_PLURALS.open_question + " " + counts.open_question +
        " (المعرفات: " + idsPreview(omitted) + ").";
    } else {
      notice += " كل البنود المعتمدة غير المكررة دخلت.";
    }
    if (truncated.length) {
      notice += " قُصّت بنود بعلامة صريحة: " +
        idsPreview(truncated) +
        "؛ لا تعامل المقتطف كأنه النص الكامل.";
    }
    lines.push(notice);
    lines.push(
      "القرارات والحقائق أعلاه محسومة: ابنِ عليها ولا تناقضها بصمت. " +
      "الأسئلة المفتوحة غير محسومة وليست حقائق. غياب بند بسبب الحد " +
      "لا يعني أنه أُلغي أو رُفض.");
    return lines.join("\n");
  }

  function publicItem(entry) {
    var item = entry.item;
    return {
      id: item.id,
      kind: item.kind,
      body: entry.shownBody,
      status: "approved",
      roomId: item.roomId || null,
      sourceMessageId: item.sourceMessageId || null,
      source_message_id: item.sourceMessageId || null,
      proposedBy: item.proposedBy || null,
      proposed_by: item.proposedBy || null,
      createdAt: item.createdAt || null,
      created_at: item.createdAt || null,
      truncated: entry.truncated,
      shownChars: entry.shownChars,
      originalBodyChars: entry.totalChars
    };
  }

  function resolveBudget(options) {
    var channel = text(options.channel) || "default";
    var preset = CHANNEL_BUDGETS[channel] || CHANNEL_BUDGETS.default;
    var maxChars = Number(options.maxChars);
    if (!Number.isFinite(maxChars) || maxChars <= 0) {
      maxChars = preset.maxChars;
    }
    var maxApproxTokens = Number(options.maxApproxTokens);
    if (Number.isFinite(maxApproxTokens) && maxApproxTokens > 0) {
      maxChars = Math.min(
        maxChars, Math.floor(maxApproxTokens * CHARS_PER_APPROX_TOKEN));
    }
    var maxItemChars = Number(options.maxItemChars);
    if (!Number.isFinite(maxItemChars) || maxItemChars <= 0) {
      maxItemChars = preset.maxItemChars;
    }
    return {
      channel: CHANNEL_BUDGETS[channel] ? channel : "default",
      maxChars: Math.max(240, Math.floor(maxChars)),
      maxItemChars: Math.max(80, Math.floor(maxItemChars))
    };
  }

  function selectRoomMemoryContext(items, options) {
    options = options || {};
    var budget = resolveBudget(options);
    var rawItems = Array.isArray(items) ? items : [];
    var approved = [];
    var excludedCount = 0;

    rawItems.forEach(function (raw, index) {
      var item = normalizeItem(raw, index);
      if (item.status !== "approved" ||
          KIND_ORDER[item.kind] == null || !item.body) {
        excludedCount += 1;
        return;
      }
      approved.push(item);
    });

    approved.sort(candidateCompare);

    var seen = {};
    var candidates = [];
    var duplicates = [];
    approved.forEach(function (item) {
      var key = normalizeMemoryText(item.body);
      if (key && seen[key]) {
        duplicates.push({
          item: item,
          id: item.id,
          kind: item.kind,
          reason: "duplicate",
          duplicateOf: seen[key]
        });
        return;
      }
      if (key) seen[key] = item.id;
      candidates.push(item);
    });

    /* احجز مساحة الترويسة وإعلان الحد/الحذف/القص وقاعدة التعامل.
     * الإعلان نفسه جزء من الحد، لا إضافة فوقه. */
    var reserve = Math.min(620, Math.max(360, Math.floor(budget.maxChars * 0.22)));
    var remaining = Math.max(0, budget.maxChars - reserve);
    var selected = [];
    var omitted = [];
    var stopped = false;

    candidates.forEach(function (item) {
      if (stopped) {
        omitted.push({ item: item, id: item.id, kind: item.kind, reason: "budget" });
        return;
      }
      var entry = makeEntry(item, budget.maxItemChars);
      var lineLength = entryLine(entry).length + 1;
      if (lineLength <= remaining) {
        selected.push(entry);
        remaining -= lineLength;
        return;
      }

      /* لا نتخطى بندًا أعلى أولوية لبند أصغر أقل أولوية. إن بقيت
       * مساحة لمقتطف أمين، يدخل هذا البند مقصوصًا بعلامة، ثم يقف
       * الاختيار وتُعلن بقية البنود محذوفة بسبب الحد. */
      var overhead = entryLine({
        item: item, shownBody: "", shownChars: 0,
        totalChars: item.body.length, truncated: true
      }).length + 1;
      var excerptBudget = remaining - overhead;
      if (excerptBudget >= MIN_USEFUL_EXCERPT_CHARS) {
        var shown = cutAtWord(item.body, excerptBudget);
        if (shown.length >= MIN_USEFUL_EXCERPT_CHARS) {
          selected.push({
            item: item,
            shownBody: shown,
            shownChars: shown.length,
            totalChars: item.body.length,
            truncated: shown.length < item.body.length
          });
          remaining = 0;
          stopped = true;
          return;
        }
      }
      omitted.push({ item: item, id: item.id, kind: item.kind, reason: "budget" });
      stopped = true;
    });

    var state = {
      selected: selected,
      omitted: omitted,
      duplicates: duplicates,
      approvedCount: approved.length,
      maxChars: budget.maxChars,
      includeEmptyNotice: options.includeEmptyNotice === true
    };
    var rendered = renderContext(state);

    /* ضمان صارم للحد حتى لو طال إعلان المعرفات: احذف من آخر
     * الاختيار (الأقل أولوية، والأقدم داخل نوعه) وأعلنه محذوفًا. */
    while (rendered.length > budget.maxChars && selected.length > 1) {
      var dropped = selected.pop();
      omitted.push({
        item: dropped.item, id: dropped.item.id,
        kind: dropped.item.kind, reason: "budget"
      });
      omitted.sort(function (a, b) {
        return candidateCompare(a.item, b.item);
      });
      rendered = renderContext(state);
    }
    if (rendered.length > budget.maxChars && selected.length === 1) {
      var only = selected[0];
      var excess = rendered.length - budget.maxChars;
      var target = Math.max(0, only.shownChars - excess - 24);
      only.shownBody = cutAtWord(only.item.body, target);
      only.shownChars = only.shownBody.length;
      only.truncated = only.shownChars < only.totalChars;
      rendered = renderContext(state);
      if (rendered.length > budget.maxChars) {
        omitted.push({
          item: only.item, id: only.item.id,
          kind: only.item.kind, reason: "budget"
        });
        selected.length = 0;
        rendered = renderContext(state);
      }
    }
    if (rendered.length > budget.maxChars) {
      /* حد متناهي الصغر: إعلان قصير فقط، بلا ادعاء إدخال ذاكرة. */
      rendered = ("ذاكرة معتمدة موجودة لكن حد السياق " + budget.maxChars +
        " حرفًا لا يحملها بأمانة؛ لم يدخل أي بند.").slice(0, budget.maxChars);
    }

    var truncated = selected.filter(function (e) { return e.truncated; })
      .map(function (e) {
        return {
          id: e.item.id,
          kind: e.item.kind,
          shownChars: e.shownChars,
          totalChars: e.totalChars
        };
      });

    return {
      text: rendered,
      items: selected.slice().sort(function (a, b) {
        return displayCompare(a.item, b.item);
      }).map(publicItem),
      selectedIds: selected.map(function (e) { return e.item.id; }),
      omitted: omitted.map(function (e) {
        return { id: e.id, kind: e.kind, reason: e.reason };
      }),
      duplicates: duplicates.map(function (e) {
        return {
          id: e.id, kind: e.kind, reason: e.reason,
          duplicateOf: e.duplicateOf
        };
      }),
      truncated: truncated,
      meta: {
        channel: budget.channel,
        maxChars: budget.maxChars,
        maxItemChars: budget.maxItemChars,
        usedChars: rendered.length,
        approxTokens: estimateTokens(rendered.length),
        maxApproxTokens: estimateTokens(budget.maxChars),
        approvedCount: approved.length,
        selectedCount: selected.length,
        omittedCount: omitted.length,
        duplicateCount: duplicates.length,
        truncatedCount: truncated.length,
        excludedNonApprovedOrInvalidCount: excludedCount,
        omittedByKind: omittedCounts(omitted)
      }
    };
  }

  var api = {
    CHANNEL_BUDGETS: CHANNEL_BUDGETS,
    CHARS_PER_APPROX_TOKEN: CHARS_PER_APPROX_TOKEN,
    KIND_LABELS: KIND_LABELS,
    estimateTokens: estimateTokens,
    normalizeMemoryText: normalizeMemoryText,
    selectRoomMemoryContext: selectRoomMemoryContext
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.HQRoomMemoryContext = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
