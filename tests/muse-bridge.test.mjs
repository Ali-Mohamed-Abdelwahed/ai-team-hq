import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { handleRequest, parseReportRequest, normalizeMemoryBody } from "../supabase/functions/muse-bridge/index.ts";
import { buildGeminiRequest } from "../supabase/functions/dispatch-gemini/index.ts";

const SECRET = "test-bridge-secret-123";
const AG_SECRET = "test-antigravity-secret-789";
const SERVICE = "test-service-key-456";
const NOW = new Date("2026-12-24T12:00:00.000Z");

function clone(value) {
  return value == null ? value : structuredClone(value);
}

class Query {
  constructor(db, table) {
    this.db = db;
    this.table = table;
    this.op = "select";
    this.payload = null;
    this.filters = [];
    this.orders = [];
    this.limitN = null;
    this.countHead = false;
  }
  select(_cols, opts = {}) {
    if (this.op === "select") this.countHead = !!opts.head;
    return this;
  }
  insert(payload) { this.op = "insert"; this.payload = payload; return this; }
  update(payload) { this.op = "update"; this.payload = payload; return this; }
  delete() { this.op = "delete"; return this; }
  eq(col, value) { this.filters.push((r) => r[col] === value); return this; }
  in(col, values) { this.filters.push((r) => values.includes(r[col])); return this; }
  lt(col, value) { this.filters.push((r) => String(r[col] || "") < String(value)); return this; }
  gte(col, value) { this.filters.push((r) => String(r[col] || "") >= String(value)); return this; }
  order(col, opts = {}) {
    this.orders.push({ col, ascending: opts.ascending !== false });
    return this;
  }
  limit(n) { this.limitN = n; return this; }
  matched() {
    let rows = this.db[this.table].filter((row) =>
      this.filters.every((fn) => fn(row)));
    for (const { col, ascending } of [...this.orders].reverse()) {
      rows = rows.slice().sort((a, b) =>
        String(a[col]).localeCompare(String(b[col])) * (ascending ? 1 : -1));
    }
    if (this.limitN != null) rows = rows.slice(0, this.limitN);
    return rows;
  }
  execute() {
    if (this.op === "insert") {
      const row = {
        id: `${this.table}-${++this.db.seq}`,
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString(),
        ...clone(this.payload),
      };
      this.db[this.table].push(row);
      return { data: [clone(row)], error: null };
    }
    const rows = this.matched();
    if (this.op === "update") {
      if (this.db.onUpdate) {
        const forced = this.db.onUpdate(this.table, this.payload, rows);
        if (forced) return forced;
      }
      for (const row of rows) {
        Object.assign(row, clone(this.payload));
        row.updated_at = NOW.toISOString();
      }
      return { data: clone(rows), error: null };
    }
    if (this.op === "delete") {
      const ids = new Set(rows.map((r) => r.id));
      this.db[this.table] = this.db[this.table].filter((r) => !ids.has(r.id));
      return { data: clone(rows), error: null };
    }
    if (this.countHead) return { data: null, count: rows.length, error: null };
    return { data: clone(rows), error: null };
  }
  async maybeSingle() {
    const result = this.execute();
    if (result.error) return result;
    return { data: result.data?.[0] || null, error: null };
  }
  async single() {
    const result = this.execute();
    if (result.error) return result;
    if (!result.data?.length) {
      return { data: null, error: { message: "row not found" } };
    }
    return { data: result.data[0], error: null };
  }
  then(resolve, reject) {
    return Promise.resolve().then(() => this.execute()).then(resolve, reject);
  }
}

function makeDb(overrides = {}) {
  const db = {
    seq: 100,
    projects: [{
      id: "general", name: "المجلس العام", description: "وصف",
      goal: "هدف", rules: "قواعد", status: "نشط",
    }],
    messages: [{
      id: "msg-1", project_id: "general", sender_type: "ali",
      sender_seat_id: null, sender_name: "Ali", body: "@Muse اتوصل صح",
      recipients: ["muse"], mentions: ["Muse"],
      routing_status: "اتسجلت في الغرفة",
      created_at: "2026-12-24T11:30:00.000Z",
    }],
    message_deliveries: [{
      id: "del-1", message_id: "msg-1", seat_id: "muse",
      adapter: "muse-bridge", status: "pending", attempts: 0,
      last_error: "", notified_at: null, replied_at: null,
      reply_message_id: null,
      created_at: "2026-12-24T11:30:00.000Z",
      updated_at: "2026-12-24T11:30:00.000Z",
    }],
    onUpdate: null,
    ...overrides,
  };
  // واجهة from في supabase-js الحقيقية لا تعرض eq قبل select؛
  // المحاكاة صارمة هنا حتى لا يمر ترتيب استعلام يكسر الدالة حيًا.
  db.client = {
    from: (table) => {
      const query = new Query(db, table);
      return {
        select: (cols, opts) => query.select(cols, opts),
        insert: (payload) => query.insert(payload),
        update: (payload) => query.update(payload),
        delete: () => query.delete(),
      };
    },
  };
  return db;
}

function deps(db, envOverrides = {}, extra = {}) {
  return {
    env: {
      MUSE_BRIDGE_SECRET: SECRET,
      ANTIGRAVITY_BRIDGE_SECRET: AG_SECRET,
      SUPABASE_URL: "https://example.invalid",
      SUPABASE_SERVICE_ROLE_KEY: SERVICE,
      ...envOverrides,
    },
    createClient: async () => db.client,
    now: () => NOW,
    ...extra,
  };
}

// تسليم Instinct ١ أقدم من تسليم Muse الافتراضي، حتى يثبت أن حجز
// كل كرسي لا يسرق الأقدم عالميًا بل الأقدم داخل طابوره هو فقط.
function addInstinctDelivery(db, overrides = {}) {
  db.messages.push({
    id: "msg-instinct", project_id: "general", sender_type: "ali",
    sender_seat_id: null, sender_name: "Ali", body: "@instinct1 راجع الخطة",
    recipients: ["instinct"], mentions: ["instinct1"],
    routing_status: "اتسجلت في الغرفة",
    created_at: "2026-12-24T11:20:00.000Z",
  });
  db.message_deliveries.push({
    id: "del-instinct", message_id: "msg-instinct", seat_id: "instinct",
    adapter: "email", status: "pending", attempts: 0,
    last_error: "", notified_at: null, replied_at: null,
    reply_message_id: null,
    created_at: "2026-12-24T11:20:00.000Z",
    updated_at: "2026-12-24T11:20:00.000Z",
    ...overrides,
  });
}

// تسليم Instinct ٢ بنفس adapter email بتاع Instinct ١ عمدًا، وأقدم
// منه، حتى يثبت أن العزل بالكرسي وحده لا بالـadapter.
function addInstinct2Delivery(db, overrides = {}) {
  db.messages.push({
    id: "msg-instinct-2", project_id: "general", sender_type: "ali",
    sender_seat_id: null, sender_name: "Ali", body: "@instinct2 دقق الأرقام",
    recipients: ["instinct-2"], mentions: ["instinct2"],
    routing_status: "اتسجلت في الغرفة",
    created_at: "2026-12-24T11:15:00.000Z",
  });
  db.message_deliveries.push({
    id: "del-instinct-2seat", message_id: "msg-instinct-2",
    seat_id: "instinct-2", adapter: "email", status: "pending",
    attempts: 0, last_error: "", notified_at: null, replied_at: null,
    reply_message_id: null,
    created_at: "2026-12-24T11:15:00.000Z",
    updated_at: "2026-12-24T11:15:00.000Z",
    ...overrides,
  });
}

function req(body, headers = {}, method = "POST") {
  return new Request("https://example.invalid/functions/v1/muse-bridge", {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: method === "POST" ? JSON.stringify(body) : undefined,
  });
}
const auth = { "x-muse-bridge-secret": SECRET };

test("status GET is public and content-free", async () => {
  const db = makeDb();
  db.message_deliveries.push(
    { id: "del-2", message_id: "msg-2", seat_id: "muse", adapter: "muse-bridge", status: "failed", attempts: 1, created_at: "2026-12-24T11:40:00.000Z", updated_at: "2026-12-24T11:40:00.000Z" },
    { id: "del-3", message_id: "msg-3", seat_id: "muse", adapter: "muse-bridge", status: "processing", attempts: 1, created_at: "2026-12-24T11:50:00.000Z", updated_at: "2026-12-24T11:50:00.000Z" },
    { id: "del-x", message_id: "msg-x", seat_id: "gemini", adapter: "gemini-api", status: "pending", attempts: 0, created_at: "2026-12-24T11:55:00.000Z", updated_at: "2026-12-24T11:55:00.000Z" },
  );
  const res = await handleRequest(req(null, {}, "GET"), deps(db));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(body, {
    ok: true,
    configured: true,
    pending_count: 2,
    processing_count: 1,
    oldest_pending_at: "2026-12-24T11:30:00.000Z",
    latest_pending: {
      delivery_id: "del-2",
      message_id: "msg-2",
      created_at: "2026-12-24T11:40:00.000Z",
    },
    instinct_pending_count: 0,
    instinct_processing_count: 0,
    instinct_latest_pending: null,
    instinct2_pending_count: 0,
    instinct2_processing_count: 0,
    instinct2_latest_pending: null,
    antigravity_configured: true,
    antigravity_pending_count: 0,
    antigravity_processing_count: 0,
    antigravity_latest_pending: null,
  });
  const raw = JSON.stringify(body);
  assert.ok(!raw.includes("اتوصل"));
  assert.ok(!raw.includes("المجلس"));
  assert.ok(!raw.includes(SECRET));
});

