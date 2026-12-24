import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { handleRequest } from "../supabase/functions/muse-bridge/index.ts";

const SECRET = "test-bridge-secret-123";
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

function deps(db, envOverrides = {}) {
  return {
    env: {
      MUSE_BRIDGE_SECRET: SECRET,
      SUPABASE_URL: "https://example.invalid",
      SUPABASE_SERVICE_ROLE_KEY: SERVICE,
      ...envOverrides,
    },
    createClient: async () => db.client,
    now: () => NOW,
  };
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
  assert.ok(indexHtml.includes("«مختار» لغير الموصول بعد"));
  assert.ok(!indexHtml.includes("مش هيرد"));
});
