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
//   POST { action: "claim", delivery_id? }
//     حجز ذري لأقدم تسليم Muse منتظر/فاشل (أو تسليم محدد) إلى
//     processing مع attempts+1 وnotified_at، وإرجاع الرسالة وغرفتها
//     وآخر رسائلها. تسليم processing عالق أكثر من ١٠ دقائق يُسترد.
//     سقف المحاولات ٥، وبعدها failed بسبب attempts_exhausted.
//
//   POST { action: "reply", delivery_id, body }
//     إدخال رد Muse في نفس الغرفة وتعليم التسليم replied مع
//     reply_message_id. لا يقبل إلا تسليمًا محجوزًا processing،
//     وإعادة النداء بعد النجاح ترجع المعرّف نفسه بلا رد مكرر.
//
//   POST { action: "fail", delivery_id, error }
//     تعليم تسليم pending/processing فاشلًا بسبب آمن مختصر.
//
// الأفعال المحمية تتطلب ترويسة x-muse-bridge-secret مطابقة لسر
// MUSE_BRIDGE_SECRET في أسرار Edge Functions. يضبطه Ali بنفسه
// هناك وفي خزنة Muse الآمنة؛ لا يُكتب في كود أو شات أو سجل،
// ولا يرجع في أي رد. SUPABASE_URL وSUPABASE_SERVICE_ROLE_KEY
// يصلان تلقائيًا من بيئة Supabase ولا يغادران الخادم.
//
// verify_jwt=false في config.toml مقصود: حالة status عامة بلا
// محتوى حتى يستطيع الخطاف فحصها، والدالة نفسها تفرض سر الجسر
// على كل فعل يقرأ محتوى أو يكتب. لا نشر من هنا؛ خطوات النشر
// والسر واختبار القبول في supabase/SETUP.md وADAPTERS.md.

// @ts-ignore: Deno global موجود في بيئة Supabase Edge Functions
const denoEnv = typeof Deno !== "undefined" ? Deno.env : null;

const SEAT_ID = "muse";
const ADAPTER = "muse-bridge";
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
    .replace(/(authorization|x-muse-bridge-secret|apikey)\s*[:=]\s*\S+/gi, "$1: [محذوف]")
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
        "authorization, x-client-info, apikey, content-type, x-muse-bridge-secret",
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
    SUPABASE_URL: denoEnv?.get("SUPABASE_URL") || "",
    SUPABASE_SERVICE_ROLE_KEY: serverKeyFromEnv(),
  };
}

function nowDate(deps: any): Date {
  const value = typeof deps.now === "function" ? deps.now() : new Date();
  return value instanceof Date ? value : new Date(value);
}

function museDeliveries(admin: any, columns = "*", options?: any) {
  // ترتيب supabase-js الملزم: select أولًا ثم الفلاتر؛ from().eq()
  // ليست واجهة حقيقية وكانت ستكسر الدالة عند أول نداء حي.
  return admin.from("message_deliveries")
    .select(columns, options)
    .eq("seat_id", SEAT_ID)
    .eq("adapter", ADAPTER);
}