test("status POST without configured secret reports configured=false", async () => {
  const db = makeDb();
  const res = await handleRequest(
    req({ action: "status" }),
    deps(db, { MUSE_BRIDGE_SECRET: "" }),
  );
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.configured, false);
  assert.equal(body.pending_count, 1);
});

test("claim rejects missing and wrong bridge secret", async () => {
  const db = makeDb();
  for (const headers of [{}, { "x-muse-bridge-secret": "wrong" }]) {
    const res = await handleRequest(req({ action: "claim" }, headers), deps(db));
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error, "unauthorized");
  }
  assert.equal(db.message_deliveries[0].status, "pending");
  assert.equal(db.message_deliveries[0].attempts, 0);
});

test("protected action with missing env secret is 503 bridge_not_configured", async () => {
  const db = makeDb();
  const res = await handleRequest(
    req({ action: "claim" }, auth),
    deps(db, { MUSE_BRIDGE_SECRET: "" }),
  );
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error, "bridge_not_configured");
});

test("claim takes oldest pending and returns message, room, max 8 recent", async () => {
  const db = makeDb();
  db.messages.push({
    id: "msg-0", project_id: "general", sender_type: "ali",
    sender_name: "Ali", body: "أقدم", recipients: ["muse"], mentions: [],
    created_at: "2026-12-24T11:00:00.000Z",
  });
  db.message_deliveries.unshift({
    id: "del-0", message_id: "msg-0", seat_id: "muse",
    adapter: "muse-bridge", status: "pending", attempts: 0,
    last_error: "old", created_at: "2026-12-24T11:00:00.000Z",
    updated_at: "2026-12-24T11:00:00.000Z",
  });
  for (let i = 0; i < 10; i++) {
    db.messages.push({
      id: `recent-${i}`, project_id: "general", sender_type: "agent",
      sender_name: "Muse", body: `سياق ${i}`, recipients: [], mentions: [],
      created_at: `2026-12-24T11:1${i}:00.000Z`,
    });
  }
  const res = await handleRequest(req({ action: "claim" }, auth), deps(db));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.delivery.id, "del-0");
  assert.equal(body.delivery.status, "processing");
  assert.equal(body.delivery.attempts, 1);
  assert.equal(body.delivery.notified_at, NOW.toISOString());
  assert.equal(body.delivery.last_error, "");
  assert.equal(body.message.id, "msg-0");
  assert.equal(body.room.id, "general");
  assert.equal(body.recent_messages.length, 8);
  assert.ok(body.recent_messages.every((m) => m.id !== "msg-0"));
});

test("claim specified failed delivery; empty queue is honest", async () => {
  const db = makeDb();
  db.message_deliveries[0].status = "failed";
  db.message_deliveries[0].attempts = 2;
  let res = await handleRequest(
    req({ action: "claim", delivery_id: "del-1" }, auth), deps(db));
  let body = await res.json();
  assert.equal(body.delivery.attempts, 3);
  assert.equal(body.delivery.status, "processing");

  const emptyDb = makeDb({ message_deliveries: [] });
  res = await handleRequest(req({ action: "claim" }, auth), deps(emptyDb));
  body = await res.json();
  assert.deepEqual(body, { ok: true, empty: true });
});

test("stale processing is reclaimed, fresh processing conflicts", async () => {
  const db = makeDb();
  Object.assign(db.message_deliveries[0], {
    status: "processing", attempts: 1,
    updated_at: "2026-12-24T11:49:59.000Z",
  });
  let res = await handleRequest(
    req({ action: "claim", delivery_id: "del-1" }, auth), deps(db));
  let body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.delivery.attempts, 2);

  const freshDb = makeDb();
  Object.assign(freshDb.message_deliveries[0], {
    status: "processing", attempts: 1,
    updated_at: "2026-12-24T11:55:00.000Z",
  });
  res = await handleRequest(
    req({ action: "claim", delivery_id: "del-1" }, auth), deps(freshDb));
  body = await res.json();
  assert.equal(res.status, 409);
  assert.equal(body.error, "already_processing");
});

test("attempts-exhausted oldest is failed and does not block queue", async () => {
  const db = makeDb();
  Object.assign(db.message_deliveries[0], { attempts: 5, status: "failed" });
  db.messages.push({
    id: "msg-2", project_id: "general", sender_type: "ali",
    sender_name: "Ali", body: "التالي", recipients: ["muse"], mentions: [],
    created_at: "2026-12-24T11:45:00.000Z",
  });
  db.message_deliveries.push({
    id: "del-2", message_id: "msg-2", seat_id: "muse",
    adapter: "muse-bridge", status: "pending", attempts: 0,
    created_at: "2026-12-24T11:45:00.000Z",
    updated_at: "2026-12-24T11:45:00.000Z",
  });
  const res = await handleRequest(req({ action: "claim" }, auth), deps(db));
  const body = await res.json();
  assert.equal(body.delivery.id, "del-2");
  assert.equal(db.message_deliveries[0].status, "failed");
  assert.equal(db.message_deliveries[0].last_error, "attempts_exhausted");
});

test("reply inserts Muse message, marks replied, and is idempotent", async () => {
  const db = makeDb();
  await handleRequest(req({ action: "claim" }, auth), deps(db));
  let res = await handleRequest(
    req({ action: "reply", delivery_id: "del-1", body: "  وصلت يا هندسة  " }, auth),
    deps(db),
  );
  let body = await res.json();
  assert.equal(res.status, 200);
  const replies = db.messages.filter((m) => m.sender_seat_id === "muse");
  assert.equal(replies.length, 1);
  assert.equal(replies[0].body, "وصلت يا هندسة");
  assert.equal(replies[0].project_id, "general");
  assert.equal(replies[0].sender_type, "agent");
  assert.equal(replies[0].sender_name, "Muse");
  assert.equal(replies[0].routing_status, "رد Muse عبر الجسر");
  assert.equal(db.message_deliveries[0].status, "replied");
  assert.equal(db.message_deliveries[0].reply_message_id, replies[0].id);
  assert.equal(body.reply_message_id, replies[0].id);

  res = await handleRequest(
    req({ action: "reply", delivery_id: "del-1", body: "رد مكرر" }, auth),
    deps(db),
  );
  body = await res.json();
  assert.equal(body.already_replied, true);
  assert.equal(body.reply_message_id, replies[0].id);
  assert.equal(db.messages.filter((m) => m.sender_seat_id === "muse").length, 1);

  res = await handleRequest(
    req({ action: "claim", delivery_id: "del-1" }, auth), deps(db));
  body = await res.json();
  assert.equal(body.already_replied, true);
});

test("reply requires claim and valid body", async () => {
  const db = makeDb();
  let res = await handleRequest(
    req({ action: "reply", delivery_id: "del-1", body: "بدري" }, auth), deps(db));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, "delivery_not_claimed");
  assert.equal(db.messages.length, 1);

  db.message_deliveries[0].status = "processing";
  for (const bad of ["", "   ", "x".repeat(8001)]) {
    res = await handleRequest(
      req({ action: "reply", delivery_id: "del-1", body: bad }, auth), deps(db));
    assert.equal(res.status, 400);
  }
  assert.equal(db.messages.length, 1);
});

test("partial reply failure recovers without duplicate", async () => {
  const db = makeDb();
  await handleRequest(req({ action: "claim" }, auth), deps(db));
  let failOnce = true;
  db.onUpdate = (_table, payload) => {
    if (failOnce && payload.status === "replied") {
      failOnce = false;
      return { data: null, error: { message: `db down ${SECRET}` } };
    }
    return null;
  };
  let res = await handleRequest(
    req({ action: "reply", delivery_id: "del-1", body: "رد واحد" }, auth), deps(db));
  let body = await res.json();
  assert.equal(res.status, 500);
  assert.equal(body.error, "reply_recorded_delivery_update_failed");
  assert.equal(body.retry_reply_to_finalize, true);
  assert.ok(!JSON.stringify(body).includes(SECRET));
  assert.equal(db.messages.filter((m) => m.sender_seat_id === "muse").length, 1);
  assert.equal(db.message_deliveries[0].status, "processing");
  assert.ok(db.message_deliveries[0].reply_message_id);

  db.onUpdate = null;
  res = await handleRequest(
    req({ action: "reply", delivery_id: "del-1", body: "رد واحد" }, auth), deps(db));
  body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.recovered, true);
  assert.equal(db.message_deliveries[0].status, "replied");
  assert.equal(db.messages.filter((m) => m.sender_seat_id === "muse").length, 1);
});

test("fail marks processing failed and scrubs secrets", async () => {
  const db = makeDb();
  db.message_deliveries[0].status = "processing";
  const res = await handleRequest(
    req({
      action: "fail", delivery_id: "del-1",
      error: `boom ${SECRET} ${SERVICE} Bearer abc.def`,
    }, auth),
    deps(db),
  );
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(db.message_deliveries[0].status, "failed");
  assert.ok(!db.message_deliveries[0].last_error.includes(SECRET));
  assert.ok(!db.message_deliveries[0].last_error.includes(SERVICE));
  assert.ok(!JSON.stringify(body).includes(SECRET));
});

