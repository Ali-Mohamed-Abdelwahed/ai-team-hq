// muse-bridge — جسر Muse الحقيقي لمقر فريق AI
// =================================================
// المنشن وحده لا يوقظ Muse. هذه الدالة هي نقطة الاتصال الخادمية
// بين طابور التسليم في المقر وعامل Muse خارج المتصفح:
//
//   GET أو POST { action: "status" }
//     حالة عامة بلا أي محتوى: هل الجسر مضبوط؟ كم تسليمًا ينتظر
//     Muse؟ ما أقدم انتظار وأحدث تسليم منتظر (معرّفات وأوقات فقط)؟
//     خطاف Muse يفحصها دوريًا (~٢٠ ثانية) فيوقظ العامل عند وجود
//     عمل، دون أن يقرأ أي غريب نص رسالة أو غرفة أو مرسل.
//
// الكراسي المسموحة: muse (الافتراضي، adapter muse-bridge) وinstinct
// (Instinct ١، adapter email عبر جسر Gmail المثبت) وinstinct-2
// (Instinct ٢، adapter email نفسه لكن صندوق جسر منفصل تمامًا) و
// antigravity (adapter file-bridge عبر مراقب محلي على كمبيوتر Ali
// يشغّل agy headless داخل فولدر مشروع معتمد). أي فعل
// محمي يقبل seat_id اختياريًا؛ كرسي مجهول يُرفض 400 قبل أي قراءة أو
// كتابة، وكل استعلام مقيد بالكرسي وadapter معًا، فحتى مع تشارك
// instinct وinstinct-2 في adapter email لا تعبر التسليمات بينهما.
// عامل Muse هو من يحجز تسليم كل Instinct ويرسل إيميل مهمته لصندوقه
// هو ويراقب الرد ثم يدخله بفعل reply نفسه. طلبات ملخص الجلسة تصل
// muse وحده أصلًا. كرسي instinct-2 لا يُعد متصلًا قبل اختبار قبول
// منشن حقيقي من المقر، مهما كان الكود جاهزًا محليًا.
//
//   POST { action: "claim", delivery_id?, seat_id? }
//     حجز ذري لأقدم تسليم Muse منتظر/فاشل (أو تسليم محدد) إلى
//     processing مع attempts+1 وnotified_at، وإرجاع الرسالة وغرفتها
//     وآخر رسائلها. تسليم processing عالق أكثر من ١٠ دقائق يُسترد.
//     سقف المحاولات ٥، وبعدها failed بسبب attempts_exhausted.
//
//   POST { action: "reply", delivery_id, body, seat_id? }
//     إدخال رد Muse في نفس الغرفة وتعليم التسليم replied مع
//     reply_message_id. لا يقبل إلا تسليمًا محجوزًا processing،
//     وإعادة النداء بعد النجاح ترجع المعرّف نفسه بلا رد مكرر.
//
//   POST { action: "fail", delivery_id, error, seat_id? }
//     تعليم تسليم pending/processing فاشلًا بسبب آمن مختصر.
//
// بوابة اعتماد المهمة الواحدة (supabase/task-approvals.sql):
//   POST { action: "task_claim", task_id, lease_seconds?, seat_id? }
//   POST { action: "task_submit", task_id, claim_version,
//          artifact_ref, artifact_version, result_summary?, seat_id? }
//   POST { action: "task_review", task_id, decision: "go"|"no_go",
//          artifact_ref, artifact_version, note?, seat_id? }
// seat المنفذ/المراجع هو الكرسي الذي طابق سره الطلب، لا أي حقل
// executor/reviewer يدعيه العميل. RPCs ذرية بقفل صف في Postgres:
// لا استلام لمهمة تنفيذ قبل اعتماد Ali لنسخة نطاقها الحالية، لا
// منفذان مع lease سارٍ، لا مراجعة ذاتية، ولا GO لنسخة قديمة.
// الجسر لا ينفذ أي فعل خارجي بنفسه؛ الاعتماد سجل وبوابة فقط.
//
// سجل الأدلة الخام (supabase/task-evidence.sql): كل محاولة
// task_claim/task_submit/task_review مصادق عليها تُسجل بعد معرفة
// نتيجة RPC الأصلية في نداء record_hq_task_evidence منفصل، نجاحًا
// أو رفضًا وبكود الرفض الدقيق، حتى لا يتراجع دليل الرفض مع
// exception المعاملة الأصلية. فشل كتابة الدليل لا يقلب نتيجة
// العملية؛ يظهر في الرد evidence_warning=evidence_log_failed.
// لا أسرار ولا أجسام رسائل ولا ملخص نتيجة/ملاحظة مراجعة في الدليل.
// ملحوظة صدق: Muse وInstinct ١ و٢ يتشاركون MUSE_BRIDGE_SECRET
// تاريخيًا لأن عامل Muse يدير جسري Gmail، فالسر يميز عائلة
// الكراسي المسموحة ويمنع سر Antigravity عنها والعكس، لكنه لا
// يثبت وحده أي حساب Instinct بعينه داخل العائلة. Antigravity له
// سر منفصل فيُفرض كرسيه وحده. فصل أسرار Instinct لاحقًا يقوّي
// إثبات المراجع المستقل داخل العائلة نفسها.
//
// ذاكرة الغرفة الموثقة: حمولة claim تحمل room_memory — أحدث ٣٠ عنصرًا
// معتمدًا من Ali في غرفة الرسالة (قرار/حقيقة/سؤال مفتوح، الأقدم فالأحدث)
// حتى لا يكرر العضو قرارًا محسومًا أو يناقضه. قبل أن يشغّل Ali ملف
// supabase/room-memory.sql قد يغيب الجدول؛ عندها room_memory فارغة
// والحجز ينجح عاديًا، فالنشر يسبق SQL بأمان.
//
//   POST { action: "memory_propose", project_id, seat_id?,
//          items: [{ kind, body, source_message_id? }] }  (حتى ٥)
//     اقتراح عناصر ذاكرة بحالة proposed باسم الكرسي المقترح؛ لا تصبح
//     ذاكرة ولا تدخل سياق أحد قبل اعتماد Ali من تبويب «ذاكرة الغرفة».
//     المكرر نصيًا (بعد تطبيع عربي بسيط) مع مقترح/معتمد في الغرفة
//     نفسها يُتخطى ويُحسب في skipped بدل إدخاله مرتين.
//
// تقرير المحادثة اليدوي (قرار Ali 2026-12-24: لا ملخص تلقائي أبدًا):
// زر «طلب تقرير عن المحادثة السابقة» يرسل رسالة Ali بمنشن @Muse
// أول سطرها آلي: [طلب تقرير] hours=<رقم> scope=<room|all>. عند حجزها
// تحمل الحمولة report_messages (رسائل المدة المطلوبة بترتيب زمني،
// بلا رسالة الطلب نفسها، سقف أحدث ٣٠٠ مع علم truncated) وreport_meta.
// صيغة فاسدة أو مدة خارج ٠..٧٢٠ ساعة تعني حجزًا عاديًا بلا تقرير.
//
// الأفعال المحمية تتطلب ترويسة x-bridge-secret (أو القديمة
// x-muse-bridge-secret) مطابقة لسر الكرسي نفسه: MUSE_BRIDGE_SECRET
// لكراسي Muse وInstinct، وANTIGRAVITY_BRIDGE_SECRET المنفصل لكرسي
// Antigravity وحده، فسر الجهاز المحلي لا يفتح أي كرسي آخر. يضبطهما
// Ali بنفسه في أسرار Edge Functions؛ لا يُكتبان في كود أو شات أو سجل،
// ولا يرجع في أي رد. SUPABASE_URL وSUPABASE_SERVICE_ROLE_KEY
// يصلان تلقائيًا من بيئة Supabase ولا يغادران الخادم.
//
// verify_jwt=false في config.toml مقصود: حالة status عامة بلا
// محتوى حتى يستطيع الخطاف فحصها، والدالة نفسها تفرض سر الجسر
// على كل فعل يقرأ محتوى أو يكتب. لا نشر من هنا؛ خطوات النشر
// والسر واختبار القبول في supabase/SETUP.md وADAPTERS.md.

