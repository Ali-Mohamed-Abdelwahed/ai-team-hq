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
//   POST { action: "originate", room_id, body, idempotency_key?,
//          seat_id: "muse" }
//     بدء رسالة فريق من كرسي Muse نفسه، لا من حساب Ali ولا باسم
//     عضو آخر. لكرسي muse وحده؛ Instinct ١/٢ وAntigravity يُرفضون
//     403 حتى بسرهم الصحيح. المرسل يثبته الجسر agent/muse/Muse،
//     وأي حقول sender/recipients/mentions/session/exchange من
//     العميل تُرفض. المنشن بنفس parseAgentMentions في reply مع
//     استبعاد Muse، والتسليمات من trigger الحالي وحده (غير
//     المتصل unconnected بصدق)، وGemini يُنبَّه خادميًا إن ذُكر.
//     لا بطاقة مهمة ولا اعتماد Ali ولا فعل خارجي في هذا المسار.
//     idempotency_key UUID اختياري يصبح معرّف الرسالة نفسه، فإعادة
//     المحاولة بالمفتاح والنص والغرفة أنفسهم ترجع الرسالة القائمة
//     بلا نسخة ثانية، واختلاف المحتوى بالمفتاح نفسه 409. حد طول
//     ٨٠٠٠ حرف وحد معدل ٥ رسائل بدء في الدقيقة من سجل messages
//     نفسه بلا جدول جديد؛ الفحص والإدخال ليسا معاملة واحدة، فقد
//     تتجاوز نداءات متزامنة الحد قليلًا، لكن مفتاح التكرار ذري
//     بقيد المعرّف الأساسي. رسالة البدء بمنشن تُحسب تبادلًا في
//     جلسة الأعضاء: تنضم للجلسة النشطة بعدّها الحالي أو تبدأ
//     جلسة بعدّ ١، ويُرفض البدء إن كان سيبلغ ١٢ لأن trigger
//     عندها ينهي الجلسة ولا يولّد تسليمات. بلا منشن هي إعلان
//     في الغرفة فقط ولا تفتح جلسة ولا تسليمات.
//
// بوابة اعتماد المهمة الواحدة (supabase/task-approvals.sql):
//   POST { action: "task_claim", task_id, lease_seconds?, seat_id? }
//   POST { action: "task_submit", task_id, claim_version,
//          artifact_ref, artifact_version, artifact_digest,
//          artifact_manifest?, result_summary?, seat_id? }
//   POST { action: "review_package_generate", task_id,
//          packet_text | packet, seat_id? }
//   POST { action: "task_review", task_id, decision: "go"|"no_go",
//          artifact_ref, artifact_version, artifact_digest,
//          package_id, package_digest, packet_text?, note?, seat_id? }
// artifact_digest بصمة sha256 لمحتوى فعلي أو manifest قانوني
// (مفاتيح مرتبة، UTF-8، سطور LF)؛ إن أُرسل artifact_manifest
// أعاد الجسر حساب بصمته ورفض اختلافها artifact_digest_mismatch.
// Antigravity بصمة manifestه في artifact_version أصلًا فتُعتمد
// بصمةً إن غاب الحقل. توليد الحزمة يسجل حدث
// review_package_generated خادميًا ويرجع package_id وبصمة النص
// القانوني وترويسة تسجيل خارج النص؛ منفذ النتيجة لا يولدها.
// المراجعة تردد بصمة المحتوى والحزمة حرفيًا: غير المسجلة
// review_package_not_registered، والمعدلة بعد التوليد (بصمة
// packet_text المعاد حسابها أو package_digest مختلف عن الحدث)
// review_package_digest_mismatch، والسابقة لإعادة تسليم/نطاق
// review_package_stale. نسخة قديمة بلا بصمة لا تُغلق: إعادة
// تسليم نفس المرجع/النسخة مع البصمة هي مسار التوافق الوحيد.
// seat المنفذ/المراجع هو الكرسي الذي طابق سره الطلب، لا أي حقل
// executor/reviewer يدعيه العميل. RPCs ذرية بقفل صف في Postgres:
// لا استلام لمهمة تنفيذ قبل اعتماد Ali لنسخة نطاقها الحالية، لا
// منفذان مع lease سارٍ، لا مراجعة ذاتية، ولا GO لنسخة قديمة.
// الجسر لا ينفذ أي فعل خارجي بنفسه؛ الاعتماد سجل وبوابة فقط.
//
// منفذ Antigravity لبطاقات المهام (antigravity-task-executor.sql):
//   POST { action: "task_next", limit?, seat_id: "antigravity" }
//   POST { action: "task_preflight_reject", task_id, scope_version,
//          error_code, seat_id: "antigravity" }
//   POST { action: "task_execution_blocked", task_id, claim_version,
//          error_code, artifact_ref?, artifact_version?,
//          seat_id: "antigravity" }
// task_next اكتشاف بلا حجز لمهام مسندة إلى Antigravity ومعتمدة
// لنسختها الحالية فقط. استلام Antigravity لا يمر بالمسار العام؛
// task_claim منه يشترط antigravity_preflight بتوقع نسخة النطاق
// والفولدر والوصول وscope_files، وينادي RPC متخصصًا يقارنها داخل
// قفل الصف ويرفض أي فعل خارجي أو مراجع غائب/ذاتي. تسليمه يشترط
// artifact_ref مربوطًا بالمهمة ونسخة النطاق والقفل وartifact_version
// بصمة sha256 لبيان ملفات. الحجب المحلي قبل الاستلام أو أثناء
// التنفيذ يُسجل دليل رفض claim/submit بلا تغيير حالة المهمة، حتى
// لا يختفي سبب عدم التنفيذ أو انتهاك النطاق. كل هذه الأفعال بسر
// Antigravity المنفصل وحده؛ سر عائلة Muse/Instinct لا يفتحها.
// اقتراح مهمة من العضو (supabase/task-proposals.sql):
//   POST { action: "proposal_create", client_request_id, proposal, seat_id? }
//   POST { action: "proposal_update", proposal_id, expected_version,
//          expected_hash, proposal, seat_id? }
//   POST { action: "proposal_list", status?, project_id?, limit?, seat_id? }
//   POST { action: "proposal_review", proposal_id, decision:
//          "pass"|"changes"|"reject", expected_version, expected_hash,
//          checklist: [{key,verdict,note} ×15], note, seat_id? }
// تحقق آلي صارم أولًا، ثم مراجعة الرئيس Muse أو نائب مستقل إن كان
// المقترح Muse/تعارض الرئيس، مربوطة بالنسخة وبصمة المحتوى. بعد
// التمرير فقط يظهر عند Ali؛ اعتماده يحوّله ذريًا لمهمة واحدة.
//
// توزيع مهام الرئيس (supabase/president-task-distribution.sql):
//   POST { action: "distribute_internal", client_request_id, task,
//          seat_id: "muse" }
//   POST { action: "distribute_execution_proposal",
//          client_request_id, task, seat_id: "muse" }
//   POST { action: "distribute_update_scope", task_id,
//          expected_scope_version, task, seat_id: "muse" }
//   POST { action: "distribute_reassign", task_id,
//          expected_scope_version, executor_seat_id,
//          reviewer_seat_id, reason, seat_id: "muse" }
//   POST { action: "distribute_cancel", task_id,
//          expected_scope_version, reason, seat_id: "muse" }
// الداخلية الآمنة وحدها توزع مباشرة من Muse لعضو متصل ومراجع
// مستقل وتظهر distributed_by=muse مع تنبيه رسالة Muse للمنفذ
// والمراجع. التنفيذية اقتراح حالي ببوابة نائب مستقل ثم اعتماد Ali
// وحده، غير قابلة للاستلام قبلها وMuse لا يعتمدها. تعديل النطاق
// يرفع scope_version ويبطل GO/الاعتماد ويوقف claim؛ إعادة الإسناد
// والإلغاء قبل الاستلام فقط وبأدلة، ولا حذف تاريخ بعد الاستلام.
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
// ذاكرة الغرفة الموثقة: حمولة claim تحمل room_memory (البنود المختارة
// داخل حد القناة، مقصوصة بعلامة عند اللزوم) وroom_memory_context
// (النص الجاهز للإدخال + حد الحروف/الرموز التقريبي وما حُذف أو قُص).
// الحدود: Muse وAntigravity ٦٠٠٠ حرف، وInstinct ١ و٢ ٤٥٠٠ حرف
// للإيميل، شاملة الترويسة وإعلان الحذف/القص. الأولوية قرار ثم حقيقة
// ثم سؤال مفتوح غير محسوم، ولا مقترح غير معتمد يدخل. لا ملخص تلقائي
// ولا كتابة ذاكرة في مسار القراءة. قبل أن يشغّل Ali ملف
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
const MAX_ORIGINATE_CHARS = 8000;
const ORIGINATE_RATE_LIMIT = 5;
const ORIGINATE_RATE_WINDOW_MS = 60 * 1000;
const ORIGINATE_ROUTING_STATUS = "رسالة بدأها Muse عبر الجسر";
const AGENT_EXCHANGE_CAP = 12;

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
const CLAIM_MEMORY_FETCH_LIMIT = 200;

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
// لا يصلان أي عضو، والمحدد نفسه يتحقق من status=approved دفاعًا
// ثانيًا. نجلب حتى ٢٠٠ معتمد حتى لا تختفي قرارات أقدم خلف أحدث ٣٠،
// ثم حد القناة وحده يقرر ما يدخل ويعلن المحذوف/المقصوص. غياب الجدول
// (قبل SQL) أو أي خطأ قراءة يعني سياقًا فارغًا وحجزًا ناجحًا، لا
// تسليمًا فاشلًا بسبب ذاكرة لم تُبنَ بعد.
function memoryChannelForSeat(seat: any): string {
  if (seat?.id === "antigravity") return "antigravity";
  if (seat?.id === "instinct" || seat?.id === "instinct-2") return "instinct";
  return "muse";
}

async function fetchApprovedRoomMemory(admin: any, projectId: string, seat: any) {
  const channel = memoryChannelForSeat(seat);
  try {
    const { data, error } = await admin
      .from("room_memory")
      .select("id,kind,body,status,source_message_id,proposed_by,created_at")
      .eq("project_id", projectId)
      .eq("status", "approved")
      .order("created_at", { ascending: false })
      .limit(CLAIM_MEMORY_FETCH_LIMIT);
    if (error || !Array.isArray(data)) {
      return selectRoomMemoryContext([], { channel });
    }
    return selectRoomMemoryContext(data, { channel });
  } catch {
    return selectRoomMemoryContext([], { channel });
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

    const roomMemoryContext = await fetchApprovedRoomMemory(admin, message.project_id, seat);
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
      // توافق رجعي: room_memory هي البنود المختارة داخل الحد فقط،
      // وجسم المقصوص منها مقتطف موسوم truncated. النص السلطوي
      // للإدخال في البرومبت/الإيميل هو room_memory_context.text
      // لأنه يحمل إعلان الحد والحذف والقص والمصادر.
      room_memory: roomMemoryContext.items,
      room_memory_context: roomMemoryContext,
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
      await dispatchGeminiIfMentioned(
        env, fetchFn, reply.id, parsedMentions.recipients);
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

// تنبيه Gemini الخادمي المشترك بين reply وoriginate: التسليم نفسه
// يصنعه trigger قاعدة البيانات؛ هنا فقط استدعاء dispatch-gemini إن
// كان Gemini من المستلمين. النتيجة وصف صادق لحالة الاستدعاء، لا
// ادعاء أن Gemini رد؛ فشل الاستدعاء يترك التسليم pending في الطابور.
async function dispatchGeminiIfMentioned(
  env: any,
  fetchFn: any,
  messageId: string,
  recipients: string[],
): Promise<string> {
  if (!recipients.includes("gemini")) return "not_mentioned";
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return "not_configured";
  }
  try {
    const doFetch = fetchFn || fetch;
    const res = await doFetch(
      env.SUPABASE_URL.replace(/\/$/, "") + "/functions/v1/dispatch-gemini",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
          apikey: env.SUPABASE_SERVICE_ROLE_KEY,
        },
        body: JSON.stringify({ message_id: messageId }),
      },
    );
    if (res && typeof res.status === "number" && res.status >= 400) {
      return "failed";
    }
    return "requested";
  } catch (err) {
    return "failed";
  }
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ORIGINATE_FORBIDDEN_FIELDS = [
  "sender_type", "sender_seat_id", "sender_name", "recipients",
  "mentions", "agent_session_id", "agent_exchange", "routing_status",
];

async function originateDeliveries(admin: any, messageId: string) {
  const { data, error } = await admin.from("message_deliveries")
    .select("seat_id,status,adapter,exchange_no")
    .eq("message_id", messageId)
    .order("seat_id", { ascending: true });
  if (error) throw error;
  return data || [];
}