test("CORS preflight allows bridge secret header; unknown action rejected", async () => {
  const db = makeDb();
  let res = await handleRequest(req(null, {}, "OPTIONS"), deps(db));
  assert.equal(res.status, 200);
  assert.match(res.headers.get("access-control-allow-headers"), /x-muse-bridge-secret/);
  assert.match(res.headers.get("access-control-allow-methods"), /GET/);

  res = await handleRequest(req({ action: "nope" }, auth), deps(db));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "unknown_action");
});

// ---------- كرسي Instinct ١ عبر جسر Gmail ----------
test("status includes instinct counts without changing muse fields", async () => {
  const db = makeDb();
  addInstinctDelivery(db);
  db.message_deliveries.push(
    { id: "del-instinct-2", message_id: "msg-i2", seat_id: "instinct", adapter: "email", status: "failed", attempts: 1, created_at: "2026-12-24T11:25:00.000Z", updated_at: "2026-12-24T11:25:00.000Z" },
    { id: "del-instinct-3", message_id: "msg-i3", seat_id: "instinct", adapter: "email", status: "processing", attempts: 1, created_at: "2026-12-24T11:26:00.000Z", updated_at: "2026-12-24T11:26:00.000Z" },
    // نفس الكرسي بـadapter غلط لا يُحسب: التقييد بالكرسي وadapter معًا.
    { id: "del-instinct-x", message_id: "msg-ix", seat_id: "instinct", adapter: "browser-relay", status: "pending", attempts: 0, created_at: "2026-12-24T11:27:00.000Z", updated_at: "2026-12-24T11:27:00.000Z" },
  );
  const res = await handleRequest(req(null, {}, "GET"), deps(db));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.pending_count, 1);
  assert.equal(body.processing_count, 0);
  assert.equal(body.latest_pending.delivery_id, "del-1");
  assert.equal(body.instinct_pending_count, 2);
  assert.equal(body.instinct_processing_count, 1);
  assert.deepEqual(body.instinct_latest_pending, {
    delivery_id: "del-instinct-2",
    message_id: "msg-i2",
    created_at: "2026-12-24T11:25:00.000Z",
  });
  assert.ok(!JSON.stringify(body).includes("راجع الخطة"));
});

test("instinct claim takes only instinct delivery; muse claim unaffected", async () => {
  const db = makeDb();
  addInstinctDelivery(db); // أقدم من تسليم Muse
  let res = await handleRequest(
    req({ action: "claim", seat_id: "instinct" }, auth), deps(db));
  let body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.delivery.id, "del-instinct");
  assert.equal(body.delivery.seat_id, "instinct");
  assert.equal(body.delivery.adapter, "email");
  assert.equal(body.delivery.status, "processing");
  assert.equal(body.message.id, "msg-instinct");
  const museDelivery = db.message_deliveries.find((d) => d.id === "del-1");
  assert.equal(museDelivery.status, "pending");
  assert.equal(museDelivery.attempts, 0);

  // حجز Muse الافتراضي بعده يأخذ تسليمه هو، لا يلمس Instinct.
  res = await handleRequest(req({ action: "claim" }, auth), deps(db));
  body = await res.json();
  assert.equal(body.delivery.id, "del-1");
  assert.equal(
    db.message_deliveries.find((d) => d.id === "del-instinct").attempts, 1);

  // تسليم محدد من كرسي آخر غير مرئي أصلًا: 404 لا تسريب ولا حجز.
  const crossDb = makeDb();
  addInstinctDelivery(crossDb);
  res = await handleRequest(
    req({ action: "claim", seat_id: "instinct", delivery_id: "del-1" }, auth),
    deps(crossDb));
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error, "delivery_not_found");
  assert.equal(
    crossDb.message_deliveries.find((d) => d.id === "del-1").status, "pending");
});

test("unknown seat is rejected 400 before any read or write", async () => {
  const db = makeDb();
  addInstinctDelivery(db);
  for (const seatId of ["gemini", "instinct-3", "chatgpt", 42]) {
    for (const payload of [
      { action: "claim", seat_id: seatId },
      { action: "reply", seat_id: seatId, delivery_id: "del-1", body: "رد" },
      { action: "fail", seat_id: seatId, delivery_id: "del-1", error: "x" },
    ]) {
      const res = await handleRequest(req(payload, auth), deps(db));
      assert.equal(res.status, 400);
      assert.equal((await res.json()).error, "unknown_seat");
    }
  }
  assert.ok(db.message_deliveries.every(
    (d) => d.status === "pending" && d.attempts === 0));
  assert.equal(db.messages.filter((m) => m.sender_type === "agent").length, 0);
});

test("instinct reply inserts as Instinct ١, marks only its delivery, dispatches Gemini", async () => {
  const db = makeDb();
  addInstinctDelivery(db);
  await handleRequest(
    req({ action: "claim", seat_id: "instinct" }, auth), deps(db));
  const fetchCalls = [];
  const fetchFn = async (url, init) => {
    fetchCalls.push({ url, init });
    return { ok: true };
  };
  const res = await handleRequest(
    req({
      action: "reply", seat_id: "instinct", delivery_id: "del-instinct",
      body: "راجعت الخطة، وعندي ملحوظة. @Gemini راجع الرقم ده، و@Muse لخّص لعلي.",
    }, auth),
    deps(db, {}, { fetchFn }),
  );
  const body = await res.json();
  assert.equal(res.status, 200);
  const replies = db.messages.filter((m) => m.sender_seat_id === "instinct");
  assert.equal(replies.length, 1);
  assert.equal(replies[0].sender_name, "Instinct ١");
  assert.equal(replies[0].sender_type, "agent");
  assert.equal(replies[0].project_id, "general");
  assert.equal(replies[0].routing_status, "رد Instinct ١ عبر جسر Gmail");
  assert.deepEqual(replies[0].recipients, ["gemini", "muse"]);
  assert.deepEqual(replies[0].mentions, ["Gemini", "Muse"]);
  assert.equal(body.reply_message_id, replies[0].id);

  const instinctDelivery =
    db.message_deliveries.find((d) => d.id === "del-instinct");
  assert.equal(instinctDelivery.status, "replied");
  assert.equal(instinctDelivery.reply_message_id, replies[0].id);
  const museDelivery = db.message_deliveries.find((d) => d.id === "del-1");
  assert.equal(museDelivery.status, "pending");
  assert.equal(museDelivery.reply_message_id, null);

  // منشن Gemini من رد Instinct يصحّيه من الخادم زي منشن Muse بالظبط.
  assert.equal(fetchCalls.length, 1);
  assert.match(fetchCalls[0].url, /\/functions\/v1\/dispatch-gemini$/);
  assert.deepEqual(JSON.parse(fetchCalls[0].init.body),
    { message_id: replies[0].id });
});

test("instinct self-mention @instinct1 creates no self recipient", async () => {
  const db = makeDb();
  addInstinctDelivery(db);
  await handleRequest(
    req({ action: "claim", seat_id: "instinct" }, auth), deps(db));
  const res = await handleRequest(
    req({
      action: "reply", seat_id: "instinct", delivery_id: "del-instinct",
      body: "أنا @instinct1 وخلصت المهمة، مفيش خطوة تانية مني.",
    }, auth),
    deps(db),
  );
  assert.equal(res.status, 200);
  const reply = db.messages.find((m) => m.sender_seat_id === "instinct");
  assert.deepEqual(reply.recipients, []);
  assert.deepEqual(reply.mentions, []);
});

test("fail is seat-scoped: wrong seat cannot fail instinct delivery", async () => {
  const db = makeDb();
  addInstinctDelivery(db, { status: "processing", attempts: 1 });
  let res = await handleRequest(
    req({ action: "fail", delivery_id: "del-instinct", error: "no reply" }, auth),
    deps(db));
  assert.equal(res.status, 404);
  assert.equal(
    db.message_deliveries.find((d) => d.id === "del-instinct").status,
    "processing");

  res = await handleRequest(
    req({
      action: "fail", seat_id: "instinct",
      delivery_id: "del-instinct", error: "no email reply in time",
    }, auth),
    deps(db));
  assert.equal(res.status, 200);
  const instinctDelivery =
    db.message_deliveries.find((d) => d.id === "del-instinct");
  assert.equal(instinctDelivery.status, "failed");
  assert.equal(instinctDelivery.last_error, "no email reply in time");
  assert.equal(
    db.message_deliveries.find((d) => d.id === "del-1").status, "pending");
});