// @ts-ignore: Deno global موجود في بيئة Supabase Edge Functions
const denoEnv = typeof Deno !== "undefined" ? Deno.env : null;

// إعداد كل كرسي يخدمه الجسر: adapter التسليم، واسم المرسل ووسم
// التوجيه كما يظهران في الغرفة. إضافة كرسي جديد تكون هنا فقط،
// وبشرط أن يكون له طريق توصيل حقيقي مجرّب، لا اسمًا على ورق.
const SEATS: Record<string, any> = {
  muse: {
    id: "muse",
    adapter: "muse-bridge",
    handle: "Muse",
    sender_name: "Muse",
    routing_label: "رد Muse عبر الجسر",
    secret_env: "MUSE_BRIDGE_SECRET",
  },
  instinct: {
    id: "instinct",
    adapter: "email",
    handle: "instinct1",
    sender_name: "Instinct ١",
    routing_label: "رد Instinct ١ عبر جسر Gmail",
    secret_env: "MUSE_BRIDGE_SECRET",
  },
  "instinct-2": {
    id: "instinct-2",
    adapter: "email",
    handle: "instinct2",
    sender_name: "Instinct ٢",
    routing_label: "رد Instinct ٢ عبر جسر Gmail",
    secret_env: "MUSE_BRIDGE_SECRET",
  },
  antigravity: {
    id: "antigravity",
    adapter: "file-bridge",
    handle: "Antigravity",
    sender_name: "Antigravity",
    routing_label: "رد Antigravity عبر جسر الجهاز",
    secret_env: "ANTIGRAVITY_BRIDGE_SECRET",
  },
};

// غياب seat_id يعني muse توافقًا مع النداءات القديمة؛ أي قيمة أخرى
// غير معروفة ترجع null فيُرفض الطلب قبل إنشاء عميل قاعدة البيانات.
function resolveSeat(body: any) {
  const raw = body?.seat_id;
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return SEATS.muse;
  }
  return SEATS[String(raw).trim()] || null;
}
const MAX_ATTEMPTS = 5;
const STALE_PROCESSING_MS = 10 * 60 * 1000;
const MAX_REPLY_CHARS = 8000;

export function safeErrorMessage(err: unknown, secrets: string[] = []): string {
  const e: any = err as any;
  let text = "";
  if (e && typeof e === "object") {
    const parts = [e.code, e.message, e.details, e.hint]
      .filter((part) => typeof part === "string" && part.trim())
      .map((part) => part.trim());
    text = parts.length ? parts.join(" | ") : "";
    if (!text) {
      try { text = JSON.stringify(e); } catch { text = ""; }
    }
  }
  if (!text || text === "{}") text = String(e?.message || err || "خطأ غير معروف");
  for (const secret of secrets) {
    if (secret) text = text.split(secret).join("[محذوف]");
  }
  text = text
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, "[محذوف]")
    .replace(/sb_(?:secret|publishable)_[0-9A-Za-z_-]{8,}/g, "[محذوف]")
    .replace(/eyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}/g, "[محذوف]")
    .replace(/(authorization|x-bridge-secret|x-muse-bridge-secret|apikey)\s*[:=]\s*\S+/gi, "$1: [محذوف]")
    .replace(/Bearer\s+\S+/gi, "Bearer [محذوف]");
  return text.slice(0, 300);
}

// مقارنة ثابتة الزمن تقريبًا حتى لا يتسرب السر من توقيت الرفض.
export function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const left = enc.encode(String(a || ""));
  const right = enc.encode(String(b || ""));
  const len = Math.max(left.length, right.length, 1);
  let diff = left.length ^ right.length;
  for (let i = 0; i < len; i++) {
    diff |= (left[i % Math.max(left.length, 1)] || 0) ^
      (right[i % Math.max(right.length, 1)] || 0);
  }
  return diff === 0 && left.length === right.length && left.length > 0;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "access-control-allow-headers":
        "authorization, x-client-info, apikey, content-type, x-bridge-secret, x-muse-bridge-secret",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "cache-control": "no-store",
    },
  });
}

async function defaultCreateClient(url: string, key: string) {
  // استيراد ديناميكي حتى تعمل اختبارات الوحدة المحلية بحقن عميل
  // وهمي دون شبكة، بينما بيئة Deno تجلب مكتبة Supabase الرسمية.
  const mod = await import("https://esm.sh/@supabase/supabase-js@2");
  return mod.createClient(url, key, { auth: { persistSession: false } });
}

function serverKeyFromEnv(): string {
  // المشاريع الجديدة: SUPABASE_SECRET_KEYS قاموس JSON لمفاتيح سرية،
  // والمفتاح القديم SUPABASE_SERVICE_ROLE_KEY مهمل وقد يُرفض.
  const dictRaw = denoEnv?.get("SUPABASE_SECRET_KEYS") || "";
  if (dictRaw.trim()) {
    try {
      const dict = JSON.parse(dictRaw);
      if (dict && typeof dict === "object") {
        const preferred = dict.default || dict.service_role || dict.secret;
        if (typeof preferred === "string" && preferred) return preferred;
        for (const value of Object.values(dict)) {
          if (typeof value === "string" && value) return value;
        }
      }
    } catch {
      // قاموس غير صالح: جرّب المفتاح القديم بدل إسقاط الدالة.
    }
  }
  return denoEnv?.get("SUPABASE_SERVICE_ROLE_KEY") || "";
}

function readEnv(deps: any) {
  return deps.env || {
    MUSE_BRIDGE_SECRET: denoEnv?.get("MUSE_BRIDGE_SECRET") || "",
    ANTIGRAVITY_BRIDGE_SECRET: denoEnv?.get("ANTIGRAVITY_BRIDGE_SECRET") || "",
    SUPABASE_URL: denoEnv?.get("SUPABASE_URL") || "",
    SUPABASE_SERVICE_ROLE_KEY: serverKeyFromEnv(),
  };
}

function nowDate(deps: any): Date {
  const value = typeof deps.now === "function" ? deps.now() : new Date();
  return value instanceof Date ? value : new Date(value);
}

function seatDeliveries(admin: any, seat: any, columns = "*", options?: any) {
  // ترتيب supabase-js الملزم: select أولًا ثم الفلاتر؛ from().eq()
  // ليست واجهة حقيقية وكانت ستكسر الدالة عند أول نداء حي.
  // التقييد بالكرسي وadapter معًا في كل قراءة: تسليم كرسي آخر
  // غير مرئي أصلًا، لا مجرد مرفوض بعد جلبه.
  return admin.from("message_deliveries")
    .select(columns, options)
    .eq("seat_id", seat.id)
    .eq("adapter", seat.adapter);
}