async function fetchDelivery(admin: any, deliveryId: string) {
  const { data, error } = await museDeliveries(admin, "*")
    .eq("id", deliveryId)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

async function handleStatus(admin: any, configured: boolean): Promise<Response> {
  const pendingCountQuery = await museDeliveries(
    admin, "id", { count: "exact", head: true })
    .in("status", ["pending", "failed"]);
  if (pendingCountQuery.error) throw pendingCountQuery.error;

  const processingCountQuery = await museDeliveries(
    admin, "id", { count: "exact", head: true })
    .eq("status", "processing");
  if (processingCountQuery.error) throw processingCountQuery.error;

  const oldestQuery = await museDeliveries(admin, "id,message_id,created_at")
    .in("status", ["pending", "failed"])
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (oldestQuery.error) throw oldestQuery.error;

  const latestQuery = await museDeliveries(admin, "id,message_id,created_at")
    .in("status", ["pending", "failed"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (latestQuery.error) throw latestQuery.error;

  const latest = latestQuery.data || null;
  return jsonResponse({
    ok: true,
    configured,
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
  });
}

async function markExhausted(admin: any, candidate: any, staleBeforeIso: string) {
  let query = admin.from("message_deliveries")
    .update({ status: "failed", last_error: "attempts_exhausted" })
    .eq("id", candidate.id)
    .eq("seat_id", SEAT_ID)
    .eq("adapter", ADAPTER)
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
    .eq("seat_id", SEAT_ID)
    .eq("adapter", ADAPTER)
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

async function claimContext(admin: any, delivery: any, secrets: string[]) {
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

    return jsonResponse({
      ok: true,
      delivery,
      message,
      room: room || null,
      recent_messages: recentMessages,
    });
  } catch (err) {
    // الحجز نجح وقراءة السياق فشلت: علّم فاشلًا بسبب آمن بدل ترك
    // التسليم processing صامتًا، فيظهر الفشل ويُعاد ضمن سقف المحاولات.
    const safe = safeErrorMessage(err, secrets);
    await admin.from("message_deliveries")
      .update({ status: "failed", last_error: safe })
      .eq("id", delivery.id)
      .eq("status", "processing");
    return jsonResponse(
      { ok: false, error: "claim_context_failed", detail: safe, delivery_id: delivery.id },
      500,
    );
  }
}

async function handleClaim(
  admin: any,
  body: any,
  deps: any,
  secrets: string[],
): Promise<Response> {
  const now = nowDate(deps);
  const nowIso = now.toISOString();
  const staleBeforeIso = new Date(now.getTime() - STALE_PROCESSING_MS).toISOString();
  const deliveryId = String(body?.delivery_id || "").trim();

  if (deliveryId) {
    const candidate = await fetchDelivery(admin, deliveryId);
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
      await markExhausted(admin, candidate, staleBeforeIso);
      return jsonResponse({
        ok: false,
        error: "attempts_exhausted",
        delivery_id: candidate.id,
      }, 409);
    }
    const claimed = await tryClaim(admin, candidate, nowIso, staleBeforeIso);
    if (!claimed) {
      const current = await fetchDelivery(admin, deliveryId);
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
    return claimContext(admin, claimed, secrets);
  }

  const waitingQuery = await museDeliveries(admin, "*")
    .in("status", ["pending", "failed"])
    .order("created_at", { ascending: true })
    .limit(20);
  if (waitingQuery.error) throw waitingQuery.error;

  const staleQuery = await museDeliveries(admin, "*")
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
      await markExhausted(admin, candidate, staleBeforeIso);
      continue;
    }
    const claimed = await tryClaim(admin, candidate, nowIso, staleBeforeIso);
    if (claimed) return claimContext(admin, claimed, secrets);
    // عامل آخر سبقنا لهذا الصف؛ جرّب التالي بدل إعلان فراغ كاذب.
  }

  return jsonResponse({ ok: true, empty: true });
}

async function finalizeReply(admin: any, delivery: any, replyMessageId: string) {
  const { data, error } = await admin.from("message_deliveries")
    .update({
      status: "replied",
      replied_at: new Date().toISOString(),
      reply_message_id: replyMessageId,
      last_error: "",
    })
    .eq("id", delivery.id)
    .eq("seat_id", SEAT_ID)
    .eq("adapter", ADAPTER)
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

  const delivery = await fetchDelivery(admin, deliveryId);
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
    const finalized = await finalizeReply(admin, delivery, delivery.reply_message_id);
    if (finalized) {
      return jsonResponse({
        ok: true,
        recovered: true,
        delivery_id: delivery.id,
        reply_message_id: delivery.reply_message_id,
      });
    }
    const current = await fetchDelivery(admin, deliveryId);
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

  const { data: reply, error: replyError } = await admin
    .from("messages")
    .insert({
      project_id: message.project_id,
      sender_type: "agent",
      sender_seat_id: SEAT_ID,
      sender_name: "Muse",
      body: replyBody,
      recipients: parseAgentMentions(replyBody, SEAT_ID).recipients,
      mentions: parseAgentMentions(replyBody, SEAT_ID).mentions,
      routing_status: "رد Muse عبر الجسر",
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
    const finalized = await finalizeReply(admin, delivery, reply.id);
    if (finalized) {
      // منشن Muse لـGemini يصحّيه من الخادم مباشرة، لا انتظار لمتصفح Ali.
      const parsed = parseAgentMentions(replyBody, SEAT_ID);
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
  const current = await fetchDelivery(admin, deliveryId);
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
  body: any,
  secrets: string[],
): Promise<Response> {
  const deliveryId = String(body?.delivery_id || "").trim();
  if (!deliveryId) return jsonResponse({ ok: false, error: "delivery_id_required" }, 400);
  const safe = safeErrorMessage(body?.error || "bridge_failed", secrets);

  const delivery = await fetchDelivery(admin, deliveryId);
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
    .eq("seat_id", SEAT_ID)
    .eq("adapter", ADAPTER)
    .in("status", ["pending", "processing"])
    .select();
  if (error) throw error;
  if (!data || !data.length) {
    const current = await fetchDelivery(admin, deliveryId);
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

export async function handleRequest(req: Request, deps: any = {}): Promise<Response> {
  if (req.method === "OPTIONS") return jsonResponse({ ok: true });
  if (req.method !== "GET" && req.method !== "POST") {
    return jsonResponse({ ok: false, error: "method_not_allowed" }, 405);
  }

  const env = readEnv(deps);
  const secrets = [env.MUSE_BRIDGE_SECRET, env.SUPABASE_SERVICE_ROLE_KEY];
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
      return await handleStatus(admin, !!env.MUSE_BRIDGE_SECRET);
    } catch (err) {
      return jsonResponse({
        ok: false,
        configured: !!env.MUSE_BRIDGE_SECRET,
        error: "status_failed",
        detail: safeErrorMessage(err, secrets),
      }, 500);
    }
  }

  if (action !== "claim" && action !== "reply" && action !== "fail") {
    return jsonResponse({
      ok: false,
      error: action ? "unknown_action" : "action_required",
    }, 400);
  }

  // من هنا كل فعل يقرأ محتوى أو يكتب، فسر الجسر شرط قبل أي عميل
  // قاعدة بيانات أو استعلام. غياب السر يعني الجسر غير مضبوط أصلًا.
  if (!env.MUSE_BRIDGE_SECRET) {
    return jsonResponse({ ok: false, error: "bridge_not_configured" }, 503);
  }
  const provided = req.headers.get("x-muse-bridge-secret") || "";
  if (!timingSafeEqual(provided, env.MUSE_BRIDGE_SECRET)) {
    return jsonResponse({ ok: false, error: "unauthorized" }, 401);
  }
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return jsonResponse({ ok: false, error: "server_not_configured" }, 503);
  }

  try {
    const admin = await createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
    if (action === "claim") return await handleClaim(admin, body, deps, secrets);
    if (action === "reply") return await handleReply(admin, body, secrets, env, deps.fetchFn || null);
    return await handleFail(admin, body, secrets);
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