// ---------- كرسي Instinct ٢ عبر جسر Gmail منفصل ----------
test("status instinct2 counts are isolated from instinct despite same adapter", async () => {
  const db = makeDb();
  addInstinctDelivery(db);
  addInstinct2Delivery(db);
  db.message_deliveries.push(
    { id: "del-i2-failed", message_id: "msg-i2f", seat_id: "instinct-2", adapter: "email", status: "failed", attempts: 1, created_at: "2026-12-24T11:18:00.000Z", updated_at: "2026-12-24T11:18:00.000Z" },
    { id: "del-i2-proc", message_id: "msg-i2p", seat_id: "instinct-2", adapter: "email", status: "processing", attempts: 1, created_at: "2026-12-24T11:19:00.000Z", updated_at: "2026-12-24T11:19:00.000Z" },
    { id: "del-i2-x", message_id: "msg-i2x", seat_id: "instinct-2", adapter: "browser-relay", status: "pending", attempts: 0, created_at: "2026-12-24T11:21:00.000Z", updated_at: "2026-12-24T11:21:00.000Z" },
  );
  const res = await handleRequest(req(null, {}, "GET"), deps(db));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.pending_count, 1);
  assert.equal(body.instinct_pending_count, 1);
  assert.equal(body.instinct_processing_count, 0);
  assert.equal(body.instinct_latest_pending.delivery_id, "del-instinct");
  assert.equal(body.instinct2_pending_count, 2);
  assert.equal(body.instinct2_processing_count, 1);
  assert.deepEqual(body.instinct2_latest_pending, {
    delivery_id: "del-i2-failed",
    message_id: "msg-i2f",
    created_at: "2026-12-24T11:18:00.000Z",
  });
  assert.ok(!JSON.stringify(body).includes("دقق الأرقام"));
});

test("instinct-2 claim never cross-claims instinct delivery and vice versa", async () => {
  const db = makeDb();
  addInstinctDelivery(db);
  addInstinct2Delivery(db); // أقدم، وبنفس adapter email
  let res = await handleRequest(
    req({ action: "claim", seat_id: "instinct" }, auth), deps(db));
  let body = await res.json();
  assert.equal(body.delivery.id, "del-instinct");
  assert.equal(
    db.message_deliveries.find((d) => d.id === "del-instinct-2seat").status,
    "pending");

  res = await handleRequest(
    req({ action: "claim", seat_id: "instinct-2" }, auth), deps(db));
  body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.delivery.id, "del-instinct-2seat");
  assert.equal(body.delivery.seat_id, "instinct-2");
  assert.equal(body.delivery.adapter, "email");
  assert.equal(body.message.id, "msg-instinct-2");
  assert.equal(
    db.message_deliveries.find((d) => d.id === "del-instinct").attempts, 1);

  // تسليم محدد من الكرسي الشقيق غير مرئي في الاتجاهين: 404 بلا لمس.
  const crossDb = makeDb();
  addInstinctDelivery(crossDb);
  addInstinct2Delivery(crossDb);
  for (const [seatId, deliveryId] of [
    ["instinct-2", "del-instinct"],
    ["instinct", "del-instinct-2seat"],
  ]) {
    res = await handleRequest(
      req({ action: "claim", seat_id: seatId, delivery_id: deliveryId }, auth),
      deps(crossDb));
    assert.equal(res.status, 404);
    assert.equal((await res.json()).error, "delivery_not_found");
  }
  assert.ok(crossDb.message_deliveries
    .filter((d) => d.adapter === "email")
    .every((d) => d.status === "pending" && d.attempts === 0));

  // fail من الكرسي الشقيق بنفس الـadapter لا يلمس التسليم أيضًا.
  res = await handleRequest(
    req({
      action: "fail", seat_id: "instinct",
      delivery_id: "del-instinct-2seat", error: "wrong seat",
    }, auth),
    deps(crossDb));
  assert.equal(res.status, 404);
  assert.equal(
    crossDb.message_deliveries.find((d) => d.id === "del-instinct-2seat").status,
    "pending");
});

test("instinct-2 reply identity/label, cross-mention @instinct1, Gemini dispatch", async () => {
  const db = makeDb();
  addInstinctDelivery(db);
  addInstinct2Delivery(db);
  await handleRequest(
    req({ action: "claim", seat_id: "instinct-2" }, auth), deps(db));
  const fetchCalls = [];
  const fetchFn = async (url, init) => {
    fetchCalls.push({ url, init });
    return { ok: true };
  };
  const res = await handleRequest(
    req({
      action: "reply", seat_id: "instinct-2",
      delivery_id: "del-instinct-2seat",
      body: "دققت الأرقام ولقيت فرق. @instinct1 راجع التنفيذ، و@Gemini راجع المصدر.",
    }, auth),
    deps(db, {}, { fetchFn }),
  );
  assert.equal(res.status, 200);
  const replies = db.messages.filter((m) => m.sender_seat_id === "instinct-2");
  assert.equal(replies.length, 1);
  assert.equal(replies[0].sender_name, "Instinct ٢");
  assert.equal(replies[0].routing_status, "رد Instinct ٢ عبر جسر Gmail");
  assert.deepEqual(replies[0].recipients, ["instinct", "gemini"]);
  assert.deepEqual(replies[0].mentions, ["instinct1", "Gemini"]);
  const own = db.message_deliveries.find((d) => d.id === "del-instinct-2seat");
  assert.equal(own.status, "replied");
  assert.equal(own.reply_message_id, replies[0].id);
  const sibling = db.message_deliveries.find((d) => d.id === "del-instinct");
  assert.equal(sibling.status, "pending");
  assert.equal(sibling.reply_message_id, null);
  assert.equal(fetchCalls.length, 1);
  assert.match(fetchCalls[0].url, /\/functions\/v1\/dispatch-gemini$/);
});

test("instinct-2 self-mention excluded; instinct reply @instinct2 routes to it", async () => {
  const db = makeDb();
  addInstinct2Delivery(db);
  await handleRequest(
    req({ action: "claim", seat_id: "instinct-2" }, auth), deps(db));
  let res = await handleRequest(
    req({
      action: "reply", seat_id: "instinct-2",
      delivery_id: "del-instinct-2seat",
      body: "أنا @instinct2 وخلصت التدقيق.",
    }, auth),
    deps(db),
  );
  assert.equal(res.status, 200);
  const ownReply = db.messages.find((m) => m.sender_seat_id === "instinct-2");
  assert.deepEqual(ownReply.recipients, []);
  assert.deepEqual(ownReply.mentions, []);

  const db2 = makeDb();
  addInstinctDelivery(db2);
  await handleRequest(
    req({ action: "claim", seat_id: "instinct" }, auth), deps(db2));
  res = await handleRequest(
    req({
      action: "reply", seat_id: "instinct", delivery_id: "del-instinct",
      body: "خلصت، و@instinct2 يدقق ورايا.",
    }, auth),
    deps(db2),
  );
  assert.equal(res.status, 200);
  const siblingReply = db2.messages.find((m) => m.sender_seat_id === "instinct");
  assert.deepEqual(siblingReply.recipients, ["instinct-2"]);
  assert.deepEqual(siblingReply.mentions, ["instinct2"]);
});

// ---------- منطق اختيار المستلمين في الواجهة ----------
const appJs = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const indexHtml = readFileSync(new URL("../index.html", import.meta.url), "utf8");