async function fetchDelivery(admin: any, seat: any, deliveryId: string) {
  const { data, error } = await seatDeliveries(admin, seat, "*")
    .eq("id", deliveryId)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

async function seatQueueStatus(admin: any, seat: any) {
  const pendingCountQuery = await seatDeliveries(
    admin, seat, "id", { count: "exact", head: true })
    .in("status", ["pending", "failed"]);
  if (pendingCountQuery.error) throw pendingCountQuery.error;

  const processingCountQuery = await seatDeliveries(
    admin, seat, "id", { count: "exact", head: true })
    .eq("status", "processing");
  if (processingCountQuery.error) throw processingCountQuery.error;

  const oldestQuery = await seatDeliveries(admin, seat, "id,message_id,created_at")
    .in("status", ["pending", "failed"])
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (oldestQuery.error) throw oldestQuery.error;

  const latestQuery = await seatDeliveries(admin, seat, "id,message_id,created_at")
    .in("status", ["pending", "failed"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (latestQuery.error) throw latestQuery.error;

  const latest = latestQuery.data || null;
  return {
    pending_count: pendingCountQuery.count || 0,
    processing_count: processingCountQuery.count || 0,
    oldest_pending_at: oldestQuery.data?.created_at || null,
    latest_pending: latest
      ? {
          delivery_id: latest.id,
          message_id: latest.message_id,
          created_at: latest.created_at,
        }
      : null,
  };
}

async function handleStatus(admin: any, configured: boolean, antigravityConfigured = false): Promise<Response> {
  // حقول muse وinstinct كما هي بالحرف توافقًا مع الخطاف الحالي،
  // وحقول instinct2 مضافة بجانبها بنفس قاعدة عدم المحتوى: أعداد
  // ومعرّفات وأوقات فقط. كل كرسي يُحسب باستعلامه المقيد به وحده،
  // فعدّادات instinct وinstinct-2 لا تختلط رغم تشارك adapter email.
  const muse = await seatQueueStatus(admin, SEATS.muse);
  const instinct = await seatQueueStatus(admin, SEATS.instinct);
  const instinct2 = await seatQueueStatus(admin, SEATS["instinct-2"]);
  const antigravity = await seatQueueStatus(admin, SEATS.antigravity);
  return jsonResponse({
    ok: true,
    configured,
    pending_count: muse.pending_count,
    processing_count: muse.processing_count,
    oldest_pending_at: muse.oldest_pending_at,
    latest_pending: muse.latest_pending,
    instinct_pending_count: instinct.pending_count,
    instinct_processing_count: instinct.processing_count,
    instinct_latest_pending: instinct.latest_pending,
    instinct2_pending_count: instinct2.pending_count,
    instinct2_processing_count: instinct2.processing_count,
    instinct2_latest_pending: instinct2.latest_pending,
    antigravity_configured: antigravityConfigured,
    antigravity_pending_count: antigravity.pending_count,
    antigravity_processing_count: antigravity.processing_count,
    antigravity_latest_pending: antigravity.latest_pending,
  });
}

async function markExhausted(admin: any, seat: any, candidate: any, staleBeforeIso: string) {
  let query = admin.from("message_deliveries")
    .update({ status: "failed", last_error: "attempts_exhausted" })
    .eq("id", candidate.id)
    .eq("seat_id", seat.id)
    .eq("adapter", seat.adapter)
    .eq("attempts", candidate.attempts || 0);
  if (candidate.status === "processing") {
    query = query.eq("status", "processing").lt("updated_at", staleBeforeIso);
  } else {
    query = query.in("status", ["pending", "failed"]);
  }
  const { data, error } = await query.select();
  if (error) throw error;
  return !!(data && data.length);
}

async function tryClaim(
  admin: any,
  seat: any,
  candidate: any,
  nowIso: string,
  staleBeforeIso: string,
) {
  let query = admin.from("message_deliveries")
    .update({
      status: "processing",
      attempts: (candidate.attempts || 0) + 1,
      notified_at: nowIso,
      last_error: "",
    })
    .eq("id", candidate.id)
    .eq("seat_id", seat.id)
    .eq("adapter", seat.adapter)
    .eq("attempts", candidate.attempts || 0);
  if (candidate.status === "processing") {
    // استرداد عالق فقط: ما زال processing ولم يتحدث منذ أكثر من
    // ١٠ دقائق، وبنفس عدد المحاولات الذي قرأناه، فلا يسرق عامل
    // تسليم عامل آخر حي ولا يضاعف الرد.
    query = query.eq("status", "processing").lt("updated_at", staleBeforeIso);
  } else {
    query = query.in("status", ["pending", "failed"]);
  }
  const { data, error } = await query.select();
  if (error) throw error;
  return data && data.length ? data[0] : null;
}

const MEMORY_KINDS = ["decision", "fact", "open_question"];
const MAX_MEMORY_ITEMS = 5;
const MAX_MEMORY_BODY_CHARS = 1000;
const CLAIM_MEMORY_LIMIT = 30;

// تطبيع عربي خفيف لمقارنة التكرار فقط (لا يغيّر النص المحفوظ):
// مسافات موحدة، بلا تشكيل أو تطويل، وهمزات/تاء مربوطة/ألف مقصورة موحدة.
export function normalizeMemoryBody(body: unknown): string {
  return String(body || "")
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[إأآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!؟?،,؛;:]+$/g, "")
    .trim();
}

// ذاكرة الغرفة المعتمدة وحدها تدخل سياق الصحيان؛ المقترح والمرفوض
// لا يصلان أي عضو. غياب الجدول (قبل SQL) أو أي خطأ قراءة يعني قائمة
// فارغة وحجزًا ناجحًا، لا تسليمًا فاشلًا بسبب ذاكرة لم تُبنَ بعد.
async function fetchApprovedRoomMemory(admin: any, projectId: string) {
  try {
    const { data, error } = await admin
      .from("room_memory")
      .select("id,kind,body,source_message_id,proposed_by,created_at")
      .eq("project_id", projectId)
      .eq("status", "approved")
      .order("created_at", { ascending: false })
      .limit(CLAIM_MEMORY_LIMIT);
    if (error || !Array.isArray(data)) return [];
    return data.slice().reverse();
  } catch {
    return [];
  }
}

const MAX_REPORT_HOURS = 720;
const REPORT_MESSAGE_CAP = 300;

// أول سطر آلي من زر طلب التقرير. أي انحراف عن الصيغة أو مدة خارج
// الحد يرجع null فيمشي الحجز عاديًا كأي رسالة، بلا كسر ولا تخمين.
export function parseReportRequest(body: unknown) {
  const firstLine = String(body || "").split("\n")[0].trim();
  const match = firstLine.match(
    /^\[طلب تقرير\]\s+hours=([0-9]+(?:\.[0-9]+)?)\s+scope=(room|all)$/);
  if (!match) return null;
  const hours = Number(match[1]);
  if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_REPORT_HOURS) return null;
  return { hours, scope: match[2] };
}

async function fetchReportMessages(admin: any, message: any, report: any, now: Date) {
  const meta: any = {
    hours: report.hours,
    scope: report.scope,
    count: 0,
    truncated: false,
  };
  try {
    const sinceIso = new Date(now.getTime() - report.hours * 3600 * 1000).toISOString();
    let query = admin.from("messages").select("*")
      .gte("created_at", sinceIso);
    if (report.scope === "room") query = query.eq("project_id", message.project_id);
    const { data, error } = await query
      .order("created_at", { ascending: false })
      .limit(REPORT_MESSAGE_CAP + 2);
    if (error) throw error;
    let rows = (data || []).filter((row: any) => row.id !== message.id);
    if (rows.length > REPORT_MESSAGE_CAP) {
      meta.truncated = true;
      rows = rows.slice(0, REPORT_MESSAGE_CAP);
    }
    rows = rows.slice().reverse();
    if (report.scope === "all") {
      const { data: rooms } = await admin.from("projects").select("id,name");
      const names: Record<string, string> = {};
      (rooms || []).forEach((room: any) => { names[room.id] = room.name; });
      rows = rows.map((row: any) => ({
        ...row,
        room_name: names[row.project_id] || row.project_id,
      }));
    }
    meta.count = rows.length;
    return { report_messages: rows, report_meta: meta };
  } catch {
    // فشل جلب التقرير لا يُفشل الحجز: العامل يرى علم الخطأ ويقول
    // لAli صراحة بدل كتابة تقرير من فراغ.
    meta.error = "report_fetch_failed";
    return { report_messages: [], report_meta: meta };
  }
}

async function claimContext(
  admin: any,
  seat: any,
  delivery: any,
  secrets: string[],
  now: Date = new Date(),
) {
  try {
    const { data: message, error: messageError } = await admin
      .from("messages").select("*").eq("id", delivery.message_id).single();
    if (messageError) throw messageError;

    const { data: room, error: roomError } = await admin
      .from("projects").select("*").eq("id", message.project_id).maybeSingle();
    if (roomError) throw roomError;

    const { data: recentRows, error: recentError } = await admin
      .from("messages").select("*").eq("project_id", message.project_id)
      .order("created_at", { ascending: false }).limit(9);
    if (recentError) throw recentError;

    const recentMessages = (recentRows || [])
      .filter((row: any) => row.id !== message.id)
      .slice(0, 8)
      .reverse();

    const roomMemory = await fetchApprovedRoomMemory(admin, message.project_id);
    const report = parseReportRequest(message.body);
    const reportPayload = report
      ? await fetchReportMessages(admin, message, report, now)
      : {};

    return jsonResponse({
      ok: true,
      delivery,
      message,
      room: room || null,
      recent_messages: recentMessages,
      room_memory: roomMemory,
      ...reportPayload,
    });
  } catch (err) {
    // الحجز نجح وقراءة السياق فشلت: علّم فاشلًا بسبب آمن بدل ترك
    // التسليم processing صامتًا، فيظهر الفشل ويُعاد ضمن سقف المحاولات.
    const safe = safeErrorMessage(err, secrets);
    await admin.from("message_deliveries")
      .update({ status: "failed", last_error: safe })
      .eq("id", delivery.id)
      .eq("seat_id", seat.id)
      .eq("adapter", seat.adapter)
      .eq("status", "processing");
    return jsonResponse(
      { ok: false, error: "claim_context_failed", detail: safe, delivery_id: delivery.id },
      500,
    );
  }
}

async function handleClaim(
  admin: any,
  seat: any,
  body: any,
  deps: any,
  secrets: string[],
): Promise<Response> {
  const now = nowDate(deps);
  const nowIso = now.toISOString();
  const staleBeforeIso = new Date(now.getTime() - STALE_PROCESSING_MS).toISOString();
  const deliveryId = String(body?.delivery_id || "").trim();

  if (deliveryId) {
    const candidate = await fetchDelivery(admin, seat, deliveryId);
    if (!candidate) return jsonResponse({ ok: false, error: "delivery_not_found" }, 404);
    if (candidate.status === "replied") {
      return jsonResponse({
        ok: true,
        already_replied: true,
        delivery_id: candidate.id,
        reply_message_id: candidate.reply_message_id || null,
      });
    }
    const claimable = candidate.status === "pending" || candidate.status === "failed" ||
      (candidate.status === "processing" &&
        String(candidate.updated_at || "") < staleBeforeIso);
    if (!claimable) {
      return jsonResponse({
        ok: false,
        error: candidate.status === "processing" ? "already_processing" : "not_claimable",
        delivery_id: candidate.id,
        status: candidate.status,
      }, 409);
    }
    if ((candidate.attempts || 0) >= MAX_ATTEMPTS) {
      await markExhausted(admin, seat, candidate, staleBeforeIso);
      return jsonResponse({
        ok: false,
        error: "attempts_exhausted",
        delivery_id: candidate.id,
      }, 409);
    }
    const claimed = await tryClaim(admin, seat, candidate, nowIso, staleBeforeIso);
    if (!claimed) {
      const current = await fetchDelivery(admin, seat, deliveryId);
      if (current?.status === "replied") {
        return jsonResponse({
          ok: true,
          already_replied: true,
          delivery_id: current.id,
          reply_message_id: current.reply_message_id || null,
        });
      }
      return jsonResponse({
        ok: false,
        error: "claim_conflict",
        delivery_id: deliveryId,
        status: current?.status || null,
      }, 409);
    }
    return claimContext(admin, seat, claimed, secrets, now);
  }

  const waitingQuery = await seatDeliveries(admin, seat, "*")
    .in("status", ["pending", "failed"])
    .order("created_at", { ascending: true })
    .limit(20);
  if (waitingQuery.error) throw waitingQuery.error;

  const staleQuery = await seatDeliveries(admin, seat, "*")
    .eq("status", "processing")
    .lt("updated_at", staleBeforeIso)
    .order("created_at", { ascending: true })
    .limit(20);
  if (staleQuery.error) throw staleQuery.error;

  const candidates = [...(waitingQuery.data || []), ...(staleQuery.data || [])]
    .sort((a: any, b: any) =>
      String(a.created_at).localeCompare(String(b.created_at)) ||
      String(a.id).localeCompare(String(b.id)));

  for (const candidate of candidates) {
    if ((candidate.attempts || 0) >= MAX_ATTEMPTS) {
      // تسليم مستنفد لا يسد الطابور: يُعلَّم فاشلًا ظاهرًا ونكمل
      // إلى الأقدم التالي القابل للمحاولة.
      await markExhausted(admin, seat, candidate, staleBeforeIso);
      continue;
    }
    const claimed = await tryClaim(admin, seat, candidate, nowIso, staleBeforeIso);
    if (claimed) return claimContext(admin, seat, claimed, secrets, now);
    // عامل آخر سبقنا لهذا الصف؛ جرّب التالي بدل إعلان فراغ كاذب.
  }

  return jsonResponse({ ok: true, empty: true });
}

async function finalizeReply(admin: any, seat: any, delivery: any, replyMessageId: string) {
  const { data, error } = await admin.from("message_deliveries")
    .update({
      status: "replied",
      replied_at: new Date().toISOString(),
      reply_message_id: replyMessageId,
      last_error: "",
    })
    .eq("id", delivery.id)
    .eq("seat_id", seat.id)
    .eq("adapter", seat.adapter)
    .eq("status", "processing")
    .select();
  if (error) throw error;
  return data && data.length ? data[0] : null;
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

async function handleReply(
  admin: any,
  seat: any,
  body: any,
  secrets: string[],
  env: any = {},
  fetchFn: any = null,
): Promise<Response> {
  const deliveryId = String(body?.delivery_id || "").trim();
  const replyBody = typeof body?.body === "string" ? body.body.trim() : "";
  if (!deliveryId) return jsonResponse({ ok: false, error: "delivery_id_required" }, 400);
  if (!replyBody || replyBody.length > MAX_REPLY_CHARS) {
    return jsonResponse({
      ok: false,
      error: "invalid_reply_body",
      detail: `body must be 1..${MAX_REPLY_CHARS} characters after trimming`,
    }, 400);
  }

  const delivery = await fetchDelivery(admin, seat, deliveryId);
  if (!delivery) return jsonResponse({ ok: false, error: "delivery_not_found" }, 404);
  if (delivery.status === "replied") {
    return jsonResponse({
      ok: true,
      already_replied: true,
      delivery_id: delivery.id,
      reply_message_id: delivery.reply_message_id || null,
    });
  }
  if (delivery.status !== "processing") {
    return jsonResponse({
      ok: false,
      error: "delivery_not_claimed",
      delivery_id: delivery.id,
      status: delivery.status,
    }, 409);
  }

  // تعافٍ من فشل جزئي سابق: الرد أُدخل وسُجّل معرّفه على التسليم
  // لكن تعليم replied لم يكتمل. نكمل التعليم فقط، بلا رد ثانٍ.
  if (delivery.reply_message_id) {
    const finalized = await finalizeReply(admin, seat, delivery, delivery.reply_message_id);
    if (finalized) {
      return jsonResponse({
        ok: true,
        recovered: true,
        delivery_id: delivery.id,
        reply_message_id: delivery.reply_message_id,
      });
    }
    const current = await fetchDelivery(admin, seat, deliveryId);
    if (current?.status === "replied") {
      return jsonResponse({
        ok: true,
        already_replied: true,
        delivery_id: current.id,
        reply_message_id: current.reply_message_id || null,
      });
    }
    return jsonResponse({
      ok: false,
      error: "reply_finalize_conflict",
      delivery_id: deliveryId,
      reply_message_id: delivery.reply_message_id,
    }, 409);
  }

  const { data: message, error: messageError } = await admin
    .from("messages").select("*").eq("id", delivery.message_id).single();
  if (messageError) {
    return jsonResponse({
      ok: false,
      error: "original_message_unavailable",
      detail: safeErrorMessage(messageError, secrets),
      delivery_id: delivery.id,
    }, 500);
  }

  // تحليل المنشن يستبعد الكرسي الرادّ نفسه، فمنشن Instinct ١ لنفسه
  // @instinct1 أو Instinct ٢ لنفسه @instinct2 لا يصنع تسليمًا ذاتيًا،
  // بينما منشن أحدهما للآخر يوجَّه لكرسيه كالمعتاد.
  const parsedMentions = parseAgentMentions(replyBody, seat.id);
  const { data: reply, error: replyError } = await admin
    .from("messages")
    .insert({
      project_id: message.project_id,
      sender_type: "agent",
      sender_seat_id: seat.id,
      sender_name: seat.sender_name,
      body: replyBody,
      recipients: parsedMentions.recipients,
      mentions: parsedMentions.mentions,
      routing_status: seat.routing_label,
      agent_session_id: delivery.agent_session_id || null,
      agent_exchange: (delivery.exchange_no || 0) + 1,
    })
    .select().single();
  if (replyError) {
    // لم يُدخل رد مؤكد؛ يبقى التسليم processing ليُعاد أو يُعلَّم
    // فاشلًا بفعل fail، ولا ندّعي ردًا لم يحدث.
    return jsonResponse({
      ok: false,
      error: "reply_insert_failed",
      detail: safeErrorMessage(replyError, secrets),
      delivery_id: delivery.id,
    }, 500);
  }

  try {
    const finalized = await finalizeReply(admin, seat, delivery, reply.id);
    if (finalized) {
      // منشن أي كرسي يخدمه الجسر لـGemini يصحّيه من الخادم مباشرة،
      // لا انتظار لمتصفح Ali، سواء كان الرادّ Muse أو أي Instinct.
      const parsed = parsedMentions;
      if (parsed.recipients.includes("gemini") && env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
        try {
          const doFetch = fetchFn || fetch;
          await doFetch(env.SUPABASE_URL.replace(/\/$/, "") + "/functions/v1/dispatch-gemini", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY,
              apikey: env.SUPABASE_SERVICE_ROLE_KEY,
            },
            body: JSON.stringify({ message_id: reply.id }),
          });
        } catch (err) {
          // التسليم pending باقٍ في الطابور ويُسترد، فلا ندّعي تنبيهًا لم يحدث.
        }
      }
      return jsonResponse({
        ok: true,
        delivery_id: delivery.id,
        reply_message_id: reply.id,
      });
    }
  } catch (err) {
    // الرد موجود في الغرفة وتعليم التسليم فشل. نسجل معرّف الرد
    // وحده على التسليم ما دام processing، فإعادة نداء reply
    // تكمل التعليم من مسار التعافي أعلاه بدل إدخال رد مكرر.
    const safe = safeErrorMessage(err, secrets);
    const marker = await admin.from("message_deliveries")
      .update({ reply_message_id: reply.id, last_error: safe })
      .eq("id", delivery.id)
      .eq("seat_id", seat.id)
      .eq("adapter", seat.adapter)
      .eq("status", "processing")
      .select();
    return jsonResponse({
      ok: false,
      error: "reply_recorded_delivery_update_failed",
      detail: safe,
      delivery_id: delivery.id,
      reply_message_id: reply.id,
      retry_reply_to_finalize: !marker.error && !!(marker.data && marker.data.length),
    }, 500);
  }

  // التعليم لم يطابق صفًا: عامل آخر غيّر الحالة أثناء الإدخال.
  const current = await fetchDelivery(admin, seat, deliveryId);
  if (current?.status === "replied" && current.reply_message_id !== reply.id) {
    // ردنا صار يتيمًا مكررًا؛ نحذفه إن أمكن ونرجع الرد المعتمد.
    await admin.from("messages").delete().eq("id", reply.id);
    return jsonResponse({
      ok: true,
      already_replied: true,
      delivery_id: current.id,
      reply_message_id: current.reply_message_id || null,
    });
  }
  const marker = await admin.from("message_deliveries")
    .update({ reply_message_id: reply.id })
    .eq("id", delivery.id)
    .eq("seat_id", seat.id)
    .eq("adapter", seat.adapter)
    .eq("status", "processing")
    .select();
  return jsonResponse({
    ok: false,
    error: "reply_recorded_delivery_update_failed",
    delivery_id: delivery.id,
    reply_message_id: reply.id,
    retry_reply_to_finalize: !marker.error && !!(marker.data && marker.data.length),
  }, 500);
}