// بدء رسالة من Muse الرئيس. لا يقرأ تسليمًا ولا يحتاج واحدًا، لكنه
// ليس باب انتحال: الكرسي مثبت muse في المعالج والمرسل مثبت في
// الإدخال، والمستلمون من منشن النص وحده. لا يمس tasks ولا قرارات
// Ali ولا أي نظام خارجي؛ أقصى أثره رسالة وتسليمات أعضاء بالتريجر.
async function handleOriginate(
  admin: any,
  seat: any,
  body: any,
  secrets: string[],
  env: any = {},
  fetchFn: any = null,
  now: Date = new Date(),
): Promise<Response> {
  if (seat.id !== "muse") {
    return jsonResponse({
      ok: false,
      error: "originate_muse_only",
      detail: "Only the muse seat may originate a team message; other seats reply to deliveries addressed to them.",
    }, 403);
  }
  for (const field of ORIGINATE_FORBIDDEN_FIELDS) {
    if (body && Object.prototype.hasOwnProperty.call(body, field)) {
      return jsonResponse({
        ok: false,
        error: "originate_sender_fields_forbidden",
        detail: `Field ${field} is set by the bridge, not the caller.`,
      }, 400);
    }
  }
  const roomId = String(body?.room_id || "").trim();
  const projectId = String(body?.project_id || "").trim();
  if (roomId && projectId && roomId !== projectId) {
    return jsonResponse({ ok: false, error: "room_id_mismatch" }, 400);
  }
  const targetRoomId = roomId || projectId;
  if (!targetRoomId || targetRoomId.length > 120) {
    return jsonResponse({ ok: false, error: "room_id_required" }, 400);
  }
  const text = typeof body?.body === "string" ? body.body.trim() : "";
  if (!text || text.length > MAX_ORIGINATE_CHARS) {
    return jsonResponse({
      ok: false,
      error: "invalid_originate_body",
      detail: `body must be 1..${MAX_ORIGINATE_CHARS} characters after trimming`,
    }, 400);
  }
  const rawKey = body?.idempotency_key;
  const idempotencyKey = rawKey === undefined || rawKey === null ||
      String(rawKey).trim() === ""
    ? ""
    : String(rawKey).trim().toLowerCase();
  if (idempotencyKey && !UUID_RE.test(idempotencyKey)) {
    return jsonResponse({
      ok: false,
      error: "invalid_idempotency_key",
      detail: "idempotency_key must be a UUID; reuse the same key when retrying the same message.",
    }, 400);
  }

  const { data: room, error: roomError } = await admin.from("projects")
    .select("id").eq("id", targetRoomId).maybeSingle();
  if (roomError) {
    return jsonResponse({
      ok: false,
      error: "originate_room_lookup_failed",
      detail: safeErrorMessage(roomError, secrets),
    }, 500);
  }
  if (!room) {
    return jsonResponse({ ok: false, error: "room_not_found" }, 404);
  }

  const parsedMentions = parseAgentMentions(text, "muse");

  // إعادة محاولة بمفتاح معروف ترجع الرسالة القائمة قبل حد المعدل،
  // بشرط تطابق الغرفة والنص والمستلمين والمرسل؛ أي اختلاف بالمفتاح
  // نفسه تعارض صريح لا كتابة فوق رسالة قائمة ولا انتحال لها.
  if (idempotencyKey) {
    const { data: existing, error: existingError } = await admin
      .from("messages").select("*").eq("id", idempotencyKey).maybeSingle();
    if (existingError) {
      return jsonResponse({
        ok: false,
        error: "originate_idempotency_lookup_failed",
        detail: safeErrorMessage(existingError, secrets),
      }, 500);
    }
    if (existing) {
      const sameRecipients = JSON.stringify(existing.recipients || []) ===
        JSON.stringify(parsedMentions.recipients);
      if (existing.project_id !== targetRoomId ||
          existing.sender_type !== "agent" ||
          existing.sender_seat_id !== "muse" ||
          existing.routing_status !== ORIGINATE_ROUTING_STATUS ||
          existing.body !== text || !sameRecipients) {
        return jsonResponse({
          ok: false,
          error: "idempotency_conflict",
          detail: "idempotency_key already identifies a different message.",
        }, 409);
      }
      return jsonResponse({
        ok: true,
        already_originated: true,
        message_id: existing.id,
        room_id: existing.project_id,
        sender_seat_id: "muse",
        recipients: parsedMentions.recipients,
        mentions: parsedMentions.mentions,
        deliveries: await originateDeliveries(admin, existing.id),
        gemini_dispatch: "not_repeated",
      });
    }
  }

  // حد معدل من سجل الرسائل نفسه: رسائل البدء وحدها موسومة بحالة
  // التوجيه هذه، فلا جدول ولا SQL جديد. سباق نداءات متزامنة قد
  // يتجاوز الحد قليلًا لأن الفحص والإدخال ليسا معاملة واحدة.
  const windowStart = new Date(now.getTime() - ORIGINATE_RATE_WINDOW_MS)
    .toISOString();
  const recent = await admin.from("messages")
    .select("id", { count: "exact", head: true })
    .eq("sender_seat_id", "muse")
    .eq("routing_status", ORIGINATE_ROUTING_STATUS)
    .gte("created_at", windowStart);
  if (recent.error) {
    return jsonResponse({
      ok: false,
      error: "originate_rate_lookup_failed",
      detail: safeErrorMessage(recent.error, secrets),
    }, 500);
  }
  if ((recent.count || 0) >= ORIGINATE_RATE_LIMIT) {
    return jsonResponse({
      ok: false,
      error: "originate_rate_limited",
      detail: `At most ${ORIGINATE_RATE_LIMIT} originated messages per minute.`,
      retry_after_seconds: 60,
    }, 429);
  }

  // تفاعل سقف جلسة الأعضاء: بلا منشن إعلان فقط. بمنشن تنضم الرسالة
  // للجلسة النشطة في الغرفة بعدّها التالي، أو تبدأ جلسة بعدّ ١ عبر
  // trigger. بلوغ ١٢ هنا يعني أن trigger سينهي الجلسة بلا تسليمات،
  // فنرفض قبل الإدخال بدل رسالة تدعي تنبيهًا لم يحدث.
  let agentSessionId: string | null = null;
  let agentExchange = 0;
  if (parsedMentions.recipients.length) {
    const { data: session, error: sessionError } = await admin
      .from("agent_sessions")
      .select("id,status,exchange_count")
      .eq("project_id", targetRoomId)
      .eq("status", "active")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (sessionError) {
      return jsonResponse({
        ok: false,
        error: "originate_session_lookup_failed",
        detail: safeErrorMessage(sessionError, secrets),
      }, 500);
    }
    if (session) {
      agentSessionId = session.id;
      agentExchange = Math.max(0, Number(session.exchange_count) || 0) + 1;
      if (agentExchange >= AGENT_EXCHANGE_CAP) {
        return jsonResponse({
          ok: false,
          error: "originate_exchange_cap",
          detail: "The active agent session has reached the 12-reply cap; Ali must start a new exchange.",
        }, 409);
      }
    } else {
      agentExchange = 1;
    }
  }

  const insertRow: any = {
    project_id: targetRoomId,
    sender_type: "agent",
    sender_seat_id: "muse",
    sender_name: "Muse",
    body: text,
    recipients: parsedMentions.recipients,
    mentions: parsedMentions.mentions,
    routing_status: ORIGINATE_ROUTING_STATUS,
    agent_session_id: agentSessionId,
    agent_exchange: agentExchange,
  };
  if (idempotencyKey) insertRow.id = idempotencyKey;
  const { data: message, error: insertError } = await admin
    .from("messages").insert(insertRow).select().single();
  if (insertError) {
    // سباق إعادة محاولة بالمفتاح نفسه: قيد المعرّف الأساسي حسمه،
    // والرسالة الفائزة هي النتيجة إن طابقت الطلب.
    if (idempotencyKey) {
      const { data: raced } = await admin.from("messages")
        .select("*").eq("id", idempotencyKey).maybeSingle();
      if (raced && raced.project_id === targetRoomId &&
          raced.sender_type === "agent" &&
          raced.sender_seat_id === "muse" &&
          raced.routing_status === ORIGINATE_ROUTING_STATUS &&
          raced.body === text) {
        return jsonResponse({
          ok: true,
          already_originated: true,
          message_id: raced.id,
          room_id: raced.project_id,
          sender_seat_id: "muse",
          recipients: parsedMentions.recipients,
          mentions: parsedMentions.mentions,
          deliveries: await originateDeliveries(admin, raced.id),
          gemini_dispatch: "not_repeated",
        });
      }
    }
    return jsonResponse({
      ok: false,
      error: "originate_insert_failed",
      detail: safeErrorMessage(insertError, secrets),
    }, 500);
  }

  const deliveries = await originateDeliveries(admin, message.id);
  const geminiDispatch = await dispatchGeminiIfMentioned(
    env, fetchFn, message.id, parsedMentions.recipients);
  return jsonResponse({
    ok: true,
    message_id: message.id,
    room_id: targetRoomId,
    sender_seat_id: "muse",
    recipients: parsedMentions.recipients,
    mentions: parsedMentions.mentions,
    agent_session_id: message.agent_session_id || agentSessionId,
    agent_exchange: agentExchange,
    deliveries,
    gemini_dispatch: geminiDispatch,
  });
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
  artifact_digest_required: 409,
  artifact_digest_mismatch: 409,
  review_package_not_registered: 409,
  review_package_digest_mismatch: 409,
  review_package_stale: 409,
  review_package_generator_is_executor: 409,
  review_already_decided: 409,
  task_not_assigned_to_antigravity: 409,
  antigravity_execution_scope_required: 409,
  antigravity_scope_changed: 409,
  antigravity_external_action_not_supported: 409,
  antigravity_workspace_access_required: 409,
  antigravity_workspace_path_invalid: 409,
  antigravity_workspace_mismatch: 409,
  antigravity_scope_files_invalid: 409,
  antigravity_reviewer_required: 409,
  task_already_submitted: 409,
};