function uiSandbox() {
  const start = appJs.indexOf("function ensureSelection()");
  const end = appJs.indexOf("function renderRecipientsPreview()");
  assert.ok(start >= 0 && end > start, "selection functions present");
  const seats = [
    { id: "muse", name: "Muse", handle: "Muse", enabled: false, connection: "connected" },
    { id: "gemini", name: "Gemini", handle: "Gemini", enabled: true, connection: "waiting" },
    { id: "claude", name: "Claude", handle: "Claude", enabled: false, connection: "browser" },
  ];
  const sandbox = {
    state: { seats },
    selectedSeatIds: null,
    knownSeatIds: {},
    parseMentions(text) {
      const tokens = [...String(text).matchAll(/@([^\s]+)/g)].map((m) => m[1]);
      return {
        tokens,
        all: tokens.includes("all"),
        mentioned: seats.filter((s) => tokens.includes(s.handle)),
      };
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(
    appJs.slice(start, end) +
      "\nthis.__api = { ensureSelection, computeRecipients, chipLabel," +
      " getSelected: () => selectedSeatIds," +
      " setSelected: (v) => { selectedSeatIds = v; } };",
    sandbox,
  );
  return { sandbox, api: sandbox.__api, seats };
}

test("UI selection initializes from enabled plus Muse despite enabled=false", () => {
  const { api } = uiSandbox();
  const info = api.computeRecipients("");
  assert.deepEqual(info.recipients.map((s) => s.id), ["muse", "gemini"]);
  assert.equal(info.source, "selection");
});

test("UI mention overrides local deselection and @all means every seat", () => {
  const { api } = uiSandbox();
  api.computeRecipients("");
  api.setSelected(["gemini"]); // Ali ألغى Muse محليًا
  let info = api.computeRecipients("@Muse اتوصل صح");
  assert.deepEqual(info.recipients.map((s) => s.id), ["muse"]);
  assert.equal(info.source, "mention");
  assert.equal(api.chipLabel(info.recipients[0], true), "هيرد");

  info = api.computeRecipients("@all كلكم");
  assert.deepEqual(info.recipients.map((s) => s.id), ["muse", "gemini", "claude"]);
  assert.equal(info.source, "all");

  info = api.computeRecipients("من غير منشن");
  assert.deepEqual(info.recipients.map((s) => s.id), ["gemini"]);
});

test("UI chip labels are honest about connection", () => {
  const { api, seats } = uiSandbox();
  assert.equal(api.chipLabel(seats[0], true), "هيرد");
  assert.equal(api.chipLabel(seats[1], true), "مختار");
  assert.equal(api.chipLabel(seats[0], false), "مش مختار");
});

test("UI chip click and all-reply are local-only; preview rerenders chips", () => {
  const chipHandler = appJs.slice(
    appJs.indexOf('$("memberChips").addEventListener'),
    appJs.indexOf('$("composerText").addEventListener("input"'),
  );
  assert.ok(chipHandler.length > 0);
  assert.ok(!chipHandler.includes("store.updateSeat"));
  assert.ok(chipHandler.includes("selectedSeatIds"));
  assert.ok(appJs.includes("renderChips(info)"));
  assert.ok(appJs.includes("غير الموصولين لن يصلهم تنبيه بعد"));
  const renderChips = appJs.slice(
    appJs.indexOf("function renderChips(info)"),
    appJs.indexOf("function lastTaskFor"),
  );
  assert.ok(!renderChips.includes("مش هيرد"));
  assert.ok(!renderChips.includes("s.enabled"));
  assert.ok(appJs.includes('s.enabled ? "مفعّل" : "موقوف"'));
  assert.ok(indexHtml.includes("«هيرد» للموصول فعليًا بس"));
  assert.ok(!indexHtml.includes("مش هيرد"));
});

// ---------- ذاكرة الغرفة الموثقة + طلب التقرير اليدوي ----------
function addRoomMemory(db) {
  db.room_memory = [
    { id: "mem-2", project_id: "general", kind: "fact", body: "حقيقة أحدث",
      source_message_id: "msg-1", status: "approved", proposed_by: "gemini",
      created_at: "2026-12-24T11:10:00.000Z" },
    { id: "mem-1", project_id: "general", kind: "decision", body: "قرار أقدم",
      source_message_id: null, status: "approved", proposed_by: "muse",
      created_at: "2026-12-24T11:00:00.000Z" },
    { id: "mem-3", project_id: "general", kind: "decision", body: "مقترح لسه",
      source_message_id: null, status: "proposed", proposed_by: "muse",
      created_at: "2026-12-24T11:20:00.000Z" },
    { id: "mem-4", project_id: "other-room", kind: "decision", body: "قرار غرفة تانية",
      source_message_id: null, status: "approved", proposed_by: "muse",
      created_at: "2026-12-24T11:05:00.000Z" },
  ];
}

test("claim carries bounded approved room memory by priority, proposed/other-room excluded", async () => {
  const db = makeDb();
  addRoomMemory(db);
  const res = await handleRequest(req({ action: "claim" }, auth), deps(db));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(body.room_memory.map((m) => m.id), ["mem-1", "mem-2"]);
  assert.equal(body.room_memory[1].source_message_id, "msg-1");
  assert.equal(body.room_memory_context.meta.channel, "muse");
  assert.equal(body.room_memory_context.meta.maxChars, 6000);
  assert.ok(body.room_memory_context.text.length <= 6000);
  assert.match(body.room_memory_context.text, /ذاكرة الغرفة المعتمدة فقط/);
  assert.doesNotMatch(body.room_memory_context.text, /مقترح لسه|قرار غرفة تانية/);
});

test("instinct claim memory context uses the 4500-char email budget", async () => {
  const db = makeDb();
  addInstinctDelivery(db);
  db.room_memory = Array.from({ length: 30 }, (_, i) => ({
    id: `mem-mail-${i}`, project_id: "general", kind: "fact",
    body: `حقيقة بريد ${i} ` + "نص معتمد للسياق ".repeat(30),
    source_message_id: null, status: "approved", proposed_by: "muse",
    created_at: `2026-12-24T10:${String(i).padStart(2, "0")}:00.000Z`,
  }));
  const res = await handleRequest(
    req({ action: "claim", seat_id: "instinct" }, auth), deps(db));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.room_memory_context.meta.channel, "instinct");
  assert.equal(body.room_memory_context.meta.maxChars, 4500);
  assert.ok(body.room_memory_context.text.length <= 4500);
  assert.ok(body.room_memory_context.meta.omittedCount > 0);
  assert.match(body.room_memory_context.text, /لم يدخل بسبب الحد/);
});

test("claim succeeds with room_memory=[] before the SQL table exists", async () => {
  const db = makeDb(); // لا جدول room_memory أصلًا
  const res = await handleRequest(req({ action: "claim" }, auth), deps(db));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(body.room_memory, []);
  assert.equal(body.room_memory_context.text, "");
  assert.equal(body.room_memory_context.meta.selectedCount, 0);
});

test("memory_propose inserts proposed, dedupes normalized Arabic, counts skipped", async () => {
  const db = makeDb();
  addRoomMemory(db);
  const res = await handleRequest(req({
    action: "memory_propose", project_id: "general",
    items: [
      { kind: "decision", body: "قرار جديد موثق", source_message_id: "11111111-2222-3333-4444-555555555555" },
      { kind: "fact", body: "حقيقه أحدث." }, // نفس mem-2 بعد التطبيع (ة/ه ونقطة)
      { kind: "open_question", body: "سؤال لسه مفتوح؟" },
      { kind: "fact", body: "قرار جديد موثق" }, // مكرر داخل الدفعة نفسها
    ],
  }, auth), deps(db));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual({ inserted: body.inserted, skipped: body.skipped }, { inserted: 2, skipped: 2 });
  const inserted = db.room_memory.filter((m) => m.body === "قرار جديد موثق");
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].status, "proposed");
  assert.equal(inserted[0].proposed_by, "muse");
  assert.equal(normalizeMemoryBody("حقيقةٌ أحدث"), normalizeMemoryBody("حقيقه احدث"));
});

test("memory_propose validates batch and rejects unknown seat / missing table honestly", async () => {
  const db = makeDb();
  addRoomMemory(db);
  for (const items of [
    [], [{ kind: "note", body: "x" }], [{ kind: "fact", body: "  " }],
    [{ kind: "fact", body: "x".repeat(1001) }],
    Array.from({ length: 6 }, (_, i) => ({ kind: "fact", body: "عنصر " + i })),
  ]) {
    const res = await handleRequest(req(
      { action: "memory_propose", project_id: "general", items }, auth), deps(db));
    assert.equal(res.status, 400);
  }
  assert.equal(db.room_memory.length, 4); // لا إدخال جزئي
  const badSeat = await handleRequest(req(
    { action: "memory_propose", seat_id: "nobody", project_id: "general",
      items: [{ kind: "fact", body: "x" }] }, auth), deps(db));
  assert.equal(badSeat.status, 400);
  const noTable = await handleRequest(req(
    { action: "memory_propose", project_id: "general",
      items: [{ kind: "fact", body: "x" }] }, auth), deps(makeDb()));
  assert.equal(noTable.status, 503);
  assert.equal((await noTable.json()).error, "room_memory_unavailable");
});

test("Gemini prompt includes approved memory grouped, with settled-decision rule", () => {
  const built = buildGeminiRequest({
    roomName: "المجلس العام", recent: [], aliMessage: "رأيك؟",
    roomMemory: [
      { id: "q1", kind: "open_question", body: "سؤال مفتوح هنا", status: "approved" },
      { id: "d1", kind: "decision", body: "قرار محسوم هنا", status: "approved" },
      { id: "p1", kind: "fact", body: "مقترح لا يدخل", status: "proposed" },
    ],
  });
  const text = built.contents[0].parts[0].text;
  assert.ok(text.includes("ذاكرة الغرفة المعتمدة فقط"));
  assert.ok(text.indexOf("قرار محسوم هنا") < text.indexOf("سؤال مفتوح هنا"));
  assert.ok(!text.includes("مقترح لا يدخل"));
  assert.ok(text.includes("حد سياق الذاكرة: 4500 حرفًا"));
  assert.ok(built.systemInstruction.parts[0].text.includes("ما تعيدش اقتراحها ولا تناقضها"));
  const bare = buildGeminiRequest({ roomName: "غرفة", recent: [], aliMessage: "سلام" });
  assert.ok(!bare.contents[0].parts[0].text.includes("ذاكرة الغرفة المعتمدة فقط"));
});

test("parseReportRequest accepts exact first line, rejects bad range/format", () => {
  assert.deepEqual(parseReportRequest("[طلب تقرير] hours=6 scope=room\n@Muse تقرير"),
    { hours: 6, scope: "room" });
  assert.deepEqual(parseReportRequest("[طلب تقرير] hours=720 scope=all"),
    { hours: 720, scope: "all" });
  for (const bad of [
    "[طلب تقرير] hours=0 scope=room", "[طلب تقرير] hours=721 scope=room",
    "[طلب تقرير] hours=6 scope=everywhere", "طلب تقرير hours=6 scope=room",
    "سلام\n[طلب تقرير] hours=6 scope=room", "", null,
  ]) assert.equal(parseReportRequest(bad), null);
});

function addReportDelivery(db, bodyText, roomId = "general") {
  db.messages.push({
    id: "msg-report", project_id: roomId, sender_type: "ali",
    sender_seat_id: null, sender_name: "Ali", body: bodyText,
    recipients: ["muse"], mentions: ["Muse"], routing_status: "اتسجلت في الغرفة",
    created_at: "2026-12-24T11:59:00.000Z",
  });
  db.message_deliveries.push({
    id: "del-report", message_id: "msg-report", seat_id: "muse",
    adapter: "muse-bridge", status: "pending", attempts: 0, last_error: "",
    notified_at: null, replied_at: null, reply_message_id: null,
    created_at: "2026-12-24T11:59:00.000Z", updated_at: "2026-12-24T11:59:00.000Z",
  });
}