async function handleFail(
  admin: any,
  seat: any,
  body: any,
  secrets: string[],
): Promise<Response> {
  const deliveryId = String(body?.delivery_id || "").trim();
  if (!deliveryId) return jsonResponse({ ok: false, error: "delivery_id_required" }, 400);
  const safe = safeErrorMessage(body?.error || "bridge_failed", secrets);

  const delivery = await fetchDelivery(admin, seat, deliveryId);
  if (!delivery) return jsonResponse({ ok: false, error: "delivery_not_found" }, 404);
  if (delivery.status === "replied") {
    return jsonResponse({
      ok: true,
      already_replied: true,
      delivery_id: delivery.id,
      reply_message_id: delivery.reply_message_id || null,
    });
  }
  if (delivery.status === "failed") {
    return jsonResponse({
      ok: true,
      already_failed: true,
      delivery_id: delivery.id,
      last_error: delivery.last_error || "",
    });
  }
  if (delivery.status !== "pending" && delivery.status !== "processing") {
    return jsonResponse({
      ok: false,
      error: "not_failable",
      delivery_id: delivery.id,
      status: delivery.status,
    }, 409);
  }

  const { data, error } = await admin.from("message_deliveries")
    .update({ status: "failed", last_error: safe })
    .eq("id", delivery.id)
    .eq("seat_id", seat.id)
    .eq("adapter", seat.adapter)
    .in("status", ["pending", "processing"])
    .select();
  if (error) throw error;
  if (!data || !data.length) {
    const current = await fetchDelivery(admin, seat, deliveryId);
    if (current?.status === "replied") {
      return jsonResponse({
        ok: true,
        already_replied: true,
        delivery_id: current.id,
        reply_message_id: current.reply_message_id || null,
      });
    }
    return jsonResponse({
      ok: false,
      error: "fail_conflict",
      delivery_id: deliveryId,
      status: current?.status || null,
    }, 409);
  }
  return jsonResponse({
    ok: true,
    failed: true,
    delivery_id: delivery.id,
    last_error: safe,
  });
}