function parseTaskRpcError(err: any, secrets: string[]) {
  const raw = String(err?.message || err?.details || err || "");
  if (/claim_hq_task|submit_hq_task_artifact|review_hq_task|register_hq_review_package|next_hq_tasks_for_antigravity|claim_hq_task_for_antigravity|PGRST202|does not exist|schema cache/i.test(raw)) {
    return {
      status: 503,
      errorCode: "task_approvals_migration_required",
      body: {
        ok: false,
        error: "task_approvals_migration_required",
        detail: "Apply supabase/task-approvals.sql and supabase/artifact-digest-review-package.sql before task claim/submit/review; no task state was changed by the bridge.",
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
  if (attempt.summaryOverride) return String(attempt.summaryOverride).slice(0, 500);
  const actionLabel = attempt.action === "claim" ? "استلام مهمة"
    : attempt.action === "submit" ? "تسليم نتيجة مهمة"
    : attempt.action === "review_package_generated" ? "توليد حزمة مراجعة"
    : "مراجعة مهمة";
  if (outcome === "rejected") {
    return `${actionLabel} رُفضت بالكود ${errorCode}.`;
  }
  if (attempt.action === "claim") {
    return `${actionLabel} نجحت بقفل lease ${attempt.leaseSeconds || 3600} ثانية.`;
  }
  if (attempt.action === "submit") {
    return `${actionLabel} نجحت بمرجع ونسخة وبصمة محتوى artifact المسجلة في الحدث.`;
  }
  if (attempt.action === "review_package_generated") {
    return `${actionLabel} نجحت وسُجلت بمعرّف وبصمة حزمة على artifact الحالي.`;
  }
  return `${actionLabel} نجحت بقرار ${attempt.decision || "غير مذكور"} على مرجع ونسخة وبصمة محتوى artifact وحزمة مسجلة في الحدث.`;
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
      p_artifact_digest: String(
        attempt.artifactDigest || task?.artifact_digest || "",
      ).trim().slice(0, 80),
      p_package_id: attempt.packageId || null,
      p_package_digest: String(attempt.packageDigest || "").trim().slice(0, 80),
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
        artifact_digest: event.artifact_digest || "",
        package_id: event.package_id || null,
        package_digest: event.package_digest || "",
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
      artifact_digest: task.artifact_digest || "",
      review_package_id: task.review_package_id || null,
      review_package_digest: task.review_package_digest || "",
      reviewed_artifact_digest: task.reviewed_artifact_digest || "",
      reviewed_package_id: task.reviewed_package_id || null,
      reviewed_package_digest: task.reviewed_package_digest || "",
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


const ANTIGRAVITY_PREFLIGHT_CODES = new Set([
  "antigravity_workspace_mismatch",
  "antigravity_scope_files_invalid",
  "antigravity_snapshot_too_large",
  "antigravity_workspace_unavailable",
  "antigravity_scope_changed",
  "antigravity_external_action_not_supported",
  "antigravity_reviewer_required",
  "antigravity_workspace_access_required",
  "antigravity_execution_scope_required",
  "task_not_assigned_to_antigravity",
  "task_not_approved",
]);
const ANTIGRAVITY_BLOCKED_CODES = new Set([
  "antigravity_blocked_scope_access",
  "antigravity_blocked_external_action",
  "antigravity_blocked_scope_expansion",
  "antigravity_scope_violation",
  "antigravity_read_only_violation",
  "antigravity_agy_failed",
  "antigravity_artifact_manifest_failed",
]);

async function fetchTaskRow(admin: any, taskId: string) {
  const { data, error } = await admin.from("tasks")
    .select("*").eq("id", taskId).maybeSingle();
  if (error) throw error;
  return data || null;
}

async function handleTaskNext(
  admin: any,
  seat: any,
  body: any,
  secrets: string[],
): Promise<Response> {
  if (seat.id !== "antigravity") {
    return jsonResponse({ ok: false, error: "antigravity_executor_only" }, 403);
  }
  const limitRaw = Number(body?.limit);
  const limit = Number.isFinite(limitRaw)
    ? Math.max(1, Math.min(5, Math.floor(limitRaw))) : 5;
  if (!admin || typeof admin.rpc !== "function") {
    return jsonResponse({
      ok: false,
      error: "antigravity_task_executor_migration_required",
      detail: "Apply supabase/antigravity-task-executor.sql; no task was claimed.",
    }, 503);
  }
  const { data, error } = await admin.rpc(
    "next_hq_tasks_for_antigravity", { p_limit: limit });
  if (error) {
    const raw = String(error?.message || error?.details || error || "");
    if (/next_hq_tasks_for_antigravity|PGRST202|does not exist|schema cache/i.test(raw)) {
      return jsonResponse({
        ok: false,
        error: "antigravity_task_executor_migration_required",
        detail: "Apply supabase/antigravity-task-executor.sql; no task was claimed.",
      }, 503);
    }
    return jsonResponse({
      ok: false, error: "task_next_failed",
      detail: safeErrorMessage(error, secrets),
    }, 500);
  }
  const tasks = Array.isArray(data) ? data : (data ? [data] : []);
  return jsonResponse({
    ok: true,
    seat_id: "antigravity",
    tasks,
    rule: "Discovery only. Validate the exact approved folder/files locally, then task_claim with antigravity_preflight; external actions are never executed by this executor.",
  });
}

// رفض محلي قبل الاستلام: لا تغيير حالة، لكن حدث claim مرفوض خام
// حتى يرى Ali/المراجع لماذا لم ينفذ المراقب مرشحًا معتمدًا. الجسر
// يتحقق من إسناد المهمة ونسخة نطاقها بدل تصديق كود المراقب وحده.
async function handleTaskPreflightReject(
  admin: any,
  seat: any,
  body: any,
  secrets: string[],
): Promise<Response> {
  if (seat.id !== "antigravity") {
    return jsonResponse({ ok: false, error: "antigravity_executor_only" }, 403);
  }
  const taskId = validTaskId(body);
  const scopeVersion = Number(body?.scope_version);
  let errorCode = String(body?.error_code || "").trim();
  const attempt: any = {
    action: "claim",
    taskId: rawTaskId(body),
    summaryOverride: "",
  };
  if (!taskId || !Number.isSafeInteger(scopeVersion) || scopeVersion < 1 ||
      !ANTIGRAVITY_PREFLIGHT_CODES.has(errorCode)) {
    attempt.summaryOverride =
      "رفض فحص Antigravity المحلي قبل الاستلام لطلب غير صالح الشكل.";
    return taskAttemptResponse(admin, seat, attempt, 400, {
      ok: false, error: "invalid_antigravity_preflight_reject",
    }, "rejected", "invalid_antigravity_preflight_reject", null, secrets);
  }
  let task: any = null;
  try {
    task = await fetchTaskRow(admin, taskId);
  } catch (err) {
    attempt.summaryOverride =
      "تعذر التحقق من مهمة Antigravity قبل تسجيل رفض الفحص المحلي.";
    return taskAttemptResponse(admin, seat, attempt, 503, {
      ok: false, error: "task_lookup_failed",
      detail: safeErrorMessage(err, secrets),
    }, "rejected", "task_lookup_failed", null, secrets);
  }
  if (!task) errorCode = "task_not_found";
  else if (task.assignee_seat_id !== "antigravity") {
    errorCode = "task_not_assigned_to_antigravity";
  } else if (task.scope_version !== scopeVersion) {
    errorCode = "antigravity_scope_changed";
  }
  attempt.summaryOverride =
    `رفض فحص Antigravity المحلي قبل الاستلام بالكود ${errorCode}؛ لم تُحجز المهمة ولم يُنفذ شيء.`;
  return taskAttemptResponse(admin, seat, attempt,
    errorCode === "task_not_found" ? 404 : 409, {
      ok: false, error: errorCode, task_id: taskId,
      scope_version: task?.scope_version ?? scopeVersion,
    }, "rejected", errorCode, task, secrets);
}

// حجب بعد الاستلام: agy طلب توسعًا/فعلًا خارجيًا، أو فحص البصمات
// وجد تغييرًا خارج النطاق أو في مهمة قراءة فقط، أو فشل التنفيذ.
// لا artifact يُسلَّم ولا حالة تتغير هنا؛ lease ينتهي طبيعيًا، وحدث
// submit مرفوض يثبت السبب بدل صمت أو تسليم نتيجة ملوثة.
async function handleTaskExecutionBlocked(
  admin: any,
  seat: any,
  body: any,
  secrets: string[],
  now: Date,
): Promise<Response> {
  if (seat.id !== "antigravity") {
    return jsonResponse({ ok: false, error: "antigravity_executor_only" }, 403);
  }
  const taskId = validTaskId(body);
  const claimVersion = Number(body?.claim_version);
  let errorCode = String(body?.error_code || "").trim();
  const artifactRef = typeof body?.artifact_ref === "string"
    ? body.artifact_ref.trim().slice(0, 1000) : "";
  const artifactVersion = typeof body?.artifact_version === "string"
    ? body.artifact_version.trim().slice(0, 500) : "";
  const attempt: any = {
    action: "submit",
    taskId: rawTaskId(body),
    claimVersion: Number.isSafeInteger(claimVersion) && claimVersion >= 0
      ? claimVersion : null,
    artifactRef,
    artifactVersion,
    summaryOverride: "",
  };
  if (!taskId || !Number.isSafeInteger(claimVersion) || claimVersion < 1 ||
      !ANTIGRAVITY_BLOCKED_CODES.has(errorCode)) {
    attempt.summaryOverride =
      "رفض تسجيل حجب تنفيذ Antigravity لطلب غير صالح الشكل.";
    return taskAttemptResponse(admin, seat, attempt, 400, {
      ok: false, error: "invalid_antigravity_execution_blocked",
    }, "rejected", "invalid_antigravity_execution_blocked", null, secrets);
  }
  let task: any = null;
  try {
    task = await fetchTaskRow(admin, taskId);
  } catch (err) {
    attempt.summaryOverride =
      "تعذر التحقق من قفل Antigravity قبل تسجيل حجب التنفيذ.";
    return taskAttemptResponse(admin, seat, attempt, 503, {
      ok: false, error: "task_lookup_failed",
      detail: safeErrorMessage(err, secrets),
    }, "rejected", "task_lookup_failed", null, secrets);
  }
  if (!task) errorCode = "task_not_found";
  else if (task.claimed_by_seat_id !== "antigravity" ||
           task.claim_version !== claimVersion) {
    errorCode = "claim_version_mismatch";
  } else if (!task.claim_expires_at ||
             Date.parse(task.claim_expires_at) <= now.getTime()) {
    errorCode = "claim_lease_expired";
  }
  attempt.summaryOverride =
    `حُجب تسليم Antigravity بالكود ${errorCode}؛ لم تُسلَّم نتيجة ولم تتغير حالة المهمة من هذا النداء.`;
  return taskAttemptResponse(admin, seat, attempt,
    errorCode === "task_not_found" ? 404 : 409, {
      ok: false, error: errorCode, task_id: taskId,
      claim_version: claimVersion,
      claim_expires_at: task?.claim_expires_at || null,
    }, "rejected", errorCode, task, secrets);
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
  const attempt: any = {
    action: "claim", taskId: rawTaskId(body), leaseSeconds,
  };
  if (!taskId) {
    return taskAttemptResponse(admin, seat, attempt, 400, {
      ok: false, error: "task_id_required",
    }, "rejected", "task_id_required", null, secrets);
  }
  if (seat.id === "antigravity") {
    // لا مسار عام لAntigravity: توقع المراقب المحلي إلزامي، وRPC
    // المتخصص يقارنه ببطاقة الاعتماد داخل قفل الصف ويرفض الفعل
    // الخارجي وغياب المراجع المستقل وصيغة scope_files الحرة.
    const preflight = body?.antigravity_preflight || {};
    const expectedScopeVersion = Number(preflight.expected_scope_version);
    const expectedWorkspacePath =
      typeof preflight.expected_workspace_path === "string"
        ? preflight.expected_workspace_path.trim() : "";
    const expectedWorkspaceAccess =
      typeof preflight.expected_workspace_access === "string"
        ? preflight.expected_workspace_access.trim() : "";
    const expectedScopeFiles =
      typeof preflight.expected_scope_files === "string"
        ? preflight.expected_scope_files : "";
    if (!Number.isSafeInteger(expectedScopeVersion) ||
        expectedScopeVersion < 1 ||
        expectedWorkspacePath.length < 3 ||
        expectedWorkspacePath.length > 500 ||
        !["read", "edit"].includes(expectedWorkspaceAccess) ||
        !expectedScopeFiles.trim() || expectedScopeFiles.length > 2000) {
      attempt.summaryOverride =
        "رُفض استلام Antigravity لغياب فحص محلي صالح لنسخة النطاق والفولدر والوصول والملفات.";
      return taskAttemptResponse(admin, seat, attempt, 400, {
        ok: false, error: "antigravity_preflight_required",
        detail: "Antigravity task_claim requires antigravity_preflight with expected scope version, workspace path/access, and exact scope_files.",
      }, "rejected", "antigravity_preflight_required", null, secrets);
    }
    return callTaskRpc(admin, seat, "claim_hq_task_for_antigravity", {
      p_task_id: taskId,
      p_lease_seconds: leaseSeconds,
      p_expected_scope_version: expectedScopeVersion,
      p_expected_workspace_path: expectedWorkspacePath,
      p_expected_workspace_access: expectedWorkspaceAccess,
      p_expected_scope_files: expectedScopeFiles,
    }, secrets, attempt);
  }
  // p_seat_id من الكرسي الذي طابق سره، لا من executor_seat_id أو
  // أي ادعاء آخر في جسم الطلب.
  return callTaskRpc(admin, seat, "claim_hq_task", {
    p_task_id: taskId,
    p_seat_id: seat.id,
    p_lease_seconds: leaseSeconds,
  }, secrets, attempt);
}

// التسلسل القانوني للحزمة/المانيفست: مفاتيح مرتبة في كل مستوى،
// مصفوفات بترتيبها، نصوص NFC بسطور LF، أرقام منتهية فقط. البصمة
// SHA-256 على بايتات UTF-8. نسخة مطابقة في task-evidence.js.
const ARTIFACT_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
function canonicalString(value: string): string {
  return String(value).normalize("NFC").replace(/\r\n?/g, "\n");
}
function canonicalizePacketValue(value: any): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "string") return JSON.stringify(canonicalString(value));
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("packet_canonical_invalid");
    return JSON.stringify(value);
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalizePacketValue).join(",") + "]";
  }
  if (typeof value === "object") {
    return "{" + Object.keys(value).sort().map((key) =>
      JSON.stringify(canonicalString(key)) + ":" +
      canonicalizePacketValue(value[key])).join(",") + "}";
  }
  throw new Error("packet_canonical_invalid");
}
function canonicalPacketText(packetText: any): string {
  return canonicalString(packetText == null ? "" : String(packetText))
    .replace(/\n+$/, "");
}
async function sha256Digest(canonicalText: string): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalText);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const hex = [...new Uint8Array(hash)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  return "sha256:" + hex;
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
  let artifactDigest = typeof body?.artifact_digest === "string"
    ? body.artifact_digest.trim() : "";
  const resultSummary = typeof body?.result_summary === "string"
    ? body.result_summary.trim() : "";
  const attempt: any = {
    action: "submit",
    taskId: rawTaskId(body),
    claimVersion: Number.isSafeInteger(claimVersion) && claimVersion >= 0
      ? claimVersion : null,
    artifactRef: artifactRef.slice(0, 1000),
    artifactVersion: artifactVersion.slice(0, 500),
    artifactDigest: artifactDigest.slice(0, 80),
  };
  if (!taskId) {
    return taskAttemptResponse(admin, seat, attempt, 400, {
      ok: false, error: "task_id_required",
    }, "rejected", "task_id_required", null, secrets);
  }
  if (seat.id === "antigravity" &&
      Number.isSafeInteger(claimVersion) && claimVersion >= 1) {
    // artifact Antigravity بيان بصمات لا اسم حر: المرجع يربط المهمة
    // ونسخة النطاق ونسخة القفل، والنسخة بصمة manifest كاملة وهي
    // نفسها بصمة المحتوى إن غاب حقل artifact_digest.
    const refMatch = artifactRef.match(
      /^antigravity:([0-9a-f-]{36}):scope([1-9][0-9]*):claim([1-9][0-9]*)$/i);
    const validRef = !!refMatch &&
      refMatch[1].toLowerCase() === taskId.toLowerCase() &&
      Number(refMatch[3]) === claimVersion;
    const validVersion = ARTIFACT_DIGEST_RE.test(artifactVersion);
    if (!validRef || !validVersion) {
      attempt.summaryOverride =
        "رُفض تسليم Antigravity لأن مرجع artifact أو بصمة manifest لا يطابقان صيغة المهمة والقفل.";
      return taskAttemptResponse(admin, seat, attempt, 400, {
        ok: false, error: "invalid_antigravity_artifact",
        detail: "artifact_ref must be antigravity:<task_id>:scope<scope_version>:claim<claim_version> and artifact_version sha256:<64 hex>.",
      }, "rejected", "invalid_antigravity_artifact", null, secrets);
    }
    if (!artifactDigest) artifactDigest = artifactVersion;
    attempt.artifactDigest = artifactDigest;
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
  if (!ARTIFACT_DIGEST_RE.test(artifactDigest)) {
    attempt.summaryOverride =
      "رُفض تسليم نتيجة بلا بصمة محتوى artifact_digest بصيغة sha256:<64 hex>؛ ليبل النسخة وحده لا يثبت المحتوى.";
    return taskAttemptResponse(admin, seat, attempt, 409, {
      ok: false,
      error: "artifact_digest_required",
      detail: "artifact_digest must be sha256:<64 hex> of the actual artifact content or its canonical manifest (sorted keys, UTF-8, LF lines).",
    }, "rejected", "artifact_digest_required", null, secrets);
  }
  if (body?.artifact_manifest !== undefined) {
    // مانيفست مرسل يعاد حساب بصمته قانونيًا؛ اختلافها عن المعلنة
    // يعني محتوى غير ما تدعيه البصمة فيُرفض قبل أي تغيير حالة.
    let manifestDigest = "";
    try {
      manifestDigest = await sha256Digest(
        canonicalizePacketValue(body.artifact_manifest));
    } catch {
      return taskAttemptResponse(admin, seat, attempt, 400, {
        ok: false, error: "artifact_manifest_invalid",
        detail: "artifact_manifest must be JSON data with finite numbers only.",
      }, "rejected", "artifact_manifest_invalid", null, secrets);
    }
    if (manifestDigest !== artifactDigest) {
      attempt.summaryOverride =
        "رُفض تسليم نتيجة لأن بصمة artifact_manifest المعاد حسابها قانونيًا لا تطابق artifact_digest المعلنة.";
      return taskAttemptResponse(admin, seat, attempt, 409, {
        ok: false,
        error: "artifact_digest_mismatch",
        detail: "artifact_digest does not match the canonical SHA-256 of artifact_manifest.",
        manifest_digest: manifestDigest,
      }, "rejected", "artifact_digest_mismatch", null, secrets);
    }
  }
  return callTaskRpc(admin, seat, "submit_hq_task_artifact", {
    p_task_id: taskId,
    p_seat_id: seat.id,
    p_claim_version: claimVersion,
    p_artifact_ref: artifactRef,
    p_artifact_version: artifactVersion,
    p_result_summary: resultSummary,
    p_artifact_digest: artifactDigest,
  }, secrets, attempt);
}

// توليد حزمة مراجعة وتسجيلها بحدث خادمي قبل الحكم. الجسر يحسب
// بصمة النص/الكائن القانوني بنفسه ولا يصدق بصمة يدعيها العميل،
// وRPC يشتق artifact الحالي من صف المهمة ويرفض منفذ النتيجة
// مولدًا. نجاح RPC هو حدث review_package_generated نفسه فلا حدث
// ثانٍ؛ الرفض يسجل محاولة مرفوضة بالفعل نفسه.
async function handleReviewPackageGenerate(
  admin: any,
  seat: any,
  body: any,
  secrets: string[],
): Promise<Response> {
  const taskId = validTaskId(body);
  const attempt: any = {
    action: "review_package_generated",
    taskId: rawTaskId(body),
  };
  if (!taskId) {
    return taskAttemptResponse(admin, seat, attempt, 400, {
      ok: false, error: "task_id_required",
    }, "rejected", "task_id_required", null, secrets);
  }
  const hasText = typeof body?.packet_text === "string" &&
    body.packet_text.trim().length > 0;
  const hasPacket = body?.packet !== undefined && body?.packet !== null;
  if (hasText === hasPacket) {
    return taskAttemptResponse(admin, seat, attempt, 400, {
      ok: false,
      error: "review_package_packet_required",
      detail: "Send exactly one of packet_text (canonical review packet text) or packet (JSON object canonicalized with sorted keys).",
    }, "rejected", "review_package_packet_required", null, secrets);
  }
  let canonical = "";
  try {
    canonical = hasText
      ? canonicalPacketText(body.packet_text)
      : canonicalizePacketValue(body.packet);
  } catch {
    return taskAttemptResponse(admin, seat, attempt, 400, {
      ok: false, error: "packet_canonical_invalid",
      detail: "packet must be JSON data with finite numbers only.",
    }, "rejected", "packet_canonical_invalid", null, secrets);
  }
  if (!canonical || canonical.length > 200000) {
    return taskAttemptResponse(admin, seat, attempt, 400, {
      ok: false, error: "review_package_packet_required",
      detail: "Canonical packet must be 1..200000 characters.",
    }, "rejected", "review_package_packet_required", null, secrets);
  }
  const packageDigest = await sha256Digest(canonical);
  attempt.packageDigest = packageDigest;
  let task: any = null;
  try {
    task = await fetchTaskRow(admin, taskId);
  } catch (err) {
    return taskAttemptResponse(admin, seat, attempt, 503, {
      ok: false, error: "task_lookup_failed",
      detail: safeErrorMessage(err, secrets),
    }, "rejected", "task_lookup_failed", null, secrets);
  }
  if (!task) {
    return taskAttemptResponse(admin, seat, attempt, 404, {
      ok: false, error: "task_not_found",
    }, "rejected", "task_not_found", null, secrets);
  }
  attempt.artifactRef = task.artifact_ref || "";
  attempt.artifactVersion = task.artifact_version || "";
  attempt.artifactDigest = task.artifact_digest || "";
  attempt.claimVersion = task.claim_version ?? null;
  if (!admin || typeof admin.rpc !== "function") {
    return taskAttemptResponse(admin, seat, attempt, 503, {
      ok: false,
      error: "task_approvals_migration_required",
      detail: "Apply supabase/artifact-digest-review-package.sql before registering a review package; no package was registered.",
    }, "rejected", "task_approvals_migration_required", task, secrets);
  }
  const { data, error } = await admin.rpc("register_hq_review_package", {
    p_task_id: taskId,
    p_generating_seat_id: seat.id,
    p_package_digest: packageDigest,
    p_artifact_ref: task.artifact_ref || "",
    p_artifact_version: task.artifact_version || "",
    p_artifact_digest: task.artifact_digest || "",
  });
  if (error) {
    const parsed = parseTaskRpcError(error, secrets);
    return taskAttemptResponse(
      admin, seat, attempt, parsed.status, parsed.body,
      "rejected", parsed.errorCode, task, secrets);
  }
  const event = Array.isArray(data) ? data[0] : data;
  if (!event?.package_id) {
    return taskAttemptResponse(admin, seat, attempt, 500, {
      ok: false, error: "review_package_empty_result",
    }, "rejected", "review_package_empty_result", task, secrets);
  }
  const header = [
    "[حزمة مراجعة مسجلة — خارج نص الحزمة القانوني]",
    "package_id: " + event.package_id,
    "package_digest: " + event.package_digest,
    "artifact_digest: " + event.artifact_digest,
    "generating_seat: " + seat.id,
    "generated_at: " + event.occurred_at,
    "--- نص الحزمة القانوني يبدأ بعد هذا السطر ---",
  ].join("\n");
  return jsonResponse({
    ok: true,
    seat_id: seat.id,
    task_id: taskId,
    package_id: event.package_id,
    package_digest: event.package_digest,
    artifact_ref: event.artifact_ref,
    artifact_version: event.artifact_version,
    artifact_digest: event.artifact_digest,
    generating_seat_id: seat.id,
    generated_at: event.occurred_at,
    scope_version: event.scope_version,
    claim_version: event.claim_version,
    registration_header: header,
    evidence_logged: true,
    evidence_event: {
      id: event.id,
      occurred_at: event.occurred_at,
      action: event.action,
      outcome: event.outcome,
      error_code: event.error_code || "",
      artifact_digest: event.artifact_digest || "",
      package_id: event.package_id,
      package_digest: event.package_digest || "",
    },
    rule: "Prepend registration_header to the exact canonical packet text. Any edit to the canonical text changes its digest and the review is rejected; regenerate instead.",
  }, 200);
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
  const artifactDigest = typeof body?.artifact_digest === "string"
    ? body.artifact_digest.trim() : "";
  const packageId = typeof body?.package_id === "string"
    ? body.package_id.trim() : "";
  const packageDigest = typeof body?.package_digest === "string"
    ? body.package_digest.trim() : "";
  const note = typeof body?.note === "string" ? body.note.trim() : "";
  const attempt: any = {
    action: "review",
    taskId: rawTaskId(body),
    decision: ["go", "no_go"].includes(decision) ? decision : "",
    artifactRef: artifactRef.slice(0, 1000),
    artifactVersion: artifactVersion.slice(0, 500),
    artifactDigest: artifactDigest.slice(0, 80),
    packageId: TASK_UUID_RE.test(packageId) ? packageId : null,
    packageDigest: packageDigest.slice(0, 80),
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
  if (!ARTIFACT_DIGEST_RE.test(artifactDigest)) {
    attempt.summaryOverride =
      "رُفضت مراجعة بلا بصمة محتوى artifact_digest مرددة حرفيًا؛ نسخة قديمة بلا بصمة يعاد تسليمها بالبصمة أولًا.";
    return taskAttemptResponse(admin, seat, attempt, 409, {
      ok: false,
      error: "artifact_digest_required",
      detail: "Echo artifact_digest (sha256:<64 hex>) of the exact submitted content. A legacy submission without a digest must be resubmitted with its digest before any new GO/NO-GO.",
    }, "rejected", "artifact_digest_required", null, secrets);
  }
  if (!TASK_UUID_RE.test(packageId) ||
      !ARTIFACT_DIGEST_RE.test(packageDigest)) {
    attempt.summaryOverride =
      "رُفضت مراجعة بحزمة غير مسجلة: لا package_id وبصمة حزمة من حدث review_package_generated.";
    return taskAttemptResponse(admin, seat, attempt, 409, {
      ok: false,
      error: "review_package_not_registered",
      detail: "Register the review package first (review_package_generate) and echo its package_id and package_digest exactly.",
    }, "rejected", "review_package_not_registered", null, secrets);
  }
  if (typeof body?.packet_text === "string" && body.packet_text.trim()) {
    // نص الحزمة المرسل مع الحكم يعاد حساب بصمته قانونيًا؛ تعديل
    // حرف واحد بعد التوليد يغيرها فيُرفض قبل RPC.
    const recomputed = await sha256Digest(
      canonicalPacketText(body.packet_text));
    if (recomputed !== packageDigest) {
      attempt.summaryOverride =
        "رُفضت مراجعة لأن بصمة نص الحزمة المعاد حسابها لا تطابق بصمة الحزمة المسجلة؛ الحزمة معدلة بعد التوليد.";
      return taskAttemptResponse(admin, seat, attempt, 409, {
        ok: false,
        error: "review_package_digest_mismatch",
        detail: "packet_text does not hash to package_digest; the packet was modified after generation. Regenerate and re-register it.",
        recomputed_package_digest: recomputed,
      }, "rejected", "review_package_digest_mismatch", null, secrets);
    }
  }
  // المراجع هو كرسي السر المطابق؛ reviewer_seat_id في الجسم لا يُقرأ.
  // SQL يتحقق من حدث التسجيل نفسه: مهمة وartifact وبصمة ونطاق
  // ووقت بعد آخر تسليم، فلا تكفي بصمة شكلها سليم وحدها.
  return callTaskRpc(admin, seat, "review_hq_task", {
    p_task_id: taskId,
    p_reviewer_seat_id: seat.id,
    p_decision: decision,
    p_artifact_ref: artifactRef,
    p_artifact_version: artifactVersion,
    p_note: note,
    p_artifact_digest: artifactDigest,
    p_package_id: packageId,
    p_package_digest: packageDigest,
  }, secrets, attempt);
}


// ---------- اقتراح مهمة من العضو ببوابة رئيس قبل Ali ----------
// الاقتراح ليس مهمة ولا قابلًا للاستلام. الجسر يتحقق صيغيًا أولًا
// لأخطاء مفصلة، ثم RPC الخادمي يعيد التحقق كاملًا (غرفة وكراسي
// متصلة وتكرار ونائب بوابة وبصمة SHA-256) فلا يثق بادعاء العميل.
// المقترح ومراجع البوابة من كرسي السر المطابق وحده؛ حقول الهوية في
// الجسم لا تُقرأ. لا فعل خارجي هنا: external_actions وصف في البطاقة
// فقط حتى يعتمد Ali الاقتراح كتاسك، ولا يظهر عند Ali قبل تمرير
// الرئيس/النائب. Muse لا يمرر اقتراحه: SQL يختار نائبًا مستقلًا
// بالكرسي، مع حد هوية سر عائلة Muse/Instinct الموثق أعلى الملف.
const PROPOSAL_CRITERIA_KEYS = [
  "goal_why_now", "room_fit", "scope_exact", "workspace_access_files",
  "external_action_explicit", "artifact_verifiable", "acceptance_measurable",
  "executor_reviewer_independent", "risks_permissions",
  "cost_time_dependencies", "duplicate_checked", "evidence_sources",
  "no_secrets", "stop_conditions", "no_allow_always",
];
const PROPOSAL_RPC_ERROR_STATUS: Record<string, number> = {
  proposal_not_found: 404,
  proposal_goal_why_now_invalid: 400,
  proposal_room_invalid: 400,
  proposal_scope_exact_invalid: 400,
  proposal_workspace_access_files_invalid: 400,
  proposal_external_action_explicit_invalid: 400,
  proposal_artifact_verifiable_invalid: 400,
  proposal_acceptance_measurable_invalid: 400,
  proposal_reviewer_is_executor: 400,
  proposal_risks_permissions_invalid: 400,
  proposal_cost_time_dependencies_invalid: 400,
  proposal_evidence_sources_invalid: 400,
  proposal_secret_detected: 400,
  proposal_stop_conditions_invalid: 400,
  proposal_no_allow_always_invalid: 400,
  proposal_president_decision_invalid: 400,
  proposal_president_checklist_incomplete: 400,
  proposal_president_reason_required: 400,
  proposal_ali_decision_invalid: 400,
  proposal_decision_note_required: 400,
  proposal_self_review_forbidden: 403,
  proposal_gate_reviewer_conflict: 403,
  proposal_gate_reviewer_mismatch: 403,
  proposal_not_proposer: 403,
  proposal_seat_not_connected: 409,
  proposal_no_independent_gate_reviewer: 409,
  proposal_duplicate_existing: 409,
  proposal_client_request_conflict: 409,
  proposal_not_awaiting_president: 409,
  proposal_not_awaiting_ali: 409,
  proposal_president_pass_mismatch: 409,
  proposal_version_mismatch: 409,
  proposal_already_converted: 409,
  proposal_president_cannot_pass_failed_criterion: 409,
};
const PROPOSAL_VALIDATION_CODES = new Set([
  "proposal_goal_why_now_invalid", "proposal_room_invalid",
  "proposal_scope_exact_invalid", "proposal_workspace_access_files_invalid",
  "proposal_external_action_explicit_invalid",
  "proposal_artifact_verifiable_invalid",
  "proposal_acceptance_measurable_invalid", "proposal_reviewer_is_executor",
  "proposal_seat_not_connected", "proposal_no_independent_gate_reviewer",
  "proposal_risks_permissions_invalid",
  "proposal_cost_time_dependencies_invalid", "proposal_duplicate_existing",
  "proposal_evidence_sources_invalid", "proposal_secret_detected",
  "proposal_stop_conditions_invalid", "proposal_no_allow_always_invalid",
]);
const PROPOSAL_SECRET_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i,
  /\bAIza[0-9A-Za-z_-]{20,}\b/,
  /\bsb_(?:secret|publishable)_[0-9A-Za-z_-]{12,}\b/,
  /\bsk-(?:proj-)?[0-9A-Za-z_-]{20,}\b/,
  /\beyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\b/,
  /\bBearer\s+[0-9A-Za-z._~+\/-]{16,}/i,
  /\b(?:password|passwd|api[_ -]?key|access[_ -]?token|secret)\s*[:=]\s*\S{6,}/i,
  /(?:كلمة\s*السر|كلمة\s*المرور|مفتاح\s*API|توكن)\s*[:=]\s*\S{6,}/i,
];

function proposalText(value: any, max: number): string {
  return String(value == null ? "" : value).trim()
    .replace(/\r\n?/g, "\n").slice(0, max);
}
function proposalPick(input: any, camel: string, snake: string): any {
  return input?.[camel] != null ? input[camel] : input?.[snake];
}
function normalizeProposalPayload(body: any) {
  const input = body?.proposal && typeof body.proposal === "object"
    ? body.proposal : body || {};
  const externalActions = proposalText(
    proposalPick(input, "externalActions", "external_actions"), 2000);
  let externalMode = proposalText(
    proposalPick(input, "externalActionMode", "external_action_mode"), 20);
  if (!externalMode && externalActions) externalMode = "declared";
  return {
    client_request_id: proposalText(
      proposalPick(input, "clientRequestId", "client_request_id") ||
      body?.client_request_id, 120),
    project_id: proposalText(
      proposalPick(input, "roomId", "project_id") || input.room_id, 120),
    title: proposalText(input.title, 200),
    goal: proposalText(input.goal, 2000),
    why_now: proposalText(proposalPick(input, "whyNow", "why_now"), 2000),
    description: proposalText(input.description, 6000),
    acceptance_criteria: proposalText(
      proposalPick(input, "acceptanceCriteria", "acceptance_criteria"), 4000),
    scope_kind: proposalText(
      proposalPick(input, "scopeKind", "scope_kind") || "internal", 20),
    workspace_path: proposalText(
      proposalPick(input, "workspacePath", "workspace_path"), 500),
    workspace_access: proposalText(
      proposalPick(input, "workspaceAccess", "workspace_access") || "none", 20),
    scope_files: proposalText(
      proposalPick(input, "scopeFiles", "scope_files"), 2000),
    external_action_mode: externalMode,
    external_actions: externalActions,
    expected_result: proposalText(
      proposalPick(input, "expectedResult", "expected_result"), 2000),
    artifact_plan: proposalText(
      proposalPick(input, "artifactPlan", "artifact_plan"), 2000),
    executor_seat_id: proposalText(
      proposalPick(input, "executorSeatId", "executor_seat_id"), 120),
    reviewer_seat_id: proposalText(
      proposalPick(input, "reviewerSeatId", "reviewer_seat_id"), 120),
    risks: proposalText(input.risks, 3000),
    permissions_needed: proposalText(
      proposalPick(input, "permissionsNeeded", "permissions_needed"), 2000),
    cost_estimate: proposalText(
      proposalPick(input, "costEstimate", "cost_estimate"), 500),
    time_estimate: proposalText(
      proposalPick(input, "timeEstimate", "time_estimate"), 500),
    dependencies: proposalText(input.dependencies, 2000),
    evidence_sources: proposalText(
      proposalPick(input, "evidenceSources", "evidence_sources"), 4000),
    unknowns: proposalText(input.unknowns, 3000),
    stop_conditions: proposalText(
      proposalPick(input, "stopConditions", "stop_conditions"), 3000),
    no_allow_always_ack:
      proposalPick(input, "noAllowAlwaysAck", "no_allow_always_ack") === true,
  };
}
function proposalPlaceholder(value: string): boolean {
  return /(^|\s)(todo|tbd|placeholder|لاحقًا|لاحقا|غير معروف|مش معروف|هنشوف|يُحدد لاحقًا)(\s|$|[.،:؛])/i
    .test(value || "");
}

  // مرآة صيغة scope_files الصارمة لمنفذ Antigravity
  // (antigravity-watcher/task-executor-core.mjs و
  // hq_antigravity_scope_files_valid في SQL): مسار نسبي دقيق في كل
  // سطر أو مجلد /**، بلا مسافات/مطلق/../wildcards أخرى/أسرار/تكرار.
  // تُفحص عند بوابة الاقتراح حتى لا يعتمد Ali بطاقة سيرفضها المنفذ،
  // ولا تلغي فحص الجهاز: فولدر إعدادات الجهاز وpreflight والبصمات
  // وحظر الفعل الخارجي تبقى عند التنفيذ، واعتماد الاقتراح لا يضيف
  // فولدرًا جديدًا لإعدادات الجهاز.
  function antigravityScopeFilesValid(scopeFiles: string) {
    var entries = String(scopeFiles || "").split(/[\n;]+/).map(function (e: string) {
      return e.trim().replace(/\\/g, "/");
    }).filter(Boolean);
    if (!entries.length || entries.length > 100) return false;
    var seen: Record<string, boolean> = {};
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      if (entry.length > 300 || /\s/.test(entry) || entry.charAt(0) === "/" ||
          /^[A-Za-z]:/.test(entry) || entry.indexOf("//") !== -1) return false;
      var segments = entry.split("/");
      if (segments.some(function (seg: string) {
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
  function antigravityProposalOk(p: any) {
    return p.executor_seat_id !== "antigravity" || (
      p.scope_kind === "execution" &&
      (p.workspace_access === "read" || p.workspace_access === "edit") &&
      !!String(p.workspace_path || "").trim() &&
      p.external_action_mode === "none" && !p.external_actions &&
      antigravityScopeFilesValid(p.scope_files));
  }

function validateProposalPayload(p: any, requireClientRequest: boolean) {
  const errors: any[] = [];
  const fail = (criterion: string, detail: string) =>
    errors.push({ code: `proposal_${criterion}_invalid`, criterion, detail });
  const present = (value: string, min: number) =>
    String(value || "").trim().length >= min && !proposalPlaceholder(value);
  if (requireClientRequest &&
      (p.client_request_id.length < 8 || p.client_request_id.length > 120)) {
    errors.push({
      code: "proposal_client_request_id_required",
      criterion: "duplicate_checked",
      detail: "client_request_id ثابت من 8 إلى 120 حرفًا إلزامي حتى لا ينشئ retry اقتراحًا ثانيًا.",
    });
  }
  if (!present(p.title, 8) || !present(p.goal, 20) ||
      !present(p.why_now, 15) || !present(p.description, 30)) {
    fail("goal_why_now", "العنوان 8+ والهدف 20+ ولماذا الآن 15+ والوصف 30+ حرفًا، بلا تأجيل/مجهول.");
  }
  if (!p.project_id) fail("room_fit", "project_id/roomId إلزامي؛ وجود الغرفة يفحصه SQL.");
  const scopeOk = antigravityProposalOk(p) &&
    ["internal", "execution"].includes(p.scope_kind) &&
    (p.scope_kind === "internal"
      ? !p.workspace_path && p.workspace_access === "none" &&
        p.external_action_mode === "none" && !p.external_actions
      : present(p.scope_files, 5) || p.external_action_mode === "declared");
  if (!scopeOk) {
    fail("scope_exact", "الداخلية بلا فولدر/وصول/فعل خارجي؛ التنفيذ يحتاج نطاق ملفات أو فعلًا خارجيًا مصرحًا. منفذ Antigravity: تنفيذ بفولدر وread/edit وscope_files آلي صارم وبلا فعل خارجي، واعتماد Ali لا يتجاوز فولدر إعدادات الجهاز ولا preflight.");
  }
  const workspaceOk = ["none", "read", "edit"].includes(p.workspace_access) &&
    (p.workspace_access === "none"
      ? !p.workspace_path
      : present(p.workspace_path, 3) && present(p.scope_files, 5));
  if (!workspaceOk) {
    fail("workspace_access_files", "أي قراءة/تعديل يحتاج فولدرًا دقيقًا وملفات/نطاقًا؛ الفولدر بلا وصول مرفوض.");
  }
  const externalOk = p.external_action_mode === "none"
    ? !p.external_actions
    : p.external_action_mode === "declared" && present(p.external_actions, 20);
  if (!externalOk) {
    fail("external_action_explicit", "external_action_mode إلزامي: none مع نص فارغ أو declared مع الفعل والوجهة بالتفصيل.");
  }
  if (!present(p.expected_result, 15) || !present(p.artifact_plan, 20) ||
      !/artifact|مرجع|نسخة|بصمة|hash|sha|تقرير|ملف|رابط|اختبار|commit|version/i
        .test(p.artifact_plan)) {
    fail("artifact_verifiable", "النتيجة وخطة artifact يجب أن تسميا مرجعًا ونسخة/بصمة أو تقريرًا/ملفًا/اختبارًا قابلًا للفحص.");
  }
  const criteriaLines = p.acceptance_criteria.split(/\n|؛|;/)
    .map((line: string) => line.trim()).filter(Boolean);
  if (!present(p.acceptance_criteria, 30) || criteriaLines.length < 2 ||
      !/[0-9٠-٩%]|\bGO\b|\bNO-GO\b|pass|fail|اختبار|ناجح|فاشل|صفر|كل\s|جميع|على الأقل|لا يزيد|لا يقل/i
        .test(p.acceptance_criteria)) {
    fail("acceptance_measurable", "معايير القبول بندين على الأقل وفيها رقم/نسبة/اختبار/GO/حد قابل للقياس.");
  }
  if (!p.executor_seat_id || !p.reviewer_seat_id ||
      p.executor_seat_id === p.reviewer_seat_id) {
    errors.push({
      code: p.executor_seat_id && p.executor_seat_id === p.reviewer_seat_id
        ? "proposal_reviewer_is_executor"
        : "proposal_executor_reviewer_independent_invalid",
      criterion: "executor_reviewer_independent",
      detail: "المنفذ ومراجع النتيجة إلزاميان ومختلفان؛ اتصالهما ونائب البوابة يفحصهما SQL من الكراسي الحية.",
    });
  }
  if (!present(p.risks, 20) || !present(p.permissions_needed, 8) ||
      !present(p.unknowns, 8)) {
    fail("risks_permissions", "المخاطر والصلاحيات المطلوبة وما لم يُثبت بعد مكتوبة، ولو بنفي صريح.");
  }
  if (!present(p.cost_estimate, 3) ||
      !/[0-9٠-٩]|مجاني|صفر|لا تكلفة|بدون تكلفة/i.test(p.cost_estimate) ||
      !/[0-9٠-٩]/.test(p.time_estimate) ||
      !/دقيقة|دقائق|ساعة|ساعات|يوم|أيام|minute|hour|day/i.test(p.time_estimate) ||
      !present(p.dependencies, 5)) {
    fail("cost_time_dependencies", "التكلفة رقم أو صفر/مجاني، والوقت رقم ووحدة، والاعتماديات مكتوبة.");
  }
  if (!present(p.evidence_sources, 15) ||
      (p.external_action_mode === "declared" &&
       !/https?:\/\/|مصدر|رسمي|دليل|source|official/i.test(p.evidence_sources))) {
    fail("evidence_sources", "الأدلة/المصادر مكتوبة؛ الفعل الخارجي يحتاج مصدرًا أو دليلًا خامًا.");
  }
  const joined = Object.values(p).filter((value) => typeof value === "string")
    .join("\n");
  if (PROPOSAL_SECRET_PATTERNS.some((pattern) => pattern.test(joined))) {
    errors.push({
      code: "proposal_secret_detected", criterion: "no_secrets",
      detail: "يوجد نمط سر معروف؛ احذفه ولا ترسله في الاقتراح أو الأدلة.",
    });
  }
  if (!present(p.stop_conditions, 20) ||
      !/توقف|إيقاف|ارجع|لا تكمل|stop|halt|abort/i.test(p.stop_conditions)) {
    fail("stop_conditions", "شروط الإيقاف تسمي متى يتوقف المنفذ ويرجع بدل التوسع.");
  }
  const affirmativeAllowAlways =
    /(^|[^لا]\s)(allow\s+always|سماح\s+دائم|اعتماد\s+دائم)/i.test(
      [p.description, p.scope_files, p.external_actions, p.stop_conditions]
        .join("\n"));
  if (!p.no_allow_always_ack || affirmativeAllowAlways) {
    fail("no_allow_always", "إقرار صريح باعتماد المهمة ونطاقها ونسختها فقط، ولا سماح دائم.");
  }
  return errors;
}
function validateProposalChecklist(checklist: any, decision: string) {
  const errors: any[] = [];
  if (!Array.isArray(checklist)) {
    return [{ code: "proposal_president_checklist_incomplete",
      detail: "checklist مصفوفة من 15 معيارًا إلزامية." }];
  }
  const byKey: Record<string, any> = {};
  for (const item of checklist) {
    if (item?.key) byKey[String(item.key)] = item;
  }
  let anyFail = false;
  for (const key of PROPOSAL_CRITERIA_KEYS) {
    const item = byKey[key];
    const verdict = String(item?.verdict || "").trim();
    const note = String(item?.note || "").trim();
    if (!["pass", "fail", "na"].includes(verdict) || note.length < 3 ||
        note.length > 2000) {
      errors.push({ code: "proposal_president_checklist_incomplete",
        criterion: key, detail: "كل معيار يحتاج verdict pass|fail|na وملاحظة/دليلًا من 3 أحرف على الأقل." });
    }
    if (verdict === "fail") anyFail = true;
    if (PROPOSAL_SECRET_PATTERNS.some((pattern) => pattern.test(note))) {
      errors.push({ code: "proposal_secret_detected", criterion: key,
        detail: "ملاحظة المعيار تحتوي نمط سر معروف." });
    }
  }
  if (checklist.length !== PROPOSAL_CRITERIA_KEYS.length) {
    errors.push({ code: "proposal_president_checklist_incomplete",
      detail: "القائمة 15 معيارًا بالضبط، بلا نقص أو تكرار أو معيار غريب." });
  }
  if (decision === "pass" && anyFail) {
    errors.push({ code: "proposal_president_cannot_pass_failed_criterion",
      detail: "لا تمرير مع معيار fail؛ اطلب تعديلًا أو ارفض بأسباب." });
  }
  if ((decision === "changes" || decision === "reject") && !anyFail) {
    errors.push({ code: "proposal_president_reason_required",
      detail: "طلب التعديل/الرفض يحتاج معيارًا فاشلًا واحدًا على الأقل وسببًا محددًا." });
  }
  return errors;
}
function parseProposalRpcError(err: any, secrets: string[]) {
  const raw = String(err?.message || err?.details || err || "");
  if (/create_hq_task_proposal|update_hq_task_proposal|review_hq_task_proposal|record_hq_task_proposal_evidence|task_proposals|PGRST202|does not exist|schema cache/i
      .test(raw)) {
    return {
      status: 503,
      errorCode: "task_proposals_migration_required",
      body: {
        ok: false,
        error: "task_proposals_migration_required",
        detail: "Apply supabase/task-proposals.sql in ai-team-hq before proposal actions; no proposal or task was created by the bridge.",
      },
    };
  }
  const code = Object.keys(PROPOSAL_RPC_ERROR_STATUS)
    .find((candidate) => raw.includes(candidate));
  if (code) {
    return {
      status: PROPOSAL_RPC_ERROR_STATUS[code],
      errorCode: code,
      body: { ok: false, error: code },
    };
  }
  return {
    status: 500,
    errorCode: "proposal_rpc_failed",
    body: {
      ok: false, error: "proposal_rpc_failed",
      detail: safeErrorMessage(err, secrets),
    },
  };
}
async function recordProposalEvidence(
  admin: any, seat: any, attempt: any, outcome: string,
  errorCode: string, secrets: string[],
) {
  if (!admin || typeof admin.rpc !== "function") {
    return {
      evidence_logged: false,
      evidence_warning: "evidence_log_failed",
      evidence_error: "record_hq_task_proposal_evidence RPC unavailable",
    };
  }
  try {
    const { data, error } = await admin.rpc(
      "record_hq_task_proposal_evidence", {
        p_attempted_proposal_id: String(attempt.attemptedId || "unknown")
          .trim().slice(0, 120) || "unknown",
        p_actor_seat_id: seat.id,
        p_action: attempt.action,
        p_outcome: outcome,
        p_error_code: outcome === "success" ? "" : errorCode,
        p_decision: attempt.decision || "",
        p_proposal_version: attempt.proposalVersion ?? null,
        p_content_hash: attempt.contentHash || "",
        p_summary: String(attempt.summary ||
          `محاولة ${attempt.action} انتهت بـ${outcome}` +
          (errorCode ? ` بالكود ${errorCode}` : "") + ".").slice(0, 500),
      });
    if (error) throw error;
    const event = Array.isArray(data) ? data[0] : data;
    if (!event) throw new Error("record_hq_task_proposal_evidence returned no row");
    return {
      evidence_logged: true,
      evidence_event: {
        id: event.id, occurred_at: event.occurred_at,
        action: event.action, outcome: event.outcome,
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
async function proposalRejectedResponse(
  admin: any, seat: any, attempts: any[], status: number, body: any,
  errorCode: string, secrets: string[],
): Promise<Response> {
  const evidenceResults = [];
  for (const attempt of attempts) {
    evidenceResults.push(await recordProposalEvidence(
      admin, seat, attempt, "rejected", errorCode, secrets));
  }
  const failed = evidenceResults.find((result) => !result.evidence_logged);
  return jsonResponse({
    ...body,
    evidence_logged: !failed,
    evidence_events: evidenceResults
      .map((result) => result.evidence_event).filter(Boolean),
    ...(failed ? {
      evidence_warning: "evidence_log_failed",
      evidence_error: failed.evidence_error,
    } : {}),
  }, status);
}
async function proposalSuccessEvidence(
  admin: any, proposal: any, expectedActions: string[], secrets: string[],
) {
  try {
    const { data, error } = await admin
      .from("task_proposal_evidence_events")
      .select("id,proposal_id,action,outcome,error_code,decision,proposal_version,content_hash,occurred_at")
      .eq("proposal_id", proposal.id)
      .order("occurred_at", { ascending: false })
      .limit(Math.max(2, expectedActions.length + 2));
    if (error) throw error;
    const events = (data || []).filter((event: any) =>
      expectedActions.includes(event.action) && event.outcome === "success" &&
      event.proposal_version === proposal.proposal_version &&
      event.content_hash === proposal.content_hash);
    if (!events.length) {
      throw new Error("proposal evidence events were not readable after RPC success");
    }
    return {
      evidence_logged: true,
      evidence_events: events.reverse().map((event: any) => ({
        id: event.id, occurred_at: event.occurred_at,
        action: event.action, outcome: event.outcome,
        error_code: event.error_code || "",
      })),
    };
  } catch (err) {
    return {
      evidence_logged: false,
      evidence_warning: "evidence_log_failed",
      evidence_error: safeErrorMessage(err, secrets),
    };
  }
}
function proposalGateSummary(proposal: any) {
  return {
    status: proposal.status,
    proposal_version: proposal.proposal_version,
    content_hash: proposal.content_hash,
    proposer_seat_id: proposal.proposer_seat_id,
    gate_reviewer_seat_id: proposal.gate_reviewer_seat_id,
    executor_seat_id: proposal.executor_seat_id,
    reviewer_seat_id: proposal.reviewer_seat_id,
    converted_task_id: proposal.converted_task_id || null,
    rule: "Proposal is not a task and is not claimable. It reaches Ali only after the assigned president/deputy passes this exact version and hash; Ali approval then creates exactly one task with the same scope. No external action during proposal or review; no allow-always.",
  };
}
function proposalRpcArgs(p: any) {
  return {
    p_project_id: p.project_id,
    p_title: p.title,
    p_goal: p.goal,
    p_why_now: p.why_now,
    p_description: p.description,
    p_acceptance_criteria: p.acceptance_criteria,
    p_scope_kind: p.scope_kind,
    p_workspace_path: p.workspace_path,
    p_workspace_access: p.workspace_access,
    p_scope_files: p.scope_files,
    p_external_action_mode: p.external_action_mode,
    p_external_actions: p.external_actions,
    p_expected_result: p.expected_result,
    p_artifact_plan: p.artifact_plan,
    p_executor_seat_id: p.executor_seat_id,
    p_reviewer_seat_id: p.reviewer_seat_id,
    p_risks: p.risks,
    p_permissions_needed: p.permissions_needed,
    p_cost_estimate: p.cost_estimate,
    p_time_estimate: p.time_estimate,
    p_dependencies: p.dependencies,
    p_evidence_sources: p.evidence_sources,
    p_unknowns: p.unknowns,
    p_stop_conditions: p.stop_conditions,
    p_no_allow_always_ack: p.no_allow_always_ack,
  };
}
async function handleProposalCreateOrUpdate(
  admin: any, seat: any, body: any, secrets: string[], isUpdate: boolean,
): Promise<Response> {
  const proposalId = String(body?.proposal_id || "").trim();
  const payload = normalizeProposalPayload(body);
  const attemptedId = isUpdate
    ? proposalId || "missing-proposal-id"
    : payload.client_request_id || `proposal-create:${seat.id}`;
  const action = isUpdate ? "edit" : "create";
  const expectedVersion = Number(body?.expected_version);
  const expectedHash = String(body?.expected_hash || "").trim();
  if (isUpdate && (!TASK_UUID_RE.test(proposalId) ||
      !Number.isSafeInteger(expectedVersion) || expectedVersion < 1 ||
      !/^[0-9a-f]{64}$/.test(expectedHash))) {
    return proposalRejectedResponse(admin, seat, [{
      action, attemptedId,
      proposalVersion: Number.isSafeInteger(expectedVersion) ? expectedVersion : null,
      contentHash: /^[0-9a-f]{64}$/.test(expectedHash) ? expectedHash : "",
      summary: "تعديل اقتراح رُفض قبل RPC: proposal_id وexpected_version وexpected_hash الدقيقة إلزامية.",
    }], 400, {
      ok: false, error: "proposal_version_mismatch",
      detail: "proposal_id, expected_version, and the exact 64-hex expected_hash are required for edit.",
    }, "proposal_version_mismatch", secrets);
  }
  const validationErrors = validateProposalPayload(payload, !isUpdate);
  if (validationErrors.length) {
    const firstCode = validationErrors[0].code;
    return proposalRejectedResponse(admin, seat, [
      {
        action: "automated_validation", attemptedId,
        proposalVersion: isUpdate ? expectedVersion : null,
        contentHash: isUpdate ? expectedHash : "",
        summary: `التحقق الآلي للاقتراح رفض ${validationErrors.length} معيارًا صيغيًا؛ أول كود ${firstCode}. لم يُنشأ اقتراح أو مهمة.`,
      },
      {
        action, attemptedId,
        proposalVersion: isUpdate ? expectedVersion : null,
        contentHash: isUpdate ? expectedHash : "",
        summary: `${isUpdate ? "تعديل" : "إنشاء"} اقتراح رُفض بالتحقق الآلي بالكود ${firstCode}؛ لم يصل إلى الرئيس أو Ali.`,
      },
    ], 400, {
      ok: false, error: firstCode, validation_errors: validationErrors,
      detail: "Automated validation checks completeness and programmable conflicts only; president judgment is still required after it passes.",
    }, firstCode, secrets);
  }
  if (!admin || typeof admin.rpc !== "function") {
    return proposalRejectedResponse(admin, seat, [
      { action: "automated_validation", attemptedId,
        summary: "التحقق الآلي في الجسر نجح صيغيًا لكن RPC الاقتراحات غير متاح؛ لم يُنشأ شيء." },
      { action, attemptedId,
        summary: "إنشاء/تعديل اقتراح رُفض لغياب ترحيل الاقتراحات؛ لم تُنشأ مهمة." },
    ], 503, {
      ok: false, error: "task_proposals_migration_required",
      detail: "Apply supabase/task-proposals.sql in ai-team-hq before proposal actions.",
    }, "task_proposals_migration_required", secrets);
  }
  const rpcName = isUpdate
    ? "update_hq_task_proposal" : "create_hq_task_proposal";
  const args = isUpdate
    ? {
        p_proposer_seat_id: seat.id,
        p_proposal_id: proposalId,
        p_expected_version: expectedVersion,
        p_expected_hash: expectedHash,
        ...proposalRpcArgs(payload),
      }
    : {
        p_proposer_seat_id: seat.id,
        p_client_request_id: payload.client_request_id,
        ...proposalRpcArgs(payload),
      };
  const { data, error } = await admin.rpc(rpcName, args);
  if (error) {
    const parsed = parseProposalRpcError(error, secrets);
    const attempts = [];
    if (PROPOSAL_VALIDATION_CODES.has(parsed.errorCode)) {
      attempts.push({
        action: "automated_validation", attemptedId,
        proposalVersion: isUpdate ? expectedVersion : null,
        contentHash: isUpdate ? expectedHash : "",
        summary: `التحقق الآلي الخادمي للاقتراح رُفض بالكود ${parsed.errorCode}؛ لم يُنشأ اقتراح أو مهمة.`,
      });
    }
    attempts.push({
      action, attemptedId,
      proposalVersion: isUpdate ? expectedVersion : null,
      contentHash: isUpdate ? expectedHash : "",
      summary: `${isUpdate ? "تعديل" : "إنشاء"} اقتراح رُفض خادميًا بالكود ${parsed.errorCode}؛ لم يصل إلى Ali ولم تُنشأ مهمة.`,
    });
    return proposalRejectedResponse(
      admin, seat, attempts, parsed.status, parsed.body,
      parsed.errorCode, secrets);
  }
  const proposal = Array.isArray(data) ? data[0] : data;
  if (!proposal) {
    return proposalRejectedResponse(admin, seat, [{
      action, attemptedId,
      summary: "RPC الاقتراح رجع بلا صف؛ لا يُدّعى إنشاء أو تعديل ناجح.",
    }], 500, { ok: false, error: "proposal_rpc_empty_result" },
    "proposal_rpc_empty_result", secrets);
  }
  const evidence = await proposalSuccessEvidence(
    admin, proposal, ["automated_validation", action], secrets);
  return jsonResponse({
    ok: true, seat_id: seat.id, proposal,
    proposal_gate: proposalGateSummary(proposal), ...evidence,
  });
}
async function handleProposalReview(
  admin: any, seat: any, body: any, secrets: string[],
): Promise<Response> {
  const proposalId = String(body?.proposal_id || "").trim();
  const decision = String(body?.decision || "").trim();
  const expectedVersion = Number(body?.expected_version);
  const expectedHash = String(body?.expected_hash || "").trim();
  const note = proposalText(body?.note, 4000);
  const checklist = Array.isArray(body?.checklist) ? body.checklist : null;
  const attempt = {
    action: "president_review",
    attemptedId: proposalId || "missing-proposal-id",
    decision: ["pass", "changes", "reject"].includes(decision) ? decision : "",
    proposalVersion: Number.isSafeInteger(expectedVersion) ? expectedVersion : null,
    contentHash: /^[0-9a-f]{64}$/.test(expectedHash) ? expectedHash : "",
  };
  const reject = (status: number, code: string, detail: string, extra: any = {}) =>
    proposalRejectedResponse(admin, seat, [{
      ...attempt,
      summary: `مراجعة رئيس/نائب للاقتراح رُفضت بالكود ${code}؛ لم يتغير الاقتراح ولم يصل إلى Ali بتمرير جديد.`,
    }], status, { ok: false, error: code, detail, ...extra }, code, secrets);
  if (!TASK_UUID_RE.test(proposalId) ||
      !["pass", "changes", "reject"].includes(decision) ||
      !Number.isSafeInteger(expectedVersion) || expectedVersion < 1 ||
      !/^[0-9a-f]{64}$/.test(expectedHash)) {
    return reject(400, "proposal_version_mismatch",
      "proposal_id, decision pass|changes|reject, expected_version, and exact expected_hash are required.");
  }
  const checklistErrors = validateProposalChecklist(checklist, decision);
  if (checklistErrors.length) {
    return reject(400, checklistErrors[0].code,
      "President checklist must cover all 15 criteria with verdict and evidence note; pass cannot contain fail.",
      { validation_errors: checklistErrors });
  }
  if ((decision === "pass" && note.length < 3) ||
      (decision !== "pass" && note.length < 10)) {
    return reject(400, "proposal_president_reason_required",
      "Pass needs a short reason; changes/reject need specific reasons of at least 10 characters.");
  }
  if (PROPOSAL_SECRET_PATTERNS.some((pattern) => pattern.test(note))) {
    return reject(400, "proposal_secret_detected",
      "Review note contains a known secret pattern.");
  }
  if (!admin || typeof admin.rpc !== "function") {
    return reject(503, "task_proposals_migration_required",
      "Apply supabase/task-proposals.sql in ai-team-hq before proposal review.");
  }
  const { data, error } = await admin.rpc("review_hq_task_proposal", {
    p_gate_reviewer_seat_id: seat.id,
    p_proposal_id: proposalId,
    p_decision: decision,
    p_expected_version: expectedVersion,
    p_expected_hash: expectedHash,
    p_checklist: checklist,
    p_note: note,
  });
  if (error) {
    const parsed = parseProposalRpcError(error, secrets);
    return proposalRejectedResponse(admin, seat, [{
      ...attempt,
      summary: `مراجعة رئيس/نائب للاقتراح رُفضت خادميًا بالكود ${parsed.errorCode}؛ لا تمرير ولا تحويل لمهمة.`,
    }], parsed.status, parsed.body, parsed.errorCode, secrets);
  }
  const proposal = Array.isArray(data) ? data[0] : data;
  if (!proposal) {
    return reject(500, "proposal_rpc_empty_result",
      "Proposal review RPC returned no row.");
  }
  const evidence = await proposalSuccessEvidence(
    admin, proposal, ["president_review"], secrets);
  return jsonResponse({
    ok: true, seat_id: seat.id, proposal,
    proposal_gate: proposalGateSummary(proposal), ...evidence,
  });
}
async function handleProposalList(
  admin: any, seat: any, body: any, secrets: string[],
): Promise<Response> {
  const status = String(body?.status || "").trim();
  const projectId = String(body?.project_id || body?.room_id || "").trim();
  const limitRaw = Number(body?.limit);
  const limit = Number.isFinite(limitRaw)
    ? Math.max(1, Math.min(100, Math.floor(limitRaw))) : 50;
  if (status && ![
    "awaiting_president", "president_changes_requested", "president_rejected",
    "awaiting_ali", "ali_changes_requested", "ali_rejected",
    "approved_task_created",
  ].includes(status)) {
    return jsonResponse({ ok: false, error: "proposal_status_invalid" }, 400);
  }
  try {
    let query = admin.from("task_proposals").select("*")
      .order("created_at", { ascending: false });
    if (status) query = query.eq("status", status);
    if (projectId) query = query.eq("project_id", projectId);
    // مرشح الدور داخل الاستعلام نفسه قبل limit: غير الرئيس لا يجلب
    // اقتراحات الآخرين أصلًا ثم يفلترها في الذاكرة (كان حدّ limit قد
    // يبتلع اقتراحاته المشروعة خلف اقتراحات غيره). seat.id من قائمة
    // كراسي مغلقة في resolveSeat، والفلتر بعد الجلب دفاع ثانٍ فقط.
    if (seat.id !== "muse") {
      query = query.or(
        "proposer_seat_id.eq." + seat.id +
        ",gate_reviewer_seat_id.eq." + seat.id);
    }
    query = query.limit(limit);
    const { data, error } = await query;
    if (error) throw error;
    const all = data || [];
    // الرئيس Muse يرى كل الطوابير للإشراف؛ غيره يرى اقتراحاته
    // وما عُيّن مراجع بوابة له فقط. لا عضو يقرأ اقتراحات الآخرين
    // لمجرد امتلاك سر جسر، ولا قائمة تعني اعتمادًا أو استلامًا.
    const proposals = seat.id === "muse" ? all : all.filter((proposal: any) =>
      proposal.proposer_seat_id === seat.id ||
      proposal.gate_reviewer_seat_id === seat.id);
    let evidenceByProposal: Record<string, any[]> = {};
    if (proposals.length) {
      const ids = proposals.map((proposal: any) => proposal.id);
      const evidenceResult = await admin
        .from("task_proposal_evidence_events")
        .select("*")
        .in("proposal_id", ids)
        .order("occurred_at", { ascending: true })
        .limit(500);
      if (evidenceResult.error) throw evidenceResult.error;
      for (const event of evidenceResult.data || []) {
        if (!evidenceByProposal[event.proposal_id]) {
          evidenceByProposal[event.proposal_id] = [];
        }
        evidenceByProposal[event.proposal_id].push(event);
      }
    }
    return jsonResponse({
      ok: true,
      seat_id: seat.id,
      role: seat.id === "muse" ? "president_oversight" : "proposer_or_gate_reviewer",
      proposals: proposals.map((proposal: any) => ({
        ...proposal,
        evidence: evidenceByProposal[proposal.id] || [],
        proposal_gate: proposalGateSummary(proposal),
      })),
      counts: {
        awaiting_president: proposals.filter((p: any) =>
          p.status === "awaiting_president").length,
        awaiting_ali: proposals.filter((p: any) =>
          p.status === "awaiting_ali").length,
      },
      rule: "Listing is read-only. A proposal is not a task, cannot be claimed, and reaches Ali only after assigned president/deputy pass on exact version/hash.",
    });
  } catch (err) {
    const parsed = parseProposalRpcError(err, secrets);
    return jsonResponse(parsed.body, parsed.status);
  }
}


// ---------- توزيع مهام الرئيس Muse بنطاق محدد ----------
// الداخلية الآمنة وحدها تُوزع مباشرة عبر RPC president distribution؛
// التنفيذية تتحول لاقتراح المهمة الحالي ببوابة نائب مستقل ثم اعتماد
// Ali وحده. كل أفعال distribute_* لكرسي muse وحده، والتنبيه رسالة
// أصلية من Muse لا من Ali. لا اعتماد ذاتي ولا فعل خارجي هنا.
const DISTRIBUTION_ROUTING_STATUS = "توزيع مهمة من Muse الرئيس";
const EXECUTION_PROPOSAL_ROUTING_STATUS = "اقتراح تنفيذ من Muse الرئيس";
const SEAT_ID_TO_HANDLE: Record<string, string> = {
  muse: "Muse", gemini: "Gemini", chatgpt: "ChatGPT", claude: "Claude",
  instinct: "instinct1", "instinct-2": "instinct2",
  antigravity: "Antigravity",
};
const DISTRIBUTION_RPC_ERROR_STATUS: Record<string, number> = {
  distribute_muse_only: 403,
  president_task_only: 403,
  room_not_found: 404,
  task_not_found: 404,
  distribution_scope_incomplete: 400,
  distribution_client_request_id_required: 400,
  distribution_due_invalid: 400,
  distribution_lease_invalid: 400,
  distribution_reason_required: 400,
  reviewer_is_executor: 400,
  distribution_seat_not_connected: 409,
  distribution_client_request_conflict: 409,
  scope_version_mismatch: 409,
  task_closed: 409,
  distribution_reassign_after_claim_forbidden: 409,
  distribution_cancel_after_claim_forbidden: 409,
  task_cancelled_immutable: 409,
};

function distributionMuseOnly(seat: any): Response | null {
  if (seat.id === "muse") return null;
  return jsonResponse({
    ok: false,
    error: "distribute_muse_only",
    detail: "Only Muse the president may distribute tasks; other members use proposal_create and cannot distribute in the president's or Ali's name.",
  }, 403);
}
function parseDistributionRpcError(err: any, secrets: string[]) {
  const raw = String(err?.message || err?.details || err || "");
  if (/distribute_hq_internal_task|update_hq_president_task_scope|reassign_hq_president_task|cancel_hq_president_task|created_by_seat_id|distributed_by_seat_id|distribution_kind|PGRST202|does not exist|schema cache/i
      .test(raw)) {
    return {
      status: 503,
      body: {
        ok: false,
        error: "president_distribution_migration_required",
        detail: "Apply supabase/president-task-distribution.sql in ai-team-hq before president distribution; no task was distributed by the bridge.",
      },
    };
  }
  const code = Object.keys(DISTRIBUTION_RPC_ERROR_STATUS)
    .find((candidate) => raw.includes(candidate));
  if (code) {
    return {
      status: DISTRIBUTION_RPC_ERROR_STATUS[code],
      body: { ok: false, error: code },
    };
  }
  return {
    status: 500,
    body: {
      ok: false, error: "distribution_rpc_failed",
      detail: safeErrorMessage(err, secrets),
    },
  };
}
async function connectedDistributionSeats(
  admin: any, seatIds: string[], secrets: string[],
): Promise<Response | null> {
  const unique = [...new Set(seatIds.filter(Boolean))];
  const { data, error } = await admin.from("seats")
    .select("id,connection_status,enabled").in("id", unique);
  if (error) {
    return jsonResponse({
      ok: false, error: "distribution_seat_lookup_failed",
      detail: safeErrorMessage(error, secrets),
    }, 500);
  }
  const byId: Record<string, any> = {};
  for (const row of data || []) byId[row.id] = row;
  const bad = unique.filter((id) =>
    !byId[id] || byId[id].enabled !== true ||
    byId[id].connection_status !== "connected");
  if (bad.length) {
    return jsonResponse({
      ok: false,
      error: "distribution_seat_not_connected",
      detail: "Executor and reviewer must both be enabled and connected seats.",
      seat_ids: bad,
    }, 409);
  }
  return null;
}
async function insertPresidentNotification(
  admin: any, env: any, fetchFn: any, input: any, secrets: string[],
) {
  const recipients = [...new Set((input.recipients || [])
    .filter((id: string) => id && id !== "muse"))] as string[];
  const mentions = recipients
    .map((id) => SEAT_ID_TO_HANDLE[id]).filter(Boolean);
  if (input.id) {
    const { data: existing, error } = await admin.from("messages")
      .select("*").eq("id", input.id).maybeSingle();
    if (error) throw error;
    if (existing) {
      return {
        message_id: existing.id,
        already_notified: true,
        recipients: existing.recipients || recipients,
        deliveries: await originateDeliveries(admin, existing.id),
        gemini_dispatch: "not_repeated",
      };
    }
  }
  const row: any = {
    project_id: input.roomId,
    sender_type: "agent",
    sender_seat_id: "muse",
    sender_name: "Muse",
    body: String(input.body || "").trim().slice(0, MAX_ORIGINATE_CHARS),
    recipients,
    mentions,
    routing_status: input.routingStatus,
    agent_session_id: null,
    agent_exchange: recipients.length ? 1 : 0,
  };
  if (input.id) row.id = input.id;
  const { data: message, error } = await admin.from("messages")
    .insert(row).select().single();
  if (error) {
    if (input.id) {
      const { data: raced } = await admin.from("messages")
        .select("*").eq("id", input.id).maybeSingle();
      if (raced) {
        return {
          message_id: raced.id,
          already_notified: true,
          recipients: raced.recipients || recipients,
          deliveries: await originateDeliveries(admin, raced.id),
          gemini_dispatch: "not_repeated",
        };
      }
    }
    throw new Error(safeErrorMessage(error, secrets));
  }
  return {
    message_id: message.id,
    already_notified: false,
    recipients,
    deliveries: await originateDeliveries(admin, message.id),
    gemini_dispatch: await dispatchGeminiIfMentioned(
      env, fetchFn, message.id, recipients),
  };
}
function distributionPayload(body: any) {
  const input = body?.task && typeof body.task === "object"
    ? body.task : body?.proposal && typeof body.proposal === "object"
    ? body.proposal : body || {};
  const p = normalizeProposalPayload({
    ...body,
    proposal: input,
    client_request_id: body?.client_request_id ||
      input.client_request_id || input.clientRequestId,
  });
  const dueRaw = proposalPick(input, "dueAt", "due_at") || body?.due_at;
  const leaseRaw = proposalPick(
    input, "suggestedLeaseSeconds", "suggested_lease_seconds") ??
    body?.suggested_lease_seconds;
  return {
    ...p,
    scope_boundaries: proposalText(
      proposalPick(input, "scopeBoundaries", "scope_boundaries") ||
      p.scope_files, 3000),
    due_at: dueRaw ? String(dueRaw).trim() : null,
    suggested_lease_seconds: leaseRaw == null || leaseRaw === ""
      ? 3600 : Number(leaseRaw),
  };
}
function validateDistributionPayload(p: any, kind: string) {
  const errors = validateProposalPayload(p, true);
  if (kind === "internal") {
    if (p.scope_kind !== "internal" || p.workspace_path ||
        p.workspace_access !== "none" ||
        p.external_action_mode !== "none" || p.external_actions) {
      errors.push({
        code: "distribution_internal_scope_only",
        criterion: "scope_exact",
        detail: "Direct president distribution is internal only: no folder, files, or external action. Use distribute_execution_proposal for execution scope.",
      });
    }
    if (!p.scope_boundaries || p.scope_boundaries.length < 20 ||
        proposalPlaceholder(p.scope_boundaries)) {
      errors.push({
        code: "distribution_scope_incomplete",
        criterion: "scope_exact",
        detail: "scope_boundaries صريحة من 20 حرفًا على الأقل إلزامية للمهمة الداخلية.",
      });
    }
  } else if (p.scope_kind !== "execution") {
    errors.push({
      code: "distribution_execution_scope_required",
      criterion: "scope_exact",
      detail: "distribute_execution_proposal requires scope_kind=execution with explicit folder/files or declared external action; internal work uses distribute_internal.",
    });
  }
  if (p.due_at && Number.isNaN(Date.parse(p.due_at))) {
    errors.push({
      code: "distribution_due_invalid", criterion: "cost_time_dependencies",
      detail: "due_at must be an ISO timestamp in the future.",
    });
  }
  if (!Number.isSafeInteger(p.suggested_lease_seconds) ||
      p.suggested_lease_seconds < 60 || p.suggested_lease_seconds > 86400) {
    errors.push({
      code: "distribution_lease_invalid",
      criterion: "cost_time_dependencies",
      detail: "suggested_lease_seconds must be an integer from 60 to 86400.",
    });
  }
  return errors;
}
function distributionRpcArgs(p: any) {
  return {
    p_project_id: p.project_id,
    p_title: p.title,
    p_goal: p.goal,
    p_description: p.description,
    p_acceptance_criteria: p.acceptance_criteria,
    p_executor_seat_id: p.executor_seat_id,
    p_reviewer_seat_id: p.reviewer_seat_id,
    p_scope_boundaries: p.scope_boundaries,
    p_expected_result: p.expected_result,
    p_artifact_plan: p.artifact_plan,
    p_due_at: p.due_at,
    p_suggested_lease_seconds: p.suggested_lease_seconds,
    p_stop_conditions: p.stop_conditions,
    p_evidence_required: p.evidence_sources,
  };
}
function mentionHandles(seatIds: string[]): string {
  return [...new Set(seatIds)]
    .map((id) => SEAT_ID_TO_HANDLE[id] ? "@" + SEAT_ID_TO_HANDLE[id] : "")
    .filter(Boolean).join(" ");
}
async function handleDistributeInternal(
  admin: any, seat: any, body: any, secrets: string[],
  env: any, fetchFn: any, now: Date,
): Promise<Response> {
  const forbidden = distributionMuseOnly(seat);
  if (forbidden) return forbidden;
  const p = distributionPayload(body);
  const errors = validateDistributionPayload(p, "internal");
  if (errors.length) {
    return jsonResponse({
      ok: false, error: errors[0].code, validation_errors: errors,
      detail: "President distribution validation is strict: complete scope, measurable criteria, artifact/evidence/stop conditions, and no placeholders or secrets.",
    }, 400);
  }
  const seatError = await connectedDistributionSeats(
    admin, [p.executor_seat_id, p.reviewer_seat_id], secrets);
  if (seatError) return seatError;

  // حد توزيع/تنبيه ٥ في الدقيقة، مع استثناء إعادة المحاولة نفسها
  // حتى ترجع المهمة القائمة وتنبيهها الحتمي بلا نسخة ثانية.
  const { data: existingTask } = await admin.from("tasks").select("id")
    .eq("distributed_by_seat_id", "muse")
    .eq("distribution_client_request_id", p.client_request_id)
    .maybeSingle();
  if (!existingTask) {
    const windowStart = new Date(now.getTime() - ORIGINATE_RATE_WINDOW_MS)
      .toISOString();
    const recent = await admin.from("messages")
      .select("id", { count: "exact", head: true })
      .eq("sender_seat_id", "muse")
      .eq("routing_status", DISTRIBUTION_ROUTING_STATUS)
      .gte("created_at", windowStart);
    if (!recent.error && (recent.count || 0) >= ORIGINATE_RATE_LIMIT) {
      return jsonResponse({
        ok: false, error: "distribution_rate_limited",
        detail: "At most 5 president task distributions per minute.",
        retry_after_seconds: 60,
      }, 429);
    }
  }

  if (!admin || typeof admin.rpc !== "function") {
    return jsonResponse({
      ok: false, error: "president_distribution_migration_required",
      detail: "Apply supabase/president-task-distribution.sql in ai-team-hq before president distribution.",
    }, 503);
  }
  const { data, error } = await admin.rpc("distribute_hq_internal_task", {
    p_distributed_by_seat_id: "muse",
    p_client_request_id: p.client_request_id,
    ...distributionRpcArgs(p),
  });
  if (error) {
    const parsed = parseDistributionRpcError(error, secrets);
    return jsonResponse(parsed.body, parsed.status);
  }
  const task = Array.isArray(data) ? data[0] : data;
  if (!task) {
    return jsonResponse({
      ok: false, error: "distribution_rpc_empty_result",
    }, 500);
  }
  let notification: any;
  try {
    notification = await insertPresidentNotification(admin, env, fetchFn, {
      id: task.id,
      roomId: task.project_id,
      routingStatus: DISTRIBUTION_ROUTING_STATUS,
      recipients: [task.assignee_seat_id, task.reviewer_seat_id],
      body: [
        mentionHandles([task.assignee_seat_id, task.reviewer_seat_id]),
        `وزّعت عليكم مهمة داخلية آمنة من Muse الرئيس: «${task.title}».`,
        `معرف المهمة: ${task.id}`,
        `نسخة النطاق: ${task.scope_version} · المنفذ: ${task.assignee_seat_id} · المراجع المستقل: ${task.reviewer_seat_id}`,
        `النطاق المختصر: ${p.scope_boundaries}`,
        `النتيجة/artifact: ${p.expected_result} — ${p.artifact_plan}`,
        `معايير القبول: ${p.acceptance_criteria}`,
        task.due_at ? `الموعد المقترح: ${task.due_at}` : "الموعد: غير محدد",
        `lease مقترح عند الاستلام: ${task.suggested_lease_seconds || p.suggested_lease_seconds} ثانية`,
        `شروط الإيقاف: ${p.stop_conditions}`,
        "داخلية فقط: لا فولدر ولا ملفات ولا إرسال/نشر/صرف/حساب. المنفذ يستلم بقفل lease ويسلم artifact بنسخة/بصمة، والمراجع المستقل GO/NO-GO على النسخة نفسها، وأنا أجمع النتيجة لAli. أي توسيع نطاق يتوقف ويرجع لي؛ التنفيذي يحتاج اقتراحًا واعتماد Ali مرة واحدة.",
      ].join("\n"),
    }, secrets);
  } catch (err) {
    return jsonResponse({
      ok: true,
      seat_id: "muse",
      task,
      distributed_by_seat_id: "muse",
      notification: null,
      notification_warning: "distribution_notification_failed",
      notification_error: safeErrorMessage(err, secrets),
      rule: "Internal task is distributed and claimable under its exact scope; retry with the same client_request_id to retry only the deterministic notification.",
    });
  }
  return jsonResponse({
    ok: true,
    seat_id: "muse",
    task,
    distributed_by_seat_id: "muse",
    notification,
    rule: "Internal task distributed by Muse president; executor claims with a lease, submits an exact artifact version/fingerprint, independent reviewer decides GO/NO-GO, Muse summarizes for Ali. No external action is authorized by distribution.",
  });
}
async function handleDistributeExecutionProposal(
  admin: any, seat: any, body: any, secrets: string[],
  env: any, fetchFn: any,
): Promise<Response> {
  const forbidden = distributionMuseOnly(seat);
  if (forbidden) return forbidden;
  const p = distributionPayload(body);
  const errors = validateDistributionPayload(p, "execution");
  if (errors.length) {
    return jsonResponse({
      ok: false, error: errors[0].code, validation_errors: errors,
      detail: "Execution distribution is a strict proposal only; it is not claimable and Muse cannot approve it.",
    }, 400);
  }
  const seatError = await connectedDistributionSeats(
    admin, [p.executor_seat_id, p.reviewer_seat_id], secrets);
  if (seatError) return seatError;

  // إعادة استخدام اقتراح العضو الحالي حرفيًا: proposer=muse، وSQL
  // يختار نائب بوابة مستقلًا لأنه المقترح، فلا يمرر Muse اقتراحه.
  const proposalResponse = await handleProposalCreateOrUpdate(
    admin, seat, {
      ...body,
      client_request_id: p.client_request_id,
      proposal: {
        ...p,
        scope_files: p.scope_files || p.scope_boundaries,
      },
    }, secrets, false);
  const proposalBody = await proposalResponse.clone().json()
    .catch(() => null);
  if (!proposalResponse.ok || !proposalBody?.proposal) {
    return proposalResponse;
  }
  const proposal = proposalBody.proposal;
  let notification: any;
  try {
    notification = await insertPresidentNotification(admin, env, fetchFn, {
      id: proposal.id,
      roomId: proposal.project_id,
      routingStatus: EXECUTION_PROPOSAL_ROUTING_STATUS,
      recipients: [
        proposal.gate_reviewer_seat_id,
        proposal.executor_seat_id,
        proposal.reviewer_seat_id,
      ],
      body: [
        mentionHandles([
          proposal.gate_reviewer_seat_id,
          proposal.executor_seat_id,
          proposal.reviewer_seat_id,
        ]),
        `أنشأت اقتراح مهمة تنفيذية من Muse الرئيس: «${proposal.title}».`,
        `معرف الاقتراح: ${proposal.id} · نسخة ${proposal.proposal_version} · بصمة ${proposal.content_hash}`,
        `مراجع البوابة المستقل: ${proposal.gate_reviewer_seat_id} · المنفذ المقترح: ${proposal.executor_seat_id} · مراجع النتيجة: ${proposal.reviewer_seat_id}`,
        `النطاق المختصر: فولدر ${proposal.workspace_path || "لا فولدر"} · وصول ${proposal.workspace_access} · ملفات/نطاق ${proposal.scope_files || "غير مذكور"} · فعل خارجي ${proposal.external_actions || "لا شيء"}`,
        "تنبيه صريح: ده اقتراح فقط، غير قابل للاستلام، والمنفذ لا يبدأ أي شيء. لا يصل Ali إلا بعد تمرير مراجع البوابة المستقل للنسخة والبصمة نفسيهما، ولا يصبح بطاقة إلا باعتماد Ali مرة واحدة. أنا لا أعتمد توزيعي التنفيذي بنفسي.",
      ].join("\n"),
    }, secrets);
  } catch (err) {
    return jsonResponse({
      ...proposalBody,
      distributed_by_seat_id: "muse",
      notification: null,
      notification_warning: "distribution_notification_failed",
      notification_error: safeErrorMessage(err, secrets),
      rule: "Execution proposal awaits independent gate review, then Ali approval once; it is not a task and is not claimable.",
    }, proposalResponse.status);
  }
  return jsonResponse({
    ...proposalBody,
    distributed_by_seat_id: "muse",
    notification,
    rule: "Execution proposal distributed by Muse president only as a proposal: independent deputy gate first, then Ali approval once creates the task. Muse cannot approve it and nobody may claim or start it before Ali approval.",
  }, proposalResponse.status);
}
async function fetchPresidentTask(admin: any, taskId: string) {
  const { data, error } = await admin.from("tasks")
    .select("*").eq("id", taskId).maybeSingle();
  if (error) throw error;
  return data || null;
}
async function handleDistributeUpdateScope(
  admin: any, seat: any, body: any, secrets: string[],
  env: any, fetchFn: any,
): Promise<Response> {
  const forbidden = distributionMuseOnly(seat);
  if (forbidden) return forbidden;
  const taskId = String(body?.task_id || "").trim();
  const expectedVersion = Number(body?.expected_scope_version);
  if (!TASK_UUID_RE.test(taskId) ||
      !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    return jsonResponse({
      ok: false, error: "scope_version_mismatch",
      detail: "task_id and exact expected_scope_version are required.",
    }, 400);
  }
  const p = distributionPayload(body);
  // تعديل النطاق لا يحتاج client_request_id جديدًا؛ نسخة النطاق
  // المتوقعة هي حماية التكرار والسباق.
  p.client_request_id = p.client_request_id || "scope-update";
  const errors = validateDistributionPayload(p, "internal")
    .filter((error: any) =>
      error.code !== "proposal_client_request_id_required");
  if (errors.length) {
    return jsonResponse({
      ok: false, error: errors[0].code, validation_errors: errors,
    }, 400);
  }
  const seatError = await connectedDistributionSeats(
    admin, [p.executor_seat_id, p.reviewer_seat_id], secrets);
  if (seatError) return seatError;
  const { data, error } = await admin.rpc(
    "update_hq_president_task_scope", {
      p_task_id: taskId,
      p_expected_scope_version: expectedVersion,
      ...distributionRpcArgs(p),
    });
  if (error) {
    const parsed = parseDistributionRpcError(error, secrets);
    return jsonResponse(parsed.body, parsed.status);
  }
  const task = Array.isArray(data) ? data[0] : data;
  let notification: any = null;
  let notificationWarning = "";
  try {
    notification = await insertPresidentNotification(admin, env, fetchFn, {
      roomId: task.project_id,
      routingStatus: DISTRIBUTION_ROUTING_STATUS,
      recipients: [task.assignee_seat_id, task.reviewer_seat_id],
      body: [
        mentionHandles([task.assignee_seat_id, task.reviewer_seat_id]),
        `عدّلت نطاق المهمة الداخلية «${task.title}» من Muse الرئيس.`,
        `معرف المهمة: ${task.id} · نسخة النطاق الجديدة: ${task.scope_version}`,
        `النطاق المختصر الجديد: ${p.scope_boundaries}`,
        "GO والاعتماد السابقان لا يسريان، والclaim السابق توقف. لا عمل إلا باستلام جديد تحت النسخة الجديدة؛ أي تنفيذ خارجي ما زال يحتاج اقتراحًا واعتماد Ali.",
      ].join("\n"),
    }, secrets);
  } catch (err) {
    notificationWarning = safeErrorMessage(err, secrets);
  }
  return jsonResponse({
    ok: true, seat_id: "muse", task, notification,
    ...(notificationWarning
      ? { notification_warning: "distribution_notification_failed",
          notification_error: notificationWarning } : {}),
    rule: "Scope edit raised scope_version, invalidated prior GO/approval, and stopped any claim.",
  });
}
async function handleDistributeReassignOrCancel(
  admin: any, seat: any, body: any, secrets: string[],
  env: any, fetchFn: any, isCancel: boolean,
): Promise<Response> {
  const forbidden = distributionMuseOnly(seat);
  if (forbidden) return forbidden;
  const taskId = String(body?.task_id || "").trim();
  const expectedVersion = Number(body?.expected_scope_version);
  const reason = proposalText(body?.reason, 2000);
  if (!TASK_UUID_RE.test(taskId) ||
      !Number.isSafeInteger(expectedVersion) || expectedVersion < 1 ||
      reason.length < 10 || proposalPlaceholder(reason)) {
    return jsonResponse({
      ok: false, error: "distribution_reason_required",
      detail: "task_id, exact expected_scope_version, and a specific reason of at least 10 characters are required.",
    }, 400);
  }
  if (PROPOSAL_SECRET_PATTERNS.some((pattern) => pattern.test(reason))) {
    return jsonResponse({
      ok: false, error: "proposal_secret_detected",
    }, 400);
  }
  const before = await fetchPresidentTask(admin, taskId);
  if (!before) {
    return jsonResponse({ ok: false, error: "task_not_found" }, 404);
  }
  const executor = proposalText(
    proposalPick(body, "executorSeatId", "executor_seat_id"), 120);
  const reviewer = proposalText(
    proposalPick(body, "reviewerSeatId", "reviewer_seat_id"), 120);
  if (!isCancel) {
    if (!executor || !reviewer || executor === reviewer) {
      return jsonResponse({
        ok: false, error: "reviewer_is_executor",
      }, 400);
    }
    const seatError = await connectedDistributionSeats(
      admin, [executor, reviewer], secrets);
    if (seatError) return seatError;
  }
  const rpcName = isCancel
    ? "cancel_hq_president_task" : "reassign_hq_president_task";
  const args = isCancel
    ? {
        p_task_id: taskId,
        p_expected_scope_version: expectedVersion,
        p_reason: reason,
      }
    : {
        p_task_id: taskId,
        p_expected_scope_version: expectedVersion,
        p_executor_seat_id: executor,
        p_reviewer_seat_id: reviewer,
        p_reason: reason,
      };
  const { data, error } = await admin.rpc(rpcName, args);
  if (error) {
    const parsed = parseDistributionRpcError(error, secrets);
    return jsonResponse(parsed.body, parsed.status);
  }
  const task = Array.isArray(data) ? data[0] : data;
  const recipients = isCancel
    ? [before.assignee_seat_id, before.reviewer_seat_id]
    : [before.assignee_seat_id, before.reviewer_seat_id,
       task.assignee_seat_id, task.reviewer_seat_id];
  let notification: any = null;
  let notificationWarning = "";
  try {
    notification = await insertPresidentNotification(admin, env, fetchFn, {
      roomId: task.project_id,
      routingStatus: DISTRIBUTION_ROUTING_STATUS,
      recipients,
      body: [
        mentionHandles(recipients),
        isCancel
          ? `ألغيت المهمة الداخلية «${task.title}» من Muse الرئيس قبل الاستلام.`
          : `أعدت إسناد المهمة الداخلية «${task.title}» من Muse الرئيس قبل الاستلام.`,
        `معرف المهمة: ${task.id} · نسخة النطاق: ${task.scope_version} · المنفذ: ${task.assignee_seat_id || "غير مسندة"} · المراجع: ${task.reviewer_seat_id || "غير محدد"}`,
        `السبب: ${reason}`,
        isCancel
          ? "لا استلام بعد الإلغاء، والتاريخ والأدلة محفوظة بلا حذف."
          : "الإسناد السابق لا يسري؛ المنفذ الجديد وحده يستلم بقفل lease تحت نسخة النطاق الجديدة.",
      ].join("\n"),
    }, secrets);
  } catch (err) {
    notificationWarning = safeErrorMessage(err, secrets);
  }
  return jsonResponse({
    ok: true, seat_id: "muse", task, notification,
    ...(notificationWarning
      ? { notification_warning: "distribution_notification_failed",
          notification_error: notificationWarning } : {}),
    rule: isCancel
      ? "Cancelled before claim; history and evidence are preserved and the task cannot be claimed."
      : "Reassigned before claim with a new scope version and evidence; prior assignment no longer applies.",
  });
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
      action !== "originate" &&
      action !== "memory_propose" && action !== "task_claim" &&
      action !== "task_submit" && action !== "task_review" &&
      action !== "review_package_generate" &&
      action !== "task_next" && action !== "task_preflight_reject" &&
      action !== "task_execution_blocked" &&
      action !== "proposal_create" && action !== "proposal_update" &&
      action !== "proposal_list" && action !== "proposal_review" &&
      action !== "distribute_internal" &&
      action !== "distribute_execution_proposal" &&
      action !== "distribute_update_scope" &&
      action !== "distribute_reassign" &&
      action !== "distribute_cancel") {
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
    if (action === "originate") {
      return await handleOriginate(
        admin, seat, body, secrets, env, deps.fetchFn || null, nowDate(deps));
    }
    if (action === "memory_propose") return await handleMemoryPropose(admin, seat, body, secrets);
    if (action === "task_next") return await handleTaskNext(admin, seat, body, secrets);
    if (action === "task_preflight_reject") {
      return await handleTaskPreflightReject(admin, seat, body, secrets);
    }
    if (action === "task_execution_blocked") {
      return await handleTaskExecutionBlocked(admin, seat, body, secrets, nowDate(deps));
    }
    if (action === "task_claim") return await handleTaskClaim(admin, seat, body, secrets);
    if (action === "task_submit") return await handleTaskSubmit(admin, seat, body, secrets);
    if (action === "task_review") return await handleTaskReview(admin, seat, body, secrets);
    if (action === "review_package_generate") {
      return await handleReviewPackageGenerate(admin, seat, body, secrets);
    }
    if (action === "proposal_create") return await handleProposalCreateOrUpdate(admin, seat, body, secrets, false);
    if (action === "proposal_update") return await handleProposalCreateOrUpdate(admin, seat, body, secrets, true);
    if (action === "proposal_list") return await handleProposalList(admin, seat, body, secrets);
    if (action === "distribute_internal") {
      return await handleDistributeInternal(
        admin, seat, body, secrets, env, deps.fetchFn || null, nowDate(deps));
    }
    if (action === "distribute_execution_proposal") {
      return await handleDistributeExecutionProposal(
        admin, seat, body, secrets, env, deps.fetchFn || null);
    }
    if (action === "distribute_update_scope") {
      return await handleDistributeUpdateScope(
        admin, seat, body, secrets, env, deps.fetchFn || null);
    }
    if (action === "distribute_reassign") {
      return await handleDistributeReassignOrCancel(
        admin, seat, body, secrets, env, deps.fetchFn || null, false);
    }
    if (action === "distribute_cancel") {
      return await handleDistributeReassignOrCancel(
        admin, seat, body, secrets, env, deps.fetchFn || null, true);
    }
    if (action === "proposal_review") return await handleProposalReview(admin, seat, body, secrets);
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