test("report claim fetches in-range room messages chronologically, excludes request", async () => {
  const db = makeDb();
  db.projects.push({ id: "radar", name: "رادار المنح", description: "", goal: "", rules: "", status: "نشط" });
  db.messages.push(
    { id: "msg-old", project_id: "general", sender_type: "agent", sender_seat_id: "gemini",
      sender_name: "Gemini", body: "قديمة بره المدة", recipients: [], mentions: [],
      routing_status: "", created_at: "2026-12-24T05:00:00.000Z" },
    { id: "msg-a", project_id: "general", sender_type: "agent", sender_seat_id: "gemini",
      sender_name: "Gemini", body: "أولى داخل المدة", recipients: [], mentions: [],
      routing_status: "", created_at: "2026-12-24T10:00:00.000Z" },
    { id: "msg-b", project_id: "radar", sender_type: "ali", sender_seat_id: null,
      sender_name: "Ali", body: "غرفة تانية", recipients: [], mentions: [],
      routing_status: "", created_at: "2026-12-24T11:00:00.000Z" },
  );
  addReportDelivery(db, "[طلب تقرير] hours=6 scope=room\n@Muse تقرير آخر 6 ساعات");
  const res = await handleRequest(req(
    { action: "claim", delivery_id: "del-report" }, auth), deps(db));
  const body = await res.json();
  assert.equal(res.status, 200);
  // msg-1 (11:30) داخل المدة أيضًا؛ الترتيب زمني وطلب التقرير نفسه مستبعد
  assert.deepEqual(body.report_messages.map((m) => m.id), ["msg-a", "msg-1"]);
  assert.deepEqual(body.report_meta, { hours: 6, scope: "room", count: 2, truncated: false });
});

test("report claim scope=all carries room names and caps at 300 most recent", async () => {
  const db = makeDb();
  db.projects.push({ id: "radar", name: "رادار المنح", description: "", goal: "", rules: "", status: "نشط" });
  for (let i = 0; i < 305; i++) {
    db.messages.push({
      id: "bulk-" + i, project_id: i % 2 ? "radar" : "general",
      sender_type: "agent", sender_seat_id: "gemini", sender_name: "Gemini",
      body: "رسالة " + i, recipients: [], mentions: [], routing_status: "",
      created_at: new Date(Date.parse("2026-12-24T06:00:00.000Z") + i * 60000).toISOString(),
    });
  }
  addReportDelivery(db, "[طلب تقرير] hours=24 scope=all\n@Muse تقرير كل الغرف");
  const res = await handleRequest(req(
    { action: "claim", delivery_id: "del-report" }, auth), deps(db));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.report_messages.length, 300);
  assert.equal(body.report_meta.truncated, true);
  assert.equal(body.report_meta.count, 300);
  // الأحدث محفوظة والأقدم مقصوصة، والترتيب زمني تصاعدي
  assert.equal(body.report_messages[299].id, "msg-1"); // رسالة البذرة 11:30 هي الأحدث
  assert.equal(body.report_messages[298].id, "bulk-304");
  assert.ok(body.report_messages.every((m) => m.room_name));
  assert.ok(body.report_messages.some((m) => m.room_name === "رادار المنح"));
});

test("malformed report line claims normally without report fields", async () => {
  const db = makeDb();
  addReportDelivery(db, "[طلب تقرير] hours=9999 scope=room\n@Muse تقرير");
  const res = await handleRequest(req(
    { action: "claim", delivery_id: "del-report" }, auth), deps(db));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.report_messages, undefined);
  assert.deepEqual(body.room_memory, []);
});


function addAntigravityDelivery(db, overrides = {}) {
  db.messages.push({
    id: "msg-antigravity", project_id: "general", sender_type: "ali",
    sender_seat_id: null, sender_name: "Ali", body: "@Antigravity راجع الكود",
    recipients: ["antigravity"], mentions: ["Antigravity"],
    routing_status: "اتسجلت في الغرفة",
    created_at: "2026-12-24T11:10:00.000Z",
  });
  db.message_deliveries.push({
    id: "del-antigravity", message_id: "msg-antigravity",
    seat_id: "antigravity", adapter: "file-bridge", status: "pending",
    attempts: 0, last_error: "", notified_at: null, replied_at: null,
    reply_message_id: null,
    created_at: "2026-12-24T11:10:00.000Z",
    updated_at: "2026-12-24T11:10:00.000Z",
    ...overrides,
  });
}
const agAuth = { "x-bridge-secret": AG_SECRET };

test("antigravity claim and reply use its own secret and file-bridge queue", async () => {
  const db = makeDb();
  addAntigravityDelivery(db);
  const claimRes = await handleRequest(req(
    { action: "claim", seat_id: "antigravity" }, agAuth), deps(db));
  const claim = await claimRes.json();
  assert.equal(claimRes.status, 200);
  assert.equal(claim.delivery.id, "del-antigravity");
  assert.equal(claim.message.body, "@Antigravity راجع الكود");
  assert.deepEqual(claim.room_memory, []);
  // تسليم Muse الأحدث لم يُسرق، وطابور Antigravity وحده تحرك.
  assert.equal(db.message_deliveries[0].status, "pending");

  const replyRes = await handleRequest(req(
    { action: "reply", seat_id: "antigravity",
      delivery_id: "del-antigravity", body: "راجعت الكود، تمام." },
    agAuth), deps(db));
  assert.equal(replyRes.status, 200);
  const reply = db.messages.find((m) => m.sender_seat_id === "antigravity");
  assert.equal(reply.sender_name, "Antigravity");
  assert.equal(reply.routing_status, "رد Antigravity عبر جسر الجهاز");
  assert.equal(
    db.message_deliveries.find((d) => d.id === "del-antigravity").status,
    "replied");
});

test("bridge secrets never cross seats", async () => {
  const db = makeDb();
  addAntigravityDelivery(db);
  // سر Muse لا يفتح كرسي Antigravity، وسر Antigravity لا يفتح Muse.
  const wrongForAg = await handleRequest(req(
    { action: "claim", seat_id: "antigravity" }, auth), deps(db));
  assert.equal(wrongForAg.status, 401);
  const wrongForMuse = await handleRequest(req(
    { action: "claim", seat_id: "muse" }, agAuth), deps(db));
  assert.equal(wrongForMuse.status, 401);
  assert.ok(db.message_deliveries.every((d) => d.status === "pending"));
  // غياب سر Antigravity وحده يعطّل كرسيه فقط.
  const unconfigured = await handleRequest(req(
    { action: "claim", seat_id: "antigravity" }, agAuth),
    deps(db, { ANTIGRAVITY_BRIDGE_SECRET: "" }));
  assert.equal(unconfigured.status, 503);
  assert.equal((await unconfigured.json()).error, "bridge_not_configured");
});

// ---------- بوابة اعتماد المهمة الواحدة عبر الجسر ----------
import taskWorkflow from "../task-workflow.js";

const TASK_ID = "123e4567-e89b-12d3-a456-426614174000";

function taskRowFromWorkflow(task) {
  return {
    id: task.id || TASK_ID,
    project_id: task.roomId || "general",
    title: task.title,
    description: task.description || "",
    acceptance_criteria: task.criteria || "",
    status: task.status,
    assignee_seat_id: task.assignee || null,
    scope_kind: task.scopeKind,
    workspace_path: task.workspacePath,
    workspace_access: task.workspaceAccess,
    scope_files: task.scopeFiles,
    external_actions: task.externalActions,
    expected_result: task.expectedResult,
    reviewer_seat_id: task.reviewerSeatId || null,
    scope_version: task.scopeVersion,
    approval_status: task.approvalStatus,
    approved_scope_version: task.approvedScopeVersion,
    approval_note: task.approvalNote,
    approval_decided_at: task.approvalDecidedAt,
    claimed_by_seat_id: task.claimedBySeatId || null,
    claim_version: task.claimVersion,
    claimed_at: task.claimedAt,
    claim_expires_at: task.claimExpiresAt,
    artifact_ref: task.artifactRef,
    artifact_version: task.artifactVersion,
    artifact_submitted_by_seat_id: task.artifactSubmittedBySeatId || null,
    artifact_submitted_at: task.artifactSubmittedAt,
    result_summary: task.resultSummary,
    review_status: task.reviewStatus,
    reviewed_artifact_ref: task.reviewedArtifactRef,
    reviewed_artifact_version: task.reviewedArtifactVersion,
    reviewed_by_seat_id: task.reviewedBySeatId || null,
    review_note: task.reviewNote,
    reviewed_at: task.reviewedAt,
    created_at: NOW.toISOString(),
    updated_at: NOW.toISOString(),
  };
}