// اقتراح ذاكرة غرفة: عناصر proposed فقط، وAli يعتمد أو يرفض من
// الواجهة. الدفعة كلها تُرفض إن فسد عنصر واحد (نوع/نص)، حتى لا
// يدخل نصف اقتراح بصمت؛ المكرر وحده يُتخطى ويُحسب.
async function handleMemoryPropose(
  admin: any,
  seat: any,
  body: any,
  secrets: string[],
): Promise<Response> {
  const projectId = String(body?.project_id || "").trim();
  if (!projectId || projectId.length > 120) {
    return jsonResponse({ ok: false, error: "project_id_required" }, 400);
  }
  const items = body?.items;
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_MEMORY_ITEMS) {
    return jsonResponse({
      ok: false,
      error: "invalid_items",
      detail: `items must be an array of 1..${MAX_MEMORY_ITEMS}`,
    }, 400);
  }
  const cleaned: any[] = [];
  for (let i = 0; i < items.length; i++) {
    const kind = String(items[i]?.kind || "").trim();
    const text = typeof items[i]?.body === "string" ? items[i].body.trim() : "";
    if (!MEMORY_KINDS.includes(kind) || !text || text.length > MAX_MEMORY_BODY_CHARS) {
      return jsonResponse({
        ok: false,
        error: "invalid_memory_item",
        detail: `items[${i}]: kind must be decision|fact|open_question and body 1..${MAX_MEMORY_BODY_CHARS} characters`,
      }, 400);
    }
    const sourceRaw = String(items[i]?.source_message_id || "").trim();
    cleaned.push({
      kind,
      body: text,
      // مصدر بصيغة غير UUID يُسقط وحده ولا يُفشل الاقتراح كله؛
      // العنصر يبقى مقترحًا بلا مصدر وAli يراه كذلك في الواجهة.
      source_message_id: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
        .test(sourceRaw) ? sourceRaw : null,
    });
  }

  let existing: any[];
  try {
    const { data, error } = await admin
      .from("room_memory")
      .select("body,status")
      .eq("project_id", projectId)
      .in("status", ["proposed", "approved"])
      .order("created_at", { ascending: false })
      .limit(200);
    if (error) throw error;
    existing = data || [];
  } catch (err) {
    // غالبًا الجدول لم يُنشأ بعد (SQL لم يُشغَّل): خطأ صريح لا اقتراح
    // وهمي، وبقية أفعال الجسر لا تتأثر.
    return jsonResponse({
      ok: false,
      error: "room_memory_unavailable",
      detail: safeErrorMessage(err, secrets),
    }, 503);
  }

  const seen = new Set(existing.map((row: any) => normalizeMemoryBody(row.body)));
  let inserted = 0;
  let skipped = 0;
  for (const item of cleaned) {
    const key = normalizeMemoryBody(item.body);
    if (seen.has(key)) {
      skipped++;
      continue;
    }
    seen.add(key);
    const { error } = await admin.from("room_memory").insert({
      project_id: projectId,
      kind: item.kind,
      body: item.body,
      source_message_id: item.source_message_id,
      status: "proposed",
      proposed_by: seat.id,
    }).select();
    if (error) {
      return jsonResponse({
        ok: false,
        error: "memory_propose_failed",
        detail: safeErrorMessage(error, secrets),
        inserted,
        skipped,
      }, 500);
    }
    inserted++;
  }
  return jsonResponse({ ok: true, project_id: projectId, inserted, skipped });
}


