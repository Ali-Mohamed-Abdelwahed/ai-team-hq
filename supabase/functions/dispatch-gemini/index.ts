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

const MEMORY_KIND_LABELS: Record<string, string> = {
  decision: "قرار معتمد",
  fact: "حقيقة معتمدة",
  open_question: "سؤال مفتوح",
};

export function buildGeminiRequest(input: {
  roomName: string;
  roomDescription?: string;
  roomGoal?: string;
  roomRules?: string;
  recent: { senderName: string; body: string }[];
  // ذاكرة الغرفة المعتمدة من Ali وحده (قرار/حقيقة/سؤال مفتوح).
  // المقترح غير المعتمد لا يصل هنا أصلًا.
  roomMemory?: { kind: string; body: string }[];
  aliMessage: string;
}) {
  const memory = (input.roomMemory || []).filter((m) => m && m.body);
  const memoryBlock = memory.length
    ? "ذاكرة الغرفة المعتمدة (اعتمدها Ali، وهي محسومة):\n" +
      ["decision", "fact", "open_question"]
        .flatMap((kind) => memory.filter((m) => m.kind === kind))
        .map((m) => `- [${MEMORY_KIND_LABELS[m.kind] || m.kind}] ${String(m.body).slice(0, 500)}`)
        .join("\n")
    : "";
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
      // ذاكرة الغرفة المعتمدة: أحدث ٣٠ عنصرًا، الأقدم فالأحدث.
      // قبل تشغيل room-memory.sql قد يغيب الجدول؛ عندها ذاكرة فارغة
      // والرد يمشي عاديًا، فالنشر يسبق SQL بأمان.
      let roomMemory: { kind: string; body: string }[] = [];
      try {
        const { data: memoryRows, error: memoryError } = await admin
          .from("room_memory")
          .select("kind,body,created_at")
          .eq("project_id", message.project_id)
          .eq("status", "approved")
          .order("created_at", { ascending: false })
          .limit(30);
        if (!memoryError && Array.isArray(memoryRows)) {
          roomMemory = memoryRows.slice().reverse()
            .map((r: any) => ({ kind: r.kind, body: r.body }));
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