function workflowTaskFromRow(row) {
  return taskWorkflow.defaultsForTask({
    id: row.id,
    roomId: row.project_id,
    title: row.title,
    description: row.description,
    criteria: row.acceptance_criteria,
    status: row.status,
    assignee: row.assignee_seat_id || "",
    scopeKind: row.scope_kind,
    workspacePath: row.workspace_path,
    workspaceAccess: row.workspace_access,
    scopeFiles: row.scope_files,
    externalActions: row.external_actions,
    expectedResult: row.expected_result,
    reviewerSeatId: row.reviewer_seat_id || "",
    scopeVersion: row.scope_version,
    approvalStatus: row.approval_status,
    approvedScopeVersion: row.approved_scope_version,
    approvalNote: row.approval_note,
    approvalDecidedAt: row.approval_decided_at,
    claimedBySeatId: row.claimed_by_seat_id || "",
    claimVersion: row.claim_version,
    claimedAt: row.claimed_at,
    claimExpiresAt: row.claim_expires_at,
    artifactRef: row.artifact_ref,
    artifactVersion: row.artifact_version,
    artifactSubmittedBySeatId: row.artifact_submitted_by_seat_id || "",
    artifactSubmittedAt: row.artifact_submitted_at,
    resultSummary: row.result_summary,
    reviewStatus: row.review_status,
    reviewedArtifactRef: row.reviewed_artifact_ref,
    reviewedArtifactVersion: row.reviewed_artifact_version,
    reviewedBySeatId: row.reviewed_by_seat_id || "",
    reviewNote: row.review_note,
    reviewedAt: row.reviewed_at,
  });
}

// محاكاة RPC تستخدم نفس منطق task-workflow.js؛ ذرية Postgres
// نفسها من قفل الصف في SQL وتُفحص بنيويًا في task-workflow.test.
function installTaskRpc(db, options = {}) {
  db.rpcCalls = [];
  db.task_evidence_events = [];
  db.evidenceSeq = 0;
  db.client.rpc = async (name, args) => {
    db.rpcCalls.push({ name, args: clone(args) });
    if (name === "record_hq_task_evidence") {
      if (options.evidenceFails) {
        return { data: null, error: { message: "record_hq_task_evidence does not exist in schema cache" } };
      }
      const task = db.tasks.find((t) => t.id === args.p_attempted_task_id);
      const event = {
        id: `evidence-${++db.evidenceSeq}`,
        task_id: task ? task.id : null,
        attempted_task_id: args.p_attempted_task_id,
        project_id: task ? task.project_id : null,
        actor_seat_id: args.p_actor_seat_id,
        actor_label: args.p_actor_seat_id,
        action: args.p_action,
        outcome: args.p_outcome,
        error_code: args.p_error_code || "",
        decision: args.p_decision || "",
        scope_version: task ? task.scope_version : null,
        claim_version: args.p_claim_version ?? (task ? task.claim_version : null),
        artifact_ref: args.p_artifact_ref || (task ? task.artifact_ref : "") || "",
        artifact_version: args.p_artifact_version || (task ? task.artifact_version : "") || "",
        summary: args.p_summary || "",
        occurred_at: new Date(NOW.getTime() + db.evidenceSeq * 1000).toISOString(),
      };
      db.task_evidence_events.push(event);
      return { data: clone(event), error: null };
    }
    if (name === "next_hq_tasks_for_antigravity") {
      const rows = db.tasks.filter((t) =>
        t.assignee_seat_id === "antigravity" &&
        t.scope_kind === "execution" &&
        t.approval_status === "approved" &&
        t.approved_scope_version === t.scope_version &&
        !["منجزة", "مرفوضة"].includes(t.status) &&
        !["pending", "go"].includes(t.review_status) &&
        ["read", "edit"].includes(t.workspace_access) &&
        t.reviewer_seat_id && t.reviewer_seat_id !== "antigravity" &&
        (!t.claimed_by_seat_id || !t.claim_expires_at ||
          Date.parse(t.claim_expires_at) <= NOW.getTime()))
        .slice(0, args.p_limit || 5);
      return { data: clone(rows), error: null };
    }
    const index = db.tasks.findIndex((t) => t.id === args.p_task_id);
    if (index === -1) return { data: null, error: { message: "task_not_found" } };
    try {
      let next;
      const current = workflowTaskFromRow(db.tasks[index]);
      if (name === "claim_hq_task_for_antigravity") {
        const row = db.tasks[index];
        if (row.assignee_seat_id !== "antigravity") {
          throw Object.assign(new Error("task_not_assigned_to_antigravity"),
            { code: "task_not_assigned_to_antigravity" });
        }
        if (String(row.external_actions || "").trim()) {
          throw Object.assign(new Error("antigravity_external_action_not_supported"),
            { code: "antigravity_external_action_not_supported" });
        }
        if (args.p_expected_scope_version !== row.scope_version ||
            args.p_expected_workspace_access !== row.workspace_access ||
            args.p_expected_scope_files !== row.scope_files) {
          throw Object.assign(new Error("antigravity_scope_changed"),
            { code: "antigravity_scope_changed" });
        }
        if (String(args.p_expected_workspace_path).toLowerCase() !==
            String(row.workspace_path).toLowerCase()) {
          throw Object.assign(new Error("antigravity_workspace_mismatch"),
            { code: "antigravity_workspace_mismatch" });
        }
        next = taskWorkflow.claimTask(
          current, "antigravity", args.p_lease_seconds, NOW);
      } else if (name === "claim_hq_task") {
        next = taskWorkflow.claimTask(
          current, args.p_seat_id, args.p_lease_seconds, NOW);
      } else if (name === "submit_hq_task_artifact") {
        next = taskWorkflow.submitArtifact(current, args.p_seat_id, args.p_claim_version, {
          artifactRef: args.p_artifact_ref,
          artifactVersion: args.p_artifact_version,
          resultSummary: args.p_result_summary,
        }, NOW);
      } else if (name === "review_hq_task") {
        next = taskWorkflow.reviewArtifact(
          current, args.p_reviewer_seat_id, args.p_decision, {
            artifactRef: args.p_artifact_ref,
            artifactVersion: args.p_artifact_version,
          }, args.p_note, NOW);
      } else {
        return { data: null, error: { message: `function ${name} does not exist` } };
      }
      db.tasks[index] = taskRowFromWorkflow(next);
      return { data: clone(db.tasks[index]), error: null };
    } catch (err) {
      return { data: null, error: { message: err.code || err.message } };
    }
  };
}

function bridgeExecutionTask({ approved = true } = {}) {
  const pending = taskWorkflow.prepareNewTask({
    id: TASK_ID,
    roomId: "general",
    title: "تعديل فولدر الاختبار",
    assignee: "antigravity",
    reviewerSeatId: "muse",
    scopeKind: "execution",
    workspacePath: "D:\\Ali Things\\antigravity-test",
    workspaceAccess: "edit",
    scopeFiles: "index.html",
    externalActions: "",
    expectedResult: "بصمة نسخة وملخص",
  }, NOW.toISOString());
  return approved
    ? taskWorkflow.decideApproval(pending, "approve_once", 1, "", NOW.toISOString())
    : pending;
}

const AG_PREFLIGHT = {
  expected_scope_version: 1,
  expected_workspace_path: "D:\\Ali Things\\antigravity-test",
  expected_workspace_access: "edit",
  expected_scope_files: "index.html",
};
const AG_ARTIFACT_REF = `antigravity:${TASK_ID}:scope1:claim1`;
const AG_ARTIFACT_VERSION = `sha256:${"a".repeat(64)}`;
const AG_OLD_ARTIFACT_VERSION = `sha256:${"b".repeat(64)}`;

test("task_claim forces seat from matching secret and ignores executor claim", async () => {
  const db = makeDb({ tasks: [taskRowFromWorkflow(bridgeExecutionTask())] });
  installTaskRpc(db);
  const agAuth = { "x-bridge-secret": AG_SECRET };

  let res = await handleRequest(req({
    action: "task_claim", seat_id: "antigravity", task_id: TASK_ID,
    executor_seat_id: "muse", lease_seconds: 1800,
    antigravity_preflight: AG_PREFLIGHT,
  }, agAuth), deps(db));
  let body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.seat_id, "antigravity");
  assert.equal(body.task.claimed_by_seat_id, "antigravity");
  assert.equal(body.task.claim_version, 1);
  assert.equal(db.rpcCalls[0].name, "claim_hq_task_for_antigravity");
  assert.equal(db.rpcCalls[0].args.p_expected_workspace_path,
    AG_PREFLIGHT.expected_workspace_path);
  assert.equal(body.evidence_logged, true);
  assert.equal(body.evidence_event.action, "claim");
  assert.equal(body.evidence_event.outcome, "success");
  assert.deepEqual(db.task_evidence_events.map((e) => [e.actor_seat_id, e.action, e.outcome, e.error_code]),
    [["antigravity", "claim", "success", ""]]);
  assert.equal(body.approval_gate.workspace_path, "D:\\Ali Things\\antigravity-test");
  assert.match(body.approval_gate.rule, /no allow-always/);

  // سر Muse لا يفتح كرسي Antigravity، وسر Antigravity لا يفتح Muse.
  res = await handleRequest(req({
    action: "task_claim", seat_id: "antigravity", task_id: TASK_ID,
    antigravity_preflight: AG_PREFLIGHT,
  }, auth), deps(db));
  assert.equal(res.status, 401);
  res = await handleRequest(req({
    action: "task_review", seat_id: "muse", task_id: TASK_ID,
    decision: "go", artifact_ref: "x", artifact_version: "y",
  }, agAuth), deps(db));
  assert.equal(res.status, 401);
});

