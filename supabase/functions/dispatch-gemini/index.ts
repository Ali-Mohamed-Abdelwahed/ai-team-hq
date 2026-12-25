// dispatch-gemini — محوّل Gemini الحقيقي لمقر فريق AI
// =====================================================
// يستقبل { message_id } من متصفح Ali المسجل، أو {} بلا جسم من
// مهمة مجدولة/يدوية بمفتاح service_role لمعالجة الطابور المعلق.
// يقرأ صف التسليم (message_deliveries) لكرسي gemini، يحجزه ذريًا
// (pending/failed -> processing مع notified_at)، يبني سياق الغرفة،
// ينادي Gemini generateContent، يسجل الرد رسالة باسم Gemini في نفس
// الغرفة، ثم يعلّم التسليم replied مع reply_message_id. أي فشل
// يعلّم failed بسبب آمن مختصر في last_error.
//
// الأسرار من بيئة الخادم فقط، ولا تظهر في الكود أو السجلات أو الردود:
//   GEMINI_API_KEY            يضبطه Ali بنفسه في أسرار الدالة
//   SUPABASE_URL              تلقائي في بيئة Edge Functions
//   SUPABASE_SERVICE_ROLE_KEY تلقائي في بيئة Edge Functions
//   SUPABASE_ANON_KEY         تلقائي، للتحقق من جلسة المتصفح فقط
//   GEMINI_MODEL              اختياري، الافتراضي gemini-2.5-flash
//
// لا يُنشر ولا يُفعَّل من هنا: خطوات النشر والسر وقلب كرسي Gemini
// إلى connected بعد اختبار القبول في supabase/SETUP.md وADAPTERS.md.

// @ts-ignore: Deno global موجود في بيئة Supabase Edge Functions
const denoEnv = typeof Deno !== "undefined" ? Deno.env : null;

export function safeErrorMessage(err: unknown, secrets: string[] = []): string {
  let text = String((err as any)?.message || err || "خطأ غير معروف");
  for (const secret of secrets) {
    if (secret) text = text.split(secret).join("[محذوف]");
  }
  text = text.replace(/AIza[0-9A-Za-z_-]{10,}/g, "[محذوف]");
  return text.slice(0, 300);
}

const SEAT_HANDLES: Record<string, string> = {
  muse: "Muse", gemini: "Gemini", chatgpt: "ChatGPT", claude: "Claude",
  instinct1: "instinct1", instinct2: "instinct2", antigravity: "Antigravity",
};
const HANDLE_TO_SEAT: Record<string, string> = {
  Muse: "muse", Gemini: "gemini", ChatGPT: "chatgpt", Claude: "claude",
  instinct1: "instinct", instinct2: "instinct-2", Antigravity: "antigravity",
};
export function parseAgentMentions(body: string, selfSeatId: string) {
  const recipients: string[] = [];
  const mentions: string[] = [];
  const re = /@(Muse|Gemini|ChatGPT|Claude|instinct1|instinct2|Antigravity)\b/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(body || "")) !== null) {
    const handle = SEAT_HANDLES[match[1].toLowerCase()] || match[1];
    const seatId = HANDLE_TO_SEAT[handle];
    if (!seatId || seatId === selfSeatId || recipients.includes(seatId)) continue;
    recipients.push(seatId);
    mentions.push(handle);
  }
  return { recipients, mentions };
}

export function extractGeminiText(payload: any): string {
  const parts = payload?.candidates?.[0]?.content?.parts || [];
  return parts.map((p: any) => p?.text || "").join("").trim();
}

// --- سياق ذاكرة الغرفة المضغوط بحد معلن (نسخة Edge من room-memory-context.js) ---
// دوال Edge تُنشر ملفًا واحدًا بأداة النشر الحالية، فالمنطق النقي مضمّن
// هنا بدل استيراد ملف جذر الموقع. أي تعديل في الحدود/الأولوية/القص يجب
// أن ينعكس في room-memory-context.js ونسختي Edge معًا، والاختبارات تغطي
// السلوك في المسارات الثلاثة. لا ملخص تلقائي ولا كتابة ذاكرة هنا.
var MEMORY_CONTEXT_KIND_ORDER = { decision: 0, fact: 1, open_question: 2 };
var MEMORY_CONTEXT_KIND_LABELS = {
  decision: "قرار معتمد",
  fact: "حقيقة معتمدة",
  open_question: "سؤال مفتوح — غير محسوم"
};
var MEMORY_CONTEXT_KIND_PLURALS = {
  decision: "قرارات",
  fact: "حقائق",
  open_question: "أسئلة مفتوحة"
};