const TASK_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TASK_RPC_ERROR_STATUS: Record<string, number> = {
  task_not_found: 404,
  seat_not_found: 404,
  invalid_scope_kind: 400,
  invalid_workspace_access: 400,
  workspace_path_required: 400,
  workspace_access_required: 400,
  internal_scope_has_execution: 400,
  expected_result_required: 400,
  execution_scope_required: 400,
  artifact_version_required: 400,
  invalid_review_decision: 400,
  task_not_approved: 409,
  task_already_claimed: 409,
  task_assigned_to_other: 409,
  task_closed: 409,
  reviewer_is_executor: 409,
  reviewer_mismatch: 409,
  claim_version_mismatch: 409,
  claim_lease_expired: 409,
  artifact_missing: 409,
  review_artifact_version_mismatch: 409,
};

function parseTaskRpcError(err: any, secrets: string[]) {
  const raw = String(err?.message || err?.details || err || "");
  if (/claim_hq_task|submit_hq_task_artifact|review_hq_task|PGRST202|does not exist|schema cache/i.test(raw)) {
    return {
      status: 503,
      errorCode: "task_approvals_migration_required",
      body: {
        ok: false,
        error: "task_approvals_migration_required",
        detail: "Apply supabase/task-approvals.sql before task claim/submit/review; no task state was changed by the bridge.",
      },
    };
  }
  const code = Object.keys(TASK_RPC_ERROR_STATUS)
    .find((candidate) => raw.includes(candidate));
  if (code) {
    return {
      status: TASK_RPC_ERROR_STATUS[code],
      errorCode: code,
      body: { ok: false, error: code },
    };
  }
  return {
    status: 500,
    errorCode: "task_rpc_failed",
    body: {
      ok: false,
      error: "task_rpc_failed",
      detail: safeErrorMessage(err, secrets),
    },
  };
}