test("task_claim rejects unapproved execution and double claim", async () => {
  const pendingDb = makeDb({
    tasks: [taskRowFromWorkflow(bridgeExecutionTask({ approved: false }))],
  });
  installTaskRpc(pendingDb);
  let res = await handleRequest(req({
    action: "task_claim", seat_id: "antigravity", task_id: TASK_ID,
    antigravity_preflight: AG_PREFLIGHT,
  }, { "x-bridge-secret": AG_SECRET }), deps(pendingDb));
  assert.equal(res.status, 409);
  const pendingBody = await res.json();
  assert.equal(pendingBody.error, "task_not_approved");
  assert.equal(pendingBody.evidence_logged, true);
  assert.equal(pendingBody.evidence_event.error_code, "task_not_approved");
  assert.deepEqual(pendingDb.task_evidence_events.map((e) => [e.action, e.outcome, e.error_code]),
    [["claim", "rejected", "task_not_approved"]]);
  assert.equal(pendingDb.tasks[0].claimed_by_seat_id, null);

  const db = makeDb({ tasks: [taskRowFromWorkflow(bridgeExecutionTask())] });
  installTaskRpc(db);
  res = await handleRequest(req({
    action: "task_claim", seat_id: "antigravity", task_id: TASK_ID,
    antigravity_preflight: AG_PREFLIGHT,
  }, { "x-bridge-secret": AG_SECRET }), deps(db));
  assert.equal(res.status, 200);
  res = await handleRequest(req({
    action: "task_claim", seat_id: "muse", task_id: TASK_ID,
  }, auth), deps(db));
  assert.equal(res.status, 409);
  const doubleBody = await res.json();
  assert.match(doubleBody.error, /task_assigned_to_other|task_already_claimed/);
  assert.equal(doubleBody.evidence_logged, true);
  assert.equal(doubleBody.evidence_event.error_code, doubleBody.error);
  assert.deepEqual(db.task_evidence_events.map((e) => [e.actor_seat_id, e.action, e.outcome, e.error_code]),
    [["antigravity", "claim", "success", ""],
     ["muse", "claim", "rejected", doubleBody.error]]);
  assert.equal(db.tasks[0].claim_version, 1);
});

test("task submit and independent review bind exact artifact version", async () => {
  const db = makeDb({ tasks: [taskRowFromWorkflow(bridgeExecutionTask())] });
  installTaskRpc(db);
  const agAuth = { "x-bridge-secret": AG_SECRET };
  let res = await handleRequest(req({
    action: "task_claim", seat_id: "antigravity", task_id: TASK_ID,
    antigravity_preflight: AG_PREFLIGHT,
  }, agAuth), deps(db));
  assert.equal(res.status, 200);

  // تسليم بنسخة قفل غلط يُرفض ويسجل رفضه قبل التسليم الصحيح.
  res = await handleRequest(req({
    action: "task_submit", seat_id: "antigravity", task_id: TASK_ID,
    claim_version: 99,
    artifact_ref: `antigravity:${TASK_ID}:scope1:claim99`,
    artifact_version: AG_ARTIFACT_VERSION,
    result_summary: "محاولة مرفوضة لا تدخل ملخص الدليل",
  }, agAuth), deps(db));
  assert.equal(res.status, 409);
  let rejectedSubmit = await res.json();
  assert.equal(rejectedSubmit.error, "claim_version_mismatch");
  assert.equal(rejectedSubmit.evidence_logged, true);
  assert.equal(rejectedSubmit.evidence_event.error_code, "claim_version_mismatch");

  res = await handleRequest(req({
    action: "task_submit", seat_id: "antigravity", task_id: TASK_ID,
    claim_version: 1, artifact_ref: AG_ARTIFACT_REF, artifact_version: AG_ARTIFACT_VERSION,
    result_summary: "تم داخل النطاق المعتمد فقط",
    executor_seat_id: "muse",
  }, agAuth), deps(db));
  assert.equal(res.status, 200);
  assert.equal(db.rpcCalls.filter((c) => c.name === "submit_hq_task_artifact").at(-1).args.p_seat_id,
    "antigravity");

  // المنفذ نفسه لا يراجع، حتى لو ادعى reviewer آخر في الجسم.
  res = await handleRequest(req({
    action: "task_review", seat_id: "antigravity", task_id: TASK_ID,
    reviewer_seat_id: "muse", decision: "go",
    artifact_ref: AG_ARTIFACT_REF, artifact_version: AG_ARTIFACT_VERSION,
  }, agAuth), deps(db));
  assert.equal(res.status, 409);
  const selfBody = await res.json();
  assert.equal(selfBody.error, "reviewer_is_executor");
  assert.equal(selfBody.evidence_event.error_code, "reviewer_is_executor");
  assert.equal(db.rpcCalls.filter((c) => c.name === "review_hq_task").at(-1).args.p_reviewer_seat_id,
    "antigravity");

  // مراجع تالت غير المحدد في البطاقة (muse) يُرفض ويسجل رفضه.
  res = await handleRequest(req({
    action: "task_review", seat_id: "instinct-2", task_id: TASK_ID,
    decision: "go", artifact_ref: AG_ARTIFACT_REF, artifact_version: AG_ARTIFACT_VERSION,
  }, auth), deps(db));
  assert.equal(res.status, 409);
  const thirdBody = await res.json();
  assert.equal(thirdBody.error, "reviewer_mismatch");
  assert.equal(thirdBody.evidence_logged, true);
  assert.equal(thirdBody.evidence_event.error_code, "reviewer_mismatch");

  // GO على نسخة قديمة مرفوض.
  res = await handleRequest(req({
    action: "task_review", seat_id: "muse", task_id: TASK_ID,
    decision: "go", artifact_ref: AG_ARTIFACT_REF, artifact_version: AG_OLD_ARTIFACT_VERSION,
  }, auth), deps(db));
  assert.equal(res.status, 409);
  const oldBody = await res.json();
  assert.equal(oldBody.error, "review_artifact_version_mismatch");
  assert.equal(oldBody.evidence_event.error_code, "review_artifact_version_mismatch");

  res = await handleRequest(req({
    action: "task_review", seat_id: "muse", task_id: TASK_ID,
    decision: "go", artifact_ref: AG_ARTIFACT_REF, artifact_version: AG_ARTIFACT_VERSION,
    note: "راجعت نفس النسخة",
  }, auth), deps(db));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.evidence_logged, true);
  assert.equal(body.task.review_status, "go");
  assert.equal(body.task.reviewed_by_seat_id, "muse");
  assert.equal(body.task.status, "منجزة");
  assert.deepEqual(db.task_evidence_events.map((e) =>
    [e.actor_seat_id, e.action, e.outcome, e.error_code, e.artifact_version]),
  [
    ["antigravity", "claim", "success", "", ""],
    ["antigravity", "submit", "rejected", "claim_version_mismatch", AG_ARTIFACT_VERSION],
    ["antigravity", "submit", "success", "", AG_ARTIFACT_VERSION],
    ["antigravity", "review", "rejected", "reviewer_is_executor", AG_ARTIFACT_VERSION],
    ["instinct-2", "review", "rejected", "reviewer_mismatch", AG_ARTIFACT_VERSION],
    ["muse", "review", "rejected", "review_artifact_version_mismatch", AG_OLD_ARTIFACT_VERSION],
    ["muse", "review", "success", "", AG_ARTIFACT_VERSION],
  ]);
  assert.ok(db.task_evidence_events.every((e) => e.occurred_at && e.scope_version === 1));
  assert.ok(db.task_evidence_events.every((e) =>
    !e.summary.includes("محاولة مرفوضة") && !e.summary.includes("راجعت نفس النسخة")));
});

test("task actions report missing migration honestly as 503", async () => {
  const db = makeDb({ tasks: [taskRowFromWorkflow(bridgeExecutionTask())] });
  db.client.rpc = async () => ({
    data: null,
    error: { code: "PGRST202", message: "Could not find function claim_hq_task in schema cache" },
  });
  const res = await handleRequest(req({
    action: "task_claim", seat_id: "antigravity", task_id: TASK_ID,
    antigravity_preflight: AG_PREFLIGHT,
  }, { "x-bridge-secret": AG_SECRET }), deps(db));
  const body = await res.json();
  assert.equal(res.status, 503);
  assert.equal(body.error, "task_approvals_migration_required");
  assert.match(body.detail, /no task state was changed/);
  assert.equal(body.evidence_logged, false);
  assert.equal(body.evidence_warning, "evidence_log_failed");
});

test("evidence write failure warns without hiding original success or rejection", async () => {
  const db = makeDb({ tasks: [taskRowFromWorkflow(bridgeExecutionTask())] });
  installTaskRpc(db, { evidenceFails: true });
  const agAuth = { "x-bridge-secret": AG_SECRET };

  let res = await handleRequest(req({
    action: "task_claim", seat_id: "antigravity", task_id: TASK_ID,
    antigravity_preflight: AG_PREFLIGHT,
  }, agAuth), deps(db));
  let body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.task.claim_version, 1);
  assert.equal(body.evidence_logged, false);
  assert.equal(body.evidence_warning, "evidence_log_failed");
  assert.match(body.evidence_error, /record_hq_task_evidence/);
  assert.equal(db.task_evidence_events.length, 0);

  res = await handleRequest(req({
    action: "task_claim", seat_id: "muse", task_id: TASK_ID,
  }, auth), deps(db));
  body = await res.json();
  assert.equal(res.status, 409);
  assert.match(body.error, /task_assigned_to_other|task_already_claimed/);
  assert.equal(body.evidence_logged, false);
  assert.equal(body.evidence_warning, "evidence_log_failed");
  assert.equal(db.tasks[0].claim_version, 1);
  assert.equal(db.task_evidence_events.length, 0);
});