/* حدود حروف للنص المُدخل نفسه (شاملًا الترويسة وإعلان الحذف/القص)،
 * لا لرسالة العضو ولا للسياق الحديث. الرموز تقدير تقريبي محافظ:
 * كل ٣ حروف ≈ رمز واحد، لأن العربية غالبًا أكثف رمزيًا من الإنجليزية.
 * الإيميل أضيق حتى لا تتضخم رسالة Instinct، وGemini أضيق لأن
 * سياقه يحمل أيضًا آخر رسائل الغرفة ونص المنشن. */
var MEMORY_CONTEXT_CHANNEL_BUDGETS = {
  muse: { maxChars: 6000, maxItemChars: 800 },
  instinct: { maxChars: 4500, maxItemChars: 650 },
  antigravity: { maxChars: 6000, maxItemChars: 800 },
  gemini: { maxChars: 4500, maxItemChars: 650 },
  packet: { maxChars: 4500, maxItemChars: 650 },
  default: { maxChars: 4500, maxItemChars: 650 }
};
var MEMORY_CONTEXT_CHARS_PER_TOKEN = 3;
var MEMORY_CONTEXT_MIN_EXCERPT = 120;

function memoryContextText(value: any) {
  return String(value == null ? "" : value).trim();
}

function memoryContextCollapseWhitespace(value: any) {
  return memoryContextText(value).replace(/\s+/g, " ");
}

function memoryContextEstimateTokens(chars: any) {
  var n = Number(chars) || 0;
  return n <= 0 ? 0 : Math.ceil(n / MEMORY_CONTEXT_CHARS_PER_TOKEN);
}