function evidenceSummary(attempt: any, outcome: string, errorCode: string): string {
  const actionLabel = attempt.action === "claim" ? "استلام مهمة"
    : attempt.action === "submit" ? "تسليم نتيجة مهمة"
    : "مراجعة مهمة";
  if (outcome === "rejected") {
    return `${actionLabel} رُفضت بالكود ${errorCode}.`;
  }
  if (attempt.action === "claim") {
    return `${actionLabel} نجحت بقفل lease ${attempt.leaseSeconds || 3600} ثانية.`;
  }
  if (attempt.action === "submit") {
    return `${actionLabel} نجحت بمرجع ونسخة artifact المسجلين في الحدث.`;
  }
  return `${actionLabel} نجحت بقرار ${attempt.decision || "غير مذكور"} على مرجع ونسخة artifact المسجلين في الحدث.`;
}

// نداء منفصل بعد نتيجة RPC الأصلية: نجاح العملية أو رفضها لا
// يتراجع إن فشلت كتابة الدليل، لكن الفشل يظهر تحذيرًا صريحًا ولا
// يُدّعى أن الحدث سُجل. لا نمرر result_summary أو note أو أي سر.
async function recordTaskEvidence(
  admin: any,
  seat: any,
  attempt: any,
  outcome: string,
  errorCode: string,
  task: any,
  secrets: string[],
) {
  const attemptedTaskId = String(attempt.taskId || "").trim().slice(0, 120) ||
    "missing-task-id";
  if (!admin || typeof admin.rpc !== "function") {
    return {
      evidence_logged: false,
      evidence_warning: "evidence_log_failed",
      evidence_error: "record_hq_task_evidence RPC unavailable",
    };
  }
  try {
    const { data, error } = await admin.rpc("record_hq_task_evidence", {
      p_attempted_task_id: attemptedTaskId,
      p_actor_seat_id: seat.id,
      p_action: attempt.action,
      p_outcome: outcome,
      p_error_code: outcome === "success" ? "" : errorCode,
      p_decision: attempt.decision || "",
      p_claim_version: attempt.claimVersion == null
        ? (task?.claim_version ?? null) : attempt.claimVersion,
      p_artifact_ref: String(attempt.artifactRef || task?.artifact_ref || "")
        .trim().slice(0, 1000),
      p_artifact_version: String(
        attempt.artifactVersion || task?.artifact_version || "",
      ).trim().slice(0, 500),
      p_summary: evidenceSummary(attempt, outcome, errorCode).slice(0, 500),
    });
    if (error) throw error;
    const event = Array.isArray(data) ? data[0] : data;
    if (!event) throw new Error("record_hq_task_evidence returned no row");
    return {
      evidence_logged: true,
      evidence_event: {
        id: event.id,
        occurred_at: event.occurred_at,
        action: event.action,
        outcome: event.outcome,
        error_code: event.error_code || "",
      },
    };
  } catch (err) {
    return {
      evidence_logged: false,
      evidence_warning: "evidence_log_failed",
      evidence_error: safeErrorMessage(err, secrets),
    };
  }
}

async function taskAttemptResponse(
  admin: any,
  seat: any,
  attempt: any,
  status: number,
  body: any,
  outcome: string,
  errorCode: string,
  task: any,
  secrets: string[],
): Promise<Response> {
  const evidence = await recordTaskEvidence(
    admin, seat, attempt, outcome, errorCode, task, secrets);
  return jsonResponse({ ...body, ...evidence }, status);
}

async function callTaskRpc(
  admin: any,
  seat: any,
  rpcName: string,
  args: any,
  secrets: string[],
  attempt: any,
): Promise<Response> {
  if (!admin || typeof admin.rpc !== "function") {
    return taskAttemptResponse(admin, seat, attempt, 503, {
      ok: false,
      error: "task_approvals_migration_required",
      detail: "Task approval RPCs are unavailable; no task state was changed by the bridge.",
    }, "rejected", "task_approvals_migration_required", null, secrets);
  }
  const { data, error } = await admin.rpc(rpcName, args);
  if (error) {
    const parsed = parseTaskRpcError(error, secrets);
    return taskAttemptResponse(
      admin, seat, attempt, parsed.status, parsed.body,
      "rejected", parsed.errorCode, null, secrets);
  }
  const task = Array.isArray(data) ? data[0] : data;
  if (!task) {
    return taskAttemptResponse(admin, seat, attempt, 500, {
      ok: false, error: "task_rpc_empty_result",
    }, "rejected", "task_rpc_empty_result", null, secrets);
  }
  return taskAttemptResponse(admin, seat, attempt, 200, {
    ok: true,
    seat_id: seat.id,
    task,
    approval_gate: {
      scope_kind: task.scope_kind,
      scope_version: task.scope_version,
      approval_status: task.approval_status,
      approved_scope_version: task.approved_scope_version,
      workspace_path: task.workspace_path,
      workspace_access: task.workspace_access,
      scope_files: task.scope_files,
      external_actions: task.external_actions,
      expected_result: task.expected_result,
      reviewer_seat_id: task.reviewer_seat_id,
      claim_version: task.claim_version,
      claim_expires_at: task.claim_expires_at,
      artifact_ref: task.artifact_ref,
      artifact_version: task.artifact_version,
      review_status: task.review_status,
      rule: "Approved scope version only. Any new folder, wider scope, or extra external step stops execution and needs a new Ali approval; no allow-always.",
    },
  }, "success", "", task, secrets);
}

function validTaskId(body: any): string {
  const taskId = String(body?.task_id || "").trim();
  return TASK_UUID_RE.test(taskId) ? taskId : "";
}

function rawTaskId(body: any): string {
  return String(body?.task_id || "").trim().slice(0, 120);
}

async function handleTaskClaim(
  admin: any,
  seat: any,
  body: any,
  secrets: string[],
): Promise<Response> {
  const taskId = validTaskId(body);
  const leaseRaw = Number(body?.lease_seconds);
  const leaseSeconds = Number.isFinite(leaseRaw)
    ? Math.max(60, Math.min(86400, Math.floor(leaseRaw))) : 3600;
  const attempt = {
    action: "claim", taskId: rawTaskId(body), leaseSeconds,
  };
  if (!taskId) {
    return taskAttemptResponse(admin, seat, attempt, 400, {
      ok: false, error: "task_id_required",
    }, "rejected", "task_id_required", null, secrets);
  }
  // p_seat_id من الكرسي الذي طابق سره، لا من executor_seat_id أو
  // أي ادعاء آخر في جسم الطلب.
  return callTaskRpc(admin, seat, "claim_hq_task", {
    p_task_id: taskId,
    p_seat_id: seat.id,
    p_lease_seconds: leaseSeconds,
  }, secrets, attempt);
}