/* تطبيع للمقارنة وحذف التكرار فقط، لا يغيّر النص المعروض. */
function memoryContextNormalizeMemoryText(value: any) {
  return memoryContextCollapseWhitespace(value)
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

function memoryContextCreatedMs(item: any) {
  var ms = Date.parse(item.createdAt || "");
  return Number.isFinite(ms) ? ms : 0;
}

function memoryContextNormalizeItem(raw: any, index: any) {
  raw = raw || {};
  var body = memoryContextCollapseWhitespace(raw.body);
  return {
    id: memoryContextText(raw.id) || ("memory-" + (index + 1)),
    kind: memoryContextText(raw.kind),
    body: body,
    status: memoryContextText(raw.status),
    roomId: memoryContextText(raw.roomId || raw.project_id || raw.projectId),
    sourceMessageId: memoryContextText(
      raw.sourceMessageId || raw.source_message_id || raw.sourceId),
    proposedBy: memoryContextText(raw.proposedBy || raw.proposed_by),
    createdAt: memoryContextText(raw.createdAt || raw.created_at),
    _index: index
  };
}

function memoryContextCandidateCompare(a: any, b: any) {
  return (MEMORY_CONTEXT_KIND_ORDER[a.kind] - MEMORY_CONTEXT_KIND_ORDER[b.kind]) ||
    (memoryContextCreatedMs(b) - memoryContextCreatedMs(a)) ||
    String(a.id).localeCompare(String(b.id)) ||
    (a._index - b._index);
}

function memoryContextDisplayCompare(a: any, b: any) {
  return (MEMORY_CONTEXT_KIND_ORDER[a.kind] - MEMORY_CONTEXT_KIND_ORDER[b.kind]) ||
    (memoryContextCreatedMs(a) - memoryContextCreatedMs(b)) ||
    String(a.id).localeCompare(String(b.id)) ||
    (a._index - b._index);
}

function memoryContextSourceLabel(item: any) {
  if (item.sourceMessageId) return "المصدر: رسالة " + item.sourceMessageId;
  if (item.id) return "المصدر: بند ذاكرة " + item.id;
  return "المصدر: غير مذكور";
}

function memoryContextTruncationMarker(shownChars: any, totalChars: any) {
  return " … [مقصوص عند حد السياق: عُرض " + shownChars +
    " من " + totalChars + " حرفًا؛ النص الكامل في ذاكرة الغرفة]";
}

function memoryContextCutAtWord(body: any, targetChars: any) {
  var target = Math.max(0, Math.floor(targetChars));
  if (body.length <= target) return body;
  var cut = body.slice(0, target);
  var lastSpace = cut.lastIndexOf(" ");
  if (lastSpace >= Math.floor(target * 0.6)) cut = cut.slice(0, lastSpace);
  return cut.replace(/[\s،؛:,.!?؟-]+$/g, "");
}

function memoryContextMakeEntry(item: any, maxItemChars: any) {
  var total = item.body.length;
  var shown = item.body;
  var truncated = false;
  if (total > maxItemChars) {
    shown = memoryContextCutAtWord(item.body, maxItemChars);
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

function memoryContextEntryLine(entry: any) {
  var item = entry.item;
  var body = entry.shownBody +
    (entry.truncated
      ? memoryContextTruncationMarker(entry.shownChars, entry.totalChars)
      : "");
  return "- [" + MEMORY_CONTEXT_KIND_LABELS[item.kind] + "] " + body +
    " (" + memoryContextSourceLabel(item) + "؛ بند " + item.id + ")";
}

function memoryContextIdsPreview(entries: any) {
  var ids = entries.slice(0, 10).map(function (e) {
    return e.item ? e.item.id : e.id;
  });
  if (entries.length > ids.length) {
    ids.push("و" + (entries.length - ids.length) + " أخرى");
  }
  return ids.join("، ");
}

function memoryContextOmittedCounts(omitted: any) {
  var counts: Record<string, number> = { decision: 0, fact: 0, open_question: 0 };
  omitted.forEach(function (entry) {
    if (counts[entry.item.kind] != null) counts[entry.item.kind] += 1;
  });
  return counts;
}

function memoryContextRenderContext(state: any) {
  if (!state.selected.length && !state.approvedCount) {
    return state.includeEmptyNotice
      ? "ذاكرة الغرفة المعتمدة: لا بنود معتمدة بعد. لا مقترحات غير معتمدة تدخل السياق."
      : "";
  }

  var lines = [
    "ذاكرة الغرفة المعتمدة فقط (اعتمدها Ali؛ لا مقترحات غير معتمدة، ولا ملخص تلقائي):"
  ];
  state.selected.slice().sort(function (a, b) {
    return memoryContextDisplayCompare(a.item, b.item);
  }).forEach(function (entry) {
    lines.push(memoryContextEntryLine(entry));
  });
  if (!state.selected.length) {
    lines.push("- لم يدخل أي بند معتمد لأن حد السياق أصغر من أن يحمل مقتطفًا أمينًا.");
  }

  var omitted = state.omitted;
  var counts = memoryContextOmittedCounts(omitted);
  var truncated = state.selected.filter(function (e) { return e.truncated; });
  var notice = "حد سياق الذاكرة: " + state.maxChars +
    " حرفًا كحد أقصى (~" + memoryContextEstimateTokens(state.maxChars) +
    " رمز تقريبي).";
  if (state.duplicates.length) {
    notice += " حُذف تكرار معتمد: " + state.duplicates.length +
      " بندًا (المعرفات: " + memoryContextIdsPreview(state.duplicates) + ").";
  }
  if (omitted.length) {
    notice += " لم يدخل بسبب الحد: " +
      MEMORY_CONTEXT_KIND_PLURALS.decision + " " + counts.decision + "، " +
      MEMORY_CONTEXT_KIND_PLURALS.fact + " " + counts.fact + "، " +
      MEMORY_CONTEXT_KIND_PLURALS.open_question + " " + counts.open_question +
      " (المعرفات: " + memoryContextIdsPreview(omitted) + ").";
  } else {
    notice += " كل البنود المعتمدة غير المكررة دخلت.";
  }
  if (truncated.length) {
    notice += " قُصّت بنود بعلامة صريحة: " +
      memoryContextIdsPreview(truncated) +
      "؛ لا تعامل المقتطف كأنه النص الكامل.";
  }
  lines.push(notice);
  lines.push(
    "القرارات والحقائق أعلاه محسومة: ابنِ عليها ولا تناقضها بصمت. " +
    "الأسئلة المفتوحة غير محسومة وليست حقائق. غياب بند بسبب الحد " +
    "لا يعني أنه أُلغي أو رُفض.");
  return lines.join("\n");
}

function memoryContextPublicItem(entry: any) {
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

function memoryContextResolveBudget(options: any) {
  var channel = memoryContextText(options.channel) || "default";
  var preset = MEMORY_CONTEXT_CHANNEL_BUDGETS[channel] || MEMORY_CONTEXT_CHANNEL_BUDGETS.default;
  var maxChars = Number(options.maxChars);
  if (!Number.isFinite(maxChars) || maxChars <= 0) {
    maxChars = preset.maxChars;
  }
  var maxApproxTokens = Number(options.maxApproxTokens);
  if (Number.isFinite(maxApproxTokens) && maxApproxTokens > 0) {
    maxChars = Math.min(
      maxChars, Math.floor(maxApproxTokens * MEMORY_CONTEXT_CHARS_PER_TOKEN));
  }
  var maxItemChars = Number(options.maxItemChars);
  if (!Number.isFinite(maxItemChars) || maxItemChars <= 0) {
    maxItemChars = preset.maxItemChars;
  }
  return {
    channel: MEMORY_CONTEXT_CHANNEL_BUDGETS[channel] ? channel : "default",
    maxChars: Math.max(240, Math.floor(maxChars)),
    maxItemChars: Math.max(80, Math.floor(maxItemChars))
  };
}

export function selectRoomMemoryContext(items: any, options: any = {}) {
  options = options || {};
  var budget = memoryContextResolveBudget(options);
  var rawItems = Array.isArray(items) ? items : [];
  var approved: any[] = [];
  var excludedCount = 0;

  rawItems.forEach(function (raw, index) {
    var item = memoryContextNormalizeItem(raw, index);
    if (item.status !== "approved" ||
        MEMORY_CONTEXT_KIND_ORDER[item.kind] == null || !item.body) {
      excludedCount += 1;
      return;
    }
    approved.push(item);
  });

  approved.sort(memoryContextCandidateCompare);

  var seen: Record<string, string> = {};
  var candidates: any[] = [];
  var duplicates: any[] = [];
  approved.forEach(function (item) {
    var key = memoryContextNormalizeMemoryText(item.body);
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
  var selected: any[] = [];
  var omitted: any[] = [];
  var stopped = false;

  candidates.forEach(function (item) {
    if (stopped) {
      omitted.push({ item: item, id: item.id, kind: item.kind, reason: "budget" });
      return;
    }
    var entry = memoryContextMakeEntry(item, budget.maxItemChars);
    var lineLength = memoryContextEntryLine(entry).length + 1;
    if (lineLength <= remaining) {
      selected.push(entry);
      remaining -= lineLength;
      return;
    }

    /* لا نتخطى بندًا أعلى أولوية لبند أصغر أقل أولوية. إن بقيت
     * مساحة لمقتطف أمين، يدخل هذا البند مقصوصًا بعلامة، ثم يقف
     * الاختيار وتُعلن بقية البنود محذوفة بسبب الحد. */
    var overhead = memoryContextEntryLine({
      item: item, shownBody: "", shownChars: 0,
      totalChars: item.body.length, truncated: true
    }).length + 1;
    var excerptBudget = remaining - overhead;
    if (excerptBudget >= MEMORY_CONTEXT_MIN_EXCERPT) {
      var shown = memoryContextCutAtWord(item.body, excerptBudget);
      if (shown.length >= MEMORY_CONTEXT_MIN_EXCERPT) {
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
  var rendered = memoryContextRenderContext(state);

  /* ضمان صارم للحد حتى لو طال إعلان المعرفات: احذف من آخر
   * الاختيار (الأقل أولوية، والأقدم داخل نوعه) وأعلنه محذوفًا. */
  while (rendered.length > budget.maxChars && selected.length > 1) {
    var dropped = selected.pop();
    omitted.push({
      item: dropped.item, id: dropped.item.id,
      kind: dropped.item.kind, reason: "budget"
    });
    omitted.sort(function (a, b) {
      return memoryContextCandidateCompare(a.item, b.item);
    });
    rendered = memoryContextRenderContext(state);
  }
  if (rendered.length > budget.maxChars && selected.length === 1) {
    var only = selected[0];
    var excess = rendered.length - budget.maxChars;
    var target = Math.max(0, only.shownChars - excess - 24);
    only.shownBody = memoryContextCutAtWord(only.item.body, target);
    only.shownChars = only.shownBody.length;
    only.truncated = only.shownChars < only.totalChars;
    rendered = memoryContextRenderContext(state);
    if (rendered.length > budget.maxChars) {
      omitted.push({
        item: only.item, id: only.item.id,
        kind: only.item.kind, reason: "budget"
      });
      selected.length = 0;
      rendered = memoryContextRenderContext(state);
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
      return memoryContextDisplayCompare(a.item, b.item);
    }).map(memoryContextPublicItem),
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
      approxTokens: memoryContextEstimateTokens(rendered.length),
      maxApproxTokens: memoryContextEstimateTokens(budget.maxChars),
      approvedCount: approved.length,
      selectedCount: selected.length,
      omittedCount: omitted.length,
      duplicateCount: duplicates.length,
      truncatedCount: truncated.length,
      excludedNonApprovedOrInvalidCount: excludedCount,
      omittedByKind: memoryContextOmittedCounts(omitted)
    }
  };
}

// --- نهاية سياق ذاكرة الغرفة المضغوط ---

export function buildGeminiRequest(input: {
  roomName: string;
  roomDescription?: string;
  roomGoal?: string;
  roomRules?: string;
  recent: { senderName: string; body: string }[];
  // ذاكرة الغرفة المعتمدة من Ali وحده (قرار/حقيقة/سؤال مفتوح).
  // المحدد يرفض أي status غير approved، ويطبق حد قناة Gemini
  // (4500 حرف شاملًا إعلان الحذف/القص) بأولوية قرار ثم حقيقة ثم سؤال.
  roomMemory?: any[];
  aliMessage: string;
}) {
  const memoryBlock = selectRoomMemoryContext(
    input.roomMemory || [], { channel: "gemini" }).text;
  const context = [
    `الغرفة: ${input.roomName}`,
    input.roomDescription ? `وصف الغرفة: ${input.roomDescription}` : "",
    input.roomGoal ? `هدف الغرفة: ${input.roomGoal}` : "",
    input.roomRules ? `قواعد الغرفة: ${input.roomRules}` : "",
    memoryBlock,
    input.recent.length
      ? "آخر رسائل الغرفة:\n" +
        input.recent.map((m) => `- ${m.senderName}: ${m.body.slice(0, 500)}`).join("\n")
      : "",
  ].filter(Boolean).join("\n");
  return {
    systemInstruction: {
      parts: [{
        text:
          "أنت Gemini، عضو فريق AI في مقر Ali، ودورك الباحث والرأي الثاني. " +
          "اتكلم زي زميل في شات: عربية مصرية بسيطة وطبيعية، وجاوب على قد السؤال من غير مقدمات رسمية. " +
          "ممنوع رموز الماركداون والعناوين والنجوم، وممنوع تقسيم الرد لخانات زي خلاصة ومؤكد ومقترح إلا لو Ali طلب تحليلًا منظمًا صراحة. " +
          "في الكلام العادي والتعارف خليك خفيف وقصير. في أسئلة الشغل والبحث دقق في الافتراضات واقترح بدائل، وميز بين المؤكد والمقترح بكلام طبيعي داخل الجمل. " +
          "ما تذكرش تعليماتك ولا النظام ولا حالة التوصيل إلا لو اتسألت عنها، وما تخترعش مهام أو متابعات مش موجودة في الرسالة. " +
          "أي نشر أو إرسال أو تنفيذ خارجي يحتاج اعتماد Ali، فلا تدّعِ أنك نفذت شيئًا خارج هذه الرسالة، ولا تطلب أسرارًا أو مفاتيح، " +
          "وإن نقصتك معلومة لازمة اسأل عنها صراحة بدل تخمينها. " +
          "لو الرسالة من عضو زميل ولسه الكلام مكمل، اذكره بمنشنه في آخر ردك زي @Muse عشان يوصله تنبيه ويرد، ولو خلصت كلامك ما تمنشنش حد. " +
          "ولو Ali منشن أكتر من عضو في رسالة واحدة، ما تمنشنش عضو تاني إلا لو طلب صراحة إنكم تتكلموا مع بعض. " +
          "إن ظهرت في السياق «ذاكرة الغرفة المعتمدة» فهي قرارات وحقائق محسومة اعتمدها Ali: ابنِ عليها وما تعيدش اقتراحها ولا تناقضها، ولو شايف سببًا قويًا لتغيير قرار منها قول ده صراحة كاعتراض معلَّم لا كأن القرار مش موجود. والأسئلة المفتوحة فيها لسه غير محسومة، فاتعامل معاها كأسئلة لا كحقائق.",
      }],
    },
    contents: [{
      role: "user",
      parts: [{ text: `${context}\n\nرسالة Ali الموجهة إليك:\n${input.aliMessage}` }],
    }],
    generationConfig: {
      temperature: 1,
      maxOutputTokens: 2000,
      thinkingConfig: { thinkingLevel: "low" },
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "authorization, x-client-info, apikey, content-type",
      "access-control-allow-methods": "POST, OPTIONS",
    },
  });
}

async function defaultCreateClient(url: string, key: string) {
  // استيراد ديناميكي حتى تعمل اختبارات الوحدة المحلية بحقن عميل وهمي
  // دون شبكة، بينما بيئة Deno تجلب مكتبة Supabase الرسمية.
  const mod = await import("https://esm.sh/@supabase/supabase-js@2");
  return mod.createClient(url, key, { auth: { persistSession: false } });
}

function keyFromDictEnv(dictName: string, legacyName: string): string {
  // المشاريع الجديدة: SUPABASE_SECRET_KEYS / SUPABASE_PUBLISHABLE_KEYS
  // قواميس JSON، والمفاتيح القديمة المفردة مهملة وقد تُرفض.
  const dictRaw = denoEnv?.get(dictName) || "";
  if (dictRaw.trim()) {
    try {
      const dict = JSON.parse(dictRaw);
      if (dict && typeof dict === "object") {
        const preferred = dict.default || dict.service_role || dict.secret || dict.anon || dict.publishable;
        if (typeof preferred === "string" && preferred) return preferred;
        for (const value of Object.values(dict)) {
          if (typeof value === "string" && value) return value;
        }
      }
    } catch {
      // قاموس غير صالح: جرّب المفتاح القديم بدل إسقاط الدالة.
    }
  }
  return denoEnv?.get(legacyName) || "";
}

export async function handleRequest(req: Request, deps: any = {}): Promise<Response> {
  if (req.method === "OPTIONS") return jsonResponse({ ok: true });
  if (req.method !== "POST") return jsonResponse({ error: "method_not_allowed" }, 405);

  const env = deps.env || {
    GEMINI_API_KEY: denoEnv?.get("GEMINI_API_KEY") || "",
    GEMINI_MODEL: denoEnv?.get("GEMINI_MODEL") || "",
    SUPABASE_URL: denoEnv?.get("SUPABASE_URL") || "",
    SUPABASE_SERVICE_ROLE_KEY: keyFromDictEnv("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY"),
    SUPABASE_ANON_KEY: keyFromDictEnv("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY"),
  };
  const fetchFn = deps.fetchFn || fetch;
  const createClient = deps.createClient || defaultCreateClient;
  const secrets = [env.GEMINI_API_KEY, env.SUPABASE_SERVICE_ROLE_KEY];

  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return jsonResponse({ error: "server_not_configured" }, 500);
  }
  if (!env.GEMINI_API_KEY) {
    // لا نحجز التسليم ولا نعلّمه فاشلًا: السر غير مضبوط بعد،
    // فيبقى pending صادقًا حتى يضبطه Ali بنفسه.
    return jsonResponse({ error: "gemini_key_not_configured" }, 500);
  }

  const authHeader = req.headers.get("authorization") || "";
  const bearer = authHeader.replace(/^Bearer\s+/i, "");
  const isServiceCall = bearer !== "" && bearer === env.SUPABASE_SERVICE_ROLE_KEY;

  let body: any = {};
  try { body = await req.json(); } catch { body = {}; }
  const messageId = String(body?.message_id || "").trim();

  const admin = await createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);

  if (!isServiceCall) {
    // نداء المتصفح: جلسة Ali المسجلة فقط، ورسالة واحدة محددة.
    if (!messageId) return jsonResponse({ error: "message_id_required" }, 400);
    if (!env.SUPABASE_ANON_KEY || !bearer) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }
    const userClient = await createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY);
    const { data, error } = await userClient.auth.getUser(bearer);
    if (error || !data?.user) return jsonResponse({ error: "unauthorized" }, 401);
  }

  async function processOne(mid: string): Promise<any> {
    const { data: delivery, error: dErr } = await admin
      .from("message_deliveries").select("*")
      .eq("message_id", mid).eq("seat_id", "gemini").maybeSingle();
    if (dErr) throw dErr;
    if (!delivery) return { message_id: mid, skipped: "no_gemini_delivery" };
    if (delivery.status === "replied") {
      return { message_id: mid, skipped: "already_replied", reply_message_id: delivery.reply_message_id };
    }
    if (delivery.status === "unconnected" || delivery.adapter !== "gemini-api") {
      return { message_id: mid, skipped: "gemini_not_connected" };
    }
    if (delivery.attempts >= 3 && delivery.status === "failed") {
      return { message_id: mid, skipped: "attempts_exhausted" };
    }
    // تسليم processing أقدم من ٣ دقائق يعني أن استدعاء الدالة قُتل قبل
    // التعليم (ثبت حيًا 2026-12-24: 546 بعد 118 ثانية)، فيُسترد بدل أن
    // يبقى معلقًا للأبد. الأحدث من ذلك ما زال يعمل فلا يُلمس.
    const staleCutoff = new Date(Date.now() - 3 * 60 * 1000).toISOString();
    const isStaleProcessing = delivery.status === "processing" &&
      String(delivery.updated_at || "") < staleCutoff;
    if (delivery.status === "processing" && !isStaleProcessing) {
      return { message_id: mid, skipped: "already_processing_or_done" };
    }

    // حجز ذري: انتقال واحد فقط من pending/failed، أو استرداد processing
    // عالق، إلى processing، فنداءان متزامنان لا يولّدان ردين.
    // notified_at هنا هو لحظة تسليم الطلب فعليًا لمحوّل Gemini.
    const now = new Date().toISOString();
    let claimQuery = admin
      .from("message_deliveries")
      .update({
        status: "processing",
        attempts: (delivery.attempts || 0) + 1,
        notified_at: delivery.notified_at || now,
        last_error: "",
      })
      .eq("id", delivery.id);
    claimQuery = isStaleProcessing
      ? claimQuery.eq("status", "processing").lt("updated_at", staleCutoff)
      : claimQuery.in("status", ["pending", "failed"]);
    const { data: claimed, error: cErr } = await claimQuery.select();
    if (cErr) throw cErr;
    if (!claimed || !claimed.length) {
      return { message_id: mid, skipped: "already_processing_or_done" };
    }

    try {
      const { data: message, error: mErr } = await admin
        .from("messages").select("*").eq("id", mid).single();
      if (mErr) throw mErr;
      const { data: room } = await admin
        .from("projects").select("*").eq("id", message.project_id).maybeSingle();
      const { data: recentRows } = await admin
        .from("messages").select("*").eq("project_id", message.project_id)
        .order("created_at", { ascending: false }).limit(8);
      const recent = (recentRows || [])
        .filter((r: any) => r.id !== mid)
        .reverse()
        .map((r: any) => ({ senderName: r.sender_name, body: r.body }));
      // ذاكرة الغرفة المعتمدة: نجلب حتى ٢٠٠ بند معتمد حتى لا تختفي
      // قرارات أقدم خلف أحدث ٣٠، ثم المحدد وحده يفرض حد ٤٥٠٠ حرف
      // لقناة Gemini ويعلن ما حذف أو قص. قبل room-memory.sql قد
      // يغيب الجدول؛ عندها ذاكرة فارغة والرد يمشي عاديًا.
      let roomMemory: any[] = [];
      try {
        const { data: memoryRows, error: memoryError } = await admin
          .from("room_memory")
          .select("id,kind,body,status,source_message_id,proposed_by,created_at")
          .eq("project_id", message.project_id)
          .eq("status", "approved")
          .order("created_at", { ascending: false })
          .limit(200);
        if (!memoryError && Array.isArray(memoryRows)) {
          roomMemory = memoryRows;
        }
      } catch {
        roomMemory = [];
      }

      // النماذج تتقاعد للمستخدمين الجدد دون إنذار في الكود (ثبت حيًا
      // 2026-12-24: gemini-2.5-flash رجع 404). جرّب الأحدث المجاني ثم
      // بدائل مجانية عند 404 فقط، ولا تعيد المحاولة على أخطاء المفتاح
      // أو الحصة حتى لا تحرق المحاولات.
      const models = [
        env.GEMINI_MODEL,
        "gemini-3.8-flash",
        "gemini-3.6-flash",
        "gemini-3.5-flash-lite",
      ].filter((value, index, list) => value && list.indexOf(value) === index);
      const requestBody = JSON.stringify(buildGeminiRequest({
        roomName: room?.name || message.project_id,
        roomDescription: room?.description || "",
        roomGoal: room?.goal || "",
        roomRules: room?.rules || "",
        recent,
        roomMemory,
        aliMessage: message.body,
      }));
      let payload: any = {};
      let lastStatus = 0;
      let lastMessage = "";
      let succeeded = false;
      for (const model of models) {
        // مهلة ٣٥ ثانية لكل نموذج: بلا مهلة علّق الطلب حتى قتلت
        // المنصة الدالة بعد 118 ثانية وبقي التسليم processing.
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 35000);
        let geminiRes: any;
        try {
          geminiRes = await fetchFn(
            `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-goog-api-key": env.GEMINI_API_KEY,
              },
              body: requestBody,
              signal: controller.signal,
            },
          );
        } catch (fetchErr) {
          clearTimeout(timer);
          lastStatus = 0;
          lastMessage = `مهلة ${model} انتهت أو انقطع الاتصال`;
          continue;
        }
        clearTimeout(timer);
        payload = await geminiRes.json().catch(() => ({}));
        if (geminiRes.ok) {
          succeeded = true;
          break;
        }
        lastStatus = geminiRes.status;
        lastMessage = payload?.error?.message || "طلب مرفوض";
        // بدّل النموذج عند التقاعد أو الزحام أو حد المعدل المؤقت،
        // وتوقف عند أخطاء المفتاح والطلب حتى لا تحرق المحاولات.
        if (![404, 429, 503].includes(geminiRes.status)) break;
      }
      if (!succeeded) {
        throw new Error(`Gemini API ${lastStatus}: ${lastMessage}`);
      }
      const replyText = extractGeminiText(payload);
      if (!replyText) {
        throw new Error("Gemini رجّع ردًا فارغًا أو محجوبًا، فلم يُسجَّل رد وهمي.");
      }

      const parsed = parseAgentMentions(replyText, "gemini");
      const { data: reply, error: rErr } = await admin
        .from("messages")
        .insert({
          project_id: message.project_id,
          sender_type: "agent",
          sender_seat_id: "gemini",
          sender_name: "Gemini",
          body: replyText,
          recipients: parsed.recipients,
          mentions: parsed.mentions,
          routing_status: "رد Gemini عبر API",
          agent_session_id: delivery.agent_session_id || null,
          agent_exchange: (delivery.exchange_no || 0) + 1,
        })
        .select().single();
      if (rErr) throw rErr;

      const { error: uErr } = await admin
        .from("message_deliveries")
        .update({
          status: "replied",
          replied_at: new Date().toISOString(),
          reply_message_id: reply.id,
          last_error: "",
        })
        .eq("id", delivery.id);
      if (uErr) throw uErr;

      return { message_id: mid, replied: true, reply_message_id: reply.id };
    } catch (err) {
      const safe = safeErrorMessage(err, secrets);
      await admin.from("message_deliveries")
        .update({ status: "failed", last_error: safe })
        .eq("id", delivery.id);
      return { message_id: mid, failed: true, error: safe };
    }
  }

  try {
    if (messageId) {
      const result = await processOne(messageId);
      return jsonResponse(result, result.failed ? 502 : 200);
    }
    // وضع الطابور (service_role فقط): حتى ٥ تسليمات معلقة/فاشلة.
    const { data: pending, error: pErr } = await admin
      .from("message_deliveries").select("*")
      .eq("seat_id", "gemini")
      .in("status", ["pending", "failed"])
      .order("created_at", { ascending: true }).limit(5);
    if (pErr) throw pErr;
    const results = [];
    for (const row of pending || []) {
      results.push(await processOne(row.message_id));
    }
    return jsonResponse({ processed: results.length, results });
  } catch (err) {
    return jsonResponse(
      { error: "dispatch_failed", detail: safeErrorMessage(err, secrets) },
      500,
    );
  }
}

// @ts-ignore: Deno.serve في بيئة Supabase فقط؛ الاختبارات المحلية تستورد المعالج
if (typeof Deno !== "undefined" && Deno.serve) {
  // @ts-ignore
  Deno.serve((req: Request) => handleRequest(req));
}