async function handleTaskSubmit(
  admin: any,
  seat: any,
  body: any,
  secrets: string[],
): Promise<Response> {
  const taskId = validTaskId(body);
  const claimVersion = Number(body?.claim_version);
  const artifactRef = typeof body?.artifact_ref === "string" ? body.artifact_ref.trim() : "";
  const artifactVersion = typeof body?.artifact_version === "string"
    ? body.artifact_version.trim() : "";
  const resultSummary = typeof body?.result_summary === "string"
    ? body.result_summary.trim() : "";
  const attempt = {
    action: "submit",
    taskId: rawTaskId(body),
    claimVersion: Number.isSafeInteger(claimVersion) && claimVersion >= 0
      ? claimVersion : null,
    artifactRef: artifactRef.slice(0, 1000),
    artifactVersion: artifactVersion.slice(0, 500),
  };
  if (!taskId) {
    return taskAttemptResponse(admin, seat, attempt, 400, {
      ok: false, error: "task_id_required",
    }, "rejected", "task_id_required", null, secrets);
  }
  if (!Number.isSafeInteger(claimVersion) || claimVersion < 1 ||
      !artifactRef || artifactRef.length > 1000 ||
      !artifactVersion || artifactVersion.length > 500 ||
      resultSummary.length > 4000) {
    return taskAttemptResponse(admin, seat, attempt, 400, {
      ok: false,
      error: "invalid_artifact_submission",
      detail: "claim_version, artifact_ref (1..1000), artifact_version (1..500), and result_summary (<=4000) are required in range.",
    }, "rejected", "invalid_artifact_submission", null, secrets);
  }
  return callTaskRpc(admin, seat, "submit_hq_task_artifact", {
    p_task_id: taskId,
    p_seat_id: seat.id,
    p_claim_version: claimVersion,
    p_artifact_ref: artifactRef,
    p_artifact_version: artifactVersion,
    p_result_summary: resultSummary,
  }, secrets, attempt);
}

async function handleTaskReview(
  admin: any,
  seat: any,
  body: any,
  secrets: string[],
): Promise<Response> {
  const taskId = validTaskId(body);
  const decision = String(body?.decision || "").trim();
  const artifactRef = typeof body?.artifact_ref === "string" ? body.artifact_ref.trim() : "";
  const artifactVersion = typeof body?.artifact_version === "string"
    ? body.artifact_version.trim() : "";
  const note = typeof body?.note === "string" ? body.note.trim() : "";
  const attempt = {
    action: "review",
    taskId: rawTaskId(body),
    decision: ["go", "no_go"].includes(decision) ? decision : "",
    artifactRef: artifactRef.slice(0, 1000),
    artifactVersion: artifactVersion.slice(0, 500),
  };
  if (!taskId) {
    return taskAttemptResponse(admin, seat, attempt, 400, {
      ok: false, error: "task_id_required",
    }, "rejected", "task_id_required", null, secrets);
  }
  if (!["go", "no_go"].includes(decision) ||
      !artifactRef || artifactRef.length > 1000 ||
      !artifactVersion || artifactVersion.length > 500 ||
      note.length > 2000) {
    return taskAttemptResponse(admin, seat, attempt, 400, {
      ok: false,
      error: "invalid_task_review",
      detail: "decision must be go|no_go and artifact_ref/artifact_version must name the exact submitted version.",
    }, "rejected", "invalid_task_review", null, secrets);
  }
  // المراجع هو كرسي السر المطابق؛ reviewer_seat_id في الجسم لا يُقرأ.
  return callTaskRpc(admin, seat, "review_hq_task", {
    p_task_id: taskId,
    p_reviewer_seat_id: seat.id,
    p_decision: decision,
    p_artifact_ref: artifactRef,
    p_artifact_version: artifactVersion,
    p_note: note,
  }, secrets, attempt);
}

export async function handleRequest(req: Request, deps: any = {}): Promise<Response> {
  if (req.method === "OPTIONS") return jsonResponse({ ok: true });
  if (req.method !== "GET" && req.method !== "POST") {
    return jsonResponse({ ok: false, error: "method_not_allowed" }, 405);
  }

  const env = readEnv(deps);
  const secrets = [env.MUSE_BRIDGE_SECRET, env.ANTIGRAVITY_BRIDGE_SECRET,
    env.SUPABASE_SERVICE_ROLE_KEY];
  const createClient = deps.createClient || defaultCreateClient;

  let body: any = {};
  if (req.method === "POST") {
    const text = await req.text();
    if (text.trim()) {
      try {
        body = JSON.parse(text);
      } catch {
        return jsonResponse({ ok: false, error: "invalid_json" }, 400);
      }
    }
  }
  const action = req.method === "GET" ? "status" : String(body?.action || "").trim();

  if (action === "status") {
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
      return jsonResponse({
        ok: false,
        configured: !!env.MUSE_BRIDGE_SECRET,
        error: "server_not_configured",
      }, 503);
    }
    try {
      const admin = await createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
      return await handleStatus(admin, !!env.MUSE_BRIDGE_SECRET,
        !!env.ANTIGRAVITY_BRIDGE_SECRET);
    } catch (err) {
      return jsonResponse({
        ok: false,
        configured: !!env.MUSE_BRIDGE_SECRET,
        error: "status_failed",
        detail: safeErrorMessage(err, secrets),
      }, 500);
    }
  }

  if (action !== "claim" && action !== "reply" && action !== "fail" &&
      action !== "memory_propose" && action !== "task_claim" &&
      action !== "task_submit" && action !== "task_review") {
    return jsonResponse({
      ok: false,
      error: action ? "unknown_action" : "action_required",
    }, 400);
  }

  // كرسي مجهول يُرفض قبل السر وعميل قاعدة البيانات وأي قراءة أو
  // كتابة، فلا يتحرك أي تسليم بسبب seat_id غلط أو غير مدعوم.
  const seat = resolveSeat(body);
  if (!seat) {
    return jsonResponse({ ok: false, error: "unknown_seat" }, 400);
  }

  // من هنا كل فعل يقرأ محتوى أو يكتب، فسر كرسي الطلب نفسه شرط قبل
  // أي عميل قاعدة بيانات أو استعلام. غياب سر هذا الكرسي يعني جسره
  // غير مضبوط أصلًا، وسر كرسي آخر لا يفتحه أبدًا.
  const expectedSecret = env[seat.secret_env] || "";
  if (!expectedSecret) {
    return jsonResponse({ ok: false, error: "bridge_not_configured" }, 503);
  }
  const provided = req.headers.get("x-bridge-secret") ||
    req.headers.get("x-muse-bridge-secret") || "";
  if (!timingSafeEqual(provided, expectedSecret)) {
    return jsonResponse({ ok: false, error: "unauthorized" }, 401);
  }
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return jsonResponse({ ok: false, error: "server_not_configured" }, 503);
  }

  try {
    const admin = await createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
    if (action === "claim") return await handleClaim(admin, seat, body, deps, secrets);
    if (action === "reply") return await handleReply(admin, seat, body, secrets, env, deps.fetchFn || null);
    if (action === "memory_propose") return await handleMemoryPropose(admin, seat, body, secrets);
    if (action === "task_claim") return await handleTaskClaim(admin, seat, body, secrets);
    if (action === "task_submit") return await handleTaskSubmit(admin, seat, body, secrets);
    if (action === "task_review") return await handleTaskReview(admin, seat, body, secrets);
    return await handleFail(admin, seat, body, secrets);
  } catch (err) {
    return jsonResponse({
      ok: false,
      error: "bridge_failed",
      detail: safeErrorMessage(err, secrets),
    }, 500);
  }
}

// @ts-ignore: Deno.serve في بيئة Supabase فقط؛ الاختبارات المحلية تستورد المعالج
if (typeof Deno !== "undefined" && Deno.serve) {
  // @ts-ignore
  Deno.serve((req: Request) => handleRequest(req));
}
