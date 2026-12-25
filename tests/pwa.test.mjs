import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import vm from "node:vm";

function loadPwa() {
  const context = { console, module: { exports: {} } };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(readFileSync("pwa.js", "utf8"), context, { filename: "pwa.js" });
  return context.module.exports;
}
const pwa = loadPwa();

function pngSize(path) {
  const buf = readFileSync(path);
  assert.equal(buf.subarray(1, 4).toString("ascii"), "PNG", path);
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

test("manifest قابل للتثبيت، عربي RTL، ومساراته نسبية لGitHub Pages", () => {
  const manifest = JSON.parse(readFileSync("manifest.webmanifest", "utf8"));
  assert.equal(manifest.lang, "ar");
  assert.equal(manifest.dir, "rtl");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.scope, "./");
  assert.equal(manifest.id, "./");
  assert.ok(manifest.name && manifest.short_name);
  const sizes = manifest.icons.map((i) => i.sizes);
  assert.ok(sizes.includes("192x192") && sizes.includes("512x512"));
  assert.ok(manifest.icons.some((i) => i.purpose === "maskable"));
  for (const icon of manifest.icons) {
    assert.ok(!/^https?:/i.test(icon.src), "لا أيقونات خارجية");
    assert.ok(existsSync(icon.src), icon.src);
    const [w, h] = pngSize(icon.src);
    assert.equal(`${w}x${h}`, icon.sizes, icon.src);
  }
  assert.deepEqual(pngSize("icons/apple-touch-icon.png"), [180, 180]);
});

test("index يربط manifest والأيقونة وحوار الإشعارات، وpwa.js قبل app.js", () => {
  const html = readFileSync("index.html", "utf8");
  assert.match(html, /rel="manifest" href="manifest\.webmanifest"/);
  assert.match(html, /rel="apple-touch-icon" href="icons\/apple-touch-icon\.png"/);
  for (const id of ["pwaInstallBtn", "pwaSettingsBtn", "pwaUpdateBtn", "pwaStatus",
    "pwaDialog", "pwaNotifyEnabled", "pwaType-approval", "pwaType-report-ready",
    "pwaType-delivery-failed", "pwaQuietEnabled", "pwaQuietStart", "pwaQuietEnd",
    "pwaMuteBtn", "pwaCancelBtn"]) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.ok(html.indexOf('src="pwa.js"') < html.indexOf('src="app.js"'));
  // لا أنواع إشعارات أخرى في الواجهة غير الثلاثة المسموحة
  const typeBoxes = [...html.matchAll(/id="pwaType-([a-z-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(typeBoxes.sort(), ["approval", "delivery-failed", "proposal-awaiting", "report-ready"]);
});

// ---------- محاكاة service worker ----------
function loadServiceWorker() {
  const listeners = {};
  const added = [];
  const shown = [];
  const cacheStore = new Map();
  const scope = "https://ali.example/ai-team-hq/";
  const self = {
    registration: {
      scope,
      showNotification: (title, options) => {
        shown.push({ title, options });
        return Promise.resolve();
      },
    },
    location: { origin: "https://ali.example" },
    addEventListener: (name, fn) => { listeners[name] = fn; },
    skipWaiting: () => Promise.resolve(),
    clients: { claim: () => Promise.resolve(), matchAll: () => Promise.resolve([]) },
  };
  const caches = {
    open: () => Promise.resolve({
      addAll: (assets) => { added.push(...assets); return Promise.resolve(); },
      match: (req) => Promise.resolve(cacheStore.get(typeof req === "string" ? req : req.url)),
      put: (req, res) => { cacheStore.set(req.url, res); return Promise.resolve(); },
    }),
    match: (req) => Promise.resolve(cacheStore.get(typeof req === "string" ? req : req.url)),
    keys: () => Promise.resolve(["hq-shell-v0", "hq-shell-v1", "other-app-cache"]),
    delete: (key) => { cacheStore.set("deleted:" + key, true); return Promise.resolve(true); },
  };
  const fetchStub = () => Promise.reject(new Error("offline"));
  const context = { self, caches, fetch: fetchStub, URL, Promise, console };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(readFileSync("sw.js", "utf8"), context, { filename: "sw.js" });
  return { listeners, added, shown, cacheStore, scope };
}

function fetchEvent(url, options = {}) {
  const event = {
    request: { url, method: options.method || "GET", mode: options.mode || "cors" },
    responded: null,
    respondWith(promise) { this.responded = promise; },
    waitUntil(promise) { this.waited = promise; },
  };
  return event;
}

test("SW يخزن قشرة ثابتة فقط: لا config ولا خارجي ولا بيانات", async () => {
  const sw = loadServiceWorker();
  const install = { waitUntil(p) { this.waited = p; } };
  sw.listeners.install(install);
  await install.waited;
  assert.ok(sw.added.length >= 10);
  for (const asset of sw.added) {
    assert.ok(!/^https?:/i.test(asset), asset);
    assert.ok(!asset.includes("config.js"), "config.js لا يُخزن");
    assert.ok(!/supabase|token|api/i.test(asset), asset);
    const path = asset.replace("./", "") || "index.html";
    assert.ok(existsSync(path), `أصل القشرة موجود: ${asset}`);
  }
  assert.ok(sw.added.includes("./manifest.webmanifest"));
  assert.ok(sw.added.includes("./icons/icon-512.png"));
});

test("SW: Supabase وCDN وPOST وconfig والتوكنات شبكة فقط بلا كاش", () => {
  const sw = loadServiceWorker();
  const cases = [
    "https://lubapvolggsooicgvndt.supabase.co/rest/v1/messages?select=*",
    "https://lubapvolggsooicgvndt.supabase.co/auth/v1/token",
    "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js",
    "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic",
    sw.scope + "config.js",
    sw.scope + "index.html?access_token=secret-value",
    sw.scope + "supabase/schema.sql",
    sw.scope + "some-other-page.html",
  ];
  for (const url of cases) {
    const event = fetchEvent(url);
    sw.listeners.fetch(event);
    assert.equal(event.responded, null, `لا تدخل كاش: ${url}`);
  }
  const post = fetchEvent(sw.scope + "app.js", { method: "POST" });
  sw.listeners.fetch(post);
  assert.equal(post.responded, null, "POST شبكة فقط");
});

test("SW: أصل قشرة يمر بالكاش، والتنقل شبكة أولًا مع احتياط قشرة", async () => {
  const sw = loadServiceWorker();
  const asset = fetchEvent(sw.scope + "styles.css");
  sw.listeners.fetch(asset);
  assert.ok(asset.responded, "أصل القشرة يُخدم عبر SW");
  await asset.responded.catch(() => {});
  const nav = fetchEvent(sw.scope, { mode: "navigate" });
  sw.listeners.fetch(nav);
  assert.ok(nav.responded, "التنقل له احتياط عند الانقطاع");
  await nav.responded.catch(() => {});
});

test("SW activate يحذف كاشات قشرة المقر القديمة فقط", async () => {
  const sw = loadServiceWorker();
  const event = { waitUntil(p) { this.waited = p; } };
  sw.listeners.activate(event);
  await event.waited;
  assert.equal(sw.cacheStore.get("deleted:hq-shell-v0"), true);
  assert.equal(sw.cacheStore.get("deleted:hq-shell-v1"), true);
  assert.equal(sw.cacheStore.get("deleted:hq-shell-v2"), undefined);
  assert.equal(sw.cacheStore.get("deleted:other-app-cache"), undefined);
});

test("SW push: نص عام ثابت من نوع مسموح فقط، ولا تسريب من الحمولة", async () => {
  const sw = loadServiceWorker();
  const event = {
    data: { json: () => ({ type: "approval", body: "سر خاص لا يظهر", title: "عنوان حساس" }) },
    waitUntil(p) { this.waited = p; },
  };
  sw.listeners.push(event);
  await event.waited;
  assert.equal(sw.shown.length, 1);
  assert.equal(sw.shown[0].options.body, "فيه مهمة مستنية اعتمادك في المقر.");
  assert.ok(!JSON.stringify(sw.shown[0]).includes("سر خاص"));
  const unknown = {
    data: { json: () => ({ type: "marketing", body: "اشتري الآن" }) },
    waitUntil(p) { this.waited = p; },
  };
  sw.listeners.push(unknown);
  assert.equal(sw.shown.length, 1, "نوع غير مسموح يُتجاهل");
});

// ---------- منطق الإشعارات ----------
const noon = new Date(2026, 11, 24, 12, 0);
const enabled = () => {
  const s = pwa.defaultSettings();
  s.enabled = true;
  return s;
};
const bg = { permission: "granted", hidden: true, focused: false };

test("الافتراضي صامت، والأنواع المحددة فقط مسموحة، والاقتراحات opt-in", () => {
  assert.equal(pwa.defaultSettings().enabled, false);
  assert.deepEqual([...pwa.TYPES].sort(),
    ["approval", "delivery-failed", "proposal-awaiting", "report-ready"]);
  for (const type of pwa.TYPES) {
    assert.equal(pwa.shouldNotify(pwa.defaultSettings(), type, noon, bg), false);
  }
  for (const type of ["approval", "report-ready", "delivery-failed"]) {
    assert.equal(pwa.shouldNotify(enabled(), type, noon, bg), true);
  }
  // نوع الاقتراحات مطفأ افتراضيًا حتى مع تفعيل الإشعارات، ولا يعمل
  // إلا بتفعيله صراحة؛ إعدادات قديمة بلا المفتاح تبقى صامتة عنه.
  assert.equal(pwa.defaultSettings().types["proposal-awaiting"], false);
  assert.equal(pwa.shouldNotify(enabled(), "proposal-awaiting", noon, bg), false);
  assert.equal(pwa.normalizeSettings({ enabled: true, types: {} })
    .types["proposal-awaiting"], false);
  const optedIn = enabled();
  optedIn.types["proposal-awaiting"] = true;
  assert.equal(pwa.shouldNotify(optedIn, "proposal-awaiting", noon, bg), true);
  assert.equal(pwa.shouldNotify(enabled(), "new-message", noon, bg), false);
  assert.equal(pwa.shouldNotify(enabled(), "marketing", noon, bg), false);
});

test("إيقاف نوع أو رفض إذن أو كتم يمنع الإشعار", () => {
  const s = enabled();
  s.types["delivery-failed"] = false;
  assert.equal(pwa.shouldNotify(s, "delivery-failed", noon, bg), false);
  assert.equal(pwa.shouldNotify(s, "approval", noon, bg), true);
  assert.equal(pwa.shouldNotify(enabled(), "approval", noon,
    { permission: "denied", hidden: true, focused: false }), false);
  assert.equal(pwa.shouldNotify(enabled(), "approval", noon,
    { permission: "default", hidden: true, focused: false }), false);
  const muted = enabled();
  muted.mutedUntil = noon.getTime() + 3600e3;
  assert.equal(pwa.shouldNotify(muted, "approval", noon, bg), false);
  muted.mutedUntil = noon.getTime() - 1000;
  assert.equal(pwa.shouldNotify(muted, "approval", noon, bg), true);
});

test("ساعات الهدوء تعبر منتصف الليل، والنهاية غير شاملة", () => {
  const s = enabled(); // 23:00–07:00 افتراضيًا
  assert.equal(pwa.isQuietTime(s, new Date(2026, 11, 24, 23, 0)), true);
  assert.equal(pwa.isQuietTime(s, new Date(2026, 11, 25, 3, 30)), true);
  assert.equal(pwa.isQuietTime(s, new Date(2026, 11, 25, 6, 59)), true);
  assert.equal(pwa.isQuietTime(s, new Date(2026, 11, 25, 7, 0)), false);
  assert.equal(pwa.isQuietTime(s, new Date(2026, 11, 24, 22, 59)), false);
  assert.equal(pwa.shouldNotify(s, "approval", new Date(2026, 11, 25, 2, 0), bg), false);
  const off = enabled();
  off.quietHours.enabled = false;
  assert.equal(pwa.shouldNotify(off, "approval", new Date(2026, 11, 25, 2, 0), bg), true);
  const same = enabled();
  same.quietHours.start = "23:00";
  same.quietHours.end = "23:00";
  assert.equal(pwa.isQuietTime(same, new Date(2026, 11, 24, 23, 30)), false,
    "بداية=نهاية لا تعني صمت يوم كامل");
  const day = enabled();
  day.quietHours.start = "13:00";
  day.quietHours.end = "15:00";
  assert.equal(pwa.isQuietTime(day, new Date(2026, 11, 24, 14, 0)), true);
  assert.equal(pwa.isQuietTime(day, new Date(2026, 11, 24, 15, 0)), false);
});

test("لا إشعار وAli ينظر للتطبيق مركزًا؛ الخلفية أو فقد التركيز يشعران", () => {
  assert.equal(pwa.shouldNotify(enabled(), "approval", noon,
    { permission: "granted", hidden: false, focused: true }), false);
  assert.equal(pwa.shouldNotify(enabled(), "approval", noon,
    { permission: "granted", hidden: false, focused: false }), true);
  assert.equal(pwa.shouldNotify(enabled(), "approval", noon, bg), true);
});

test("normalizeSettings يصلح القيم الفاسدة ويرجع لافتراض صامت", () => {
  assert.equal(pwa.normalizeSettings(null).enabled, false);
  assert.equal(pwa.normalizeSettings("x").enabled, false);
  const s = pwa.normalizeSettings({
    enabled: "yes",
    types: { approval: false },
    quietHours: { start: "99:99", end: "07:00" },
    mutedUntil: -5,
  });
  assert.equal(s.enabled, false, "enabled لا تُقبل إلا true صريحة");
  assert.equal(s.types.approval, false);
  assert.equal(s.types["report-ready"], true);
  assert.equal(s.quietHours.start, "23:00");
  assert.equal(s.mutedUntil, 0);
});

// ---------- كشف الأحداث ----------
const snap = (tasks, deliveries, reportIds) => ({
  tasks: tasks || [], deliveries: deliveries || [],
  reportRequestMessageIds: reportIds || [],
});

test("أول لقطة خط أساس صامت مهما فيها من قديم", () => {
  const next = snap(
    [{ id: "t1", approvalStatus: "pending", scopeVersion: 1 }],
    [{ id: "d1", messageId: "m1", seatId: "gemini", status: "failed" }]);
  assert.equal(pwa.diffSnapshots(null, next).length, 0);
  assert.equal(pwa.diffSnapshots(next, next).length, 0);
});

test("اعتماد جديد أو نسخة نطاق جديدة تشعر، والمستمر لا يكرر", () => {
  const before = snap([{ id: "t1", approvalStatus: "approved", scopeVersion: 1 }]);
  const pending = snap([{ id: "t1", approvalStatus: "pending", scopeVersion: 1 }]);
  assert.deepEqual(Array.from(pwa.diffSnapshots(before, pending), (e) => e.type), ["approval"]);
  assert.equal(pwa.diffSnapshots(pending, pending).length, 0);
  const rescoped = snap([{ id: "t1", approvalStatus: "pending", scopeVersion: 2 }]);
  assert.deepEqual(Array.from(pwa.diffSnapshots(pending, rescoped), (e) => e.type), ["approval"],
    "تعديل نطاق يرجع للاعتماد يستحق إشعارًا جديدًا");
  const internal = snap([{ id: "t2", approvalStatus: "not_required", scopeVersion: 1 }]);
  assert.equal(pwa.diffSnapshots(snap(), internal).length, 0);
});

test("فشل تسليم جديد فقط، والتقرير لرد Muse على طلب تقرير بعينه فقط", () => {
  const before = snap([], [
    { id: "d1", messageId: "m1", seatId: "gemini", status: "processing" },
    { id: "d2", messageId: "report-1", seatId: "muse", status: "processing" },
    { id: "d3", messageId: "m3", seatId: "muse", status: "processing" },
    { id: "d4", messageId: "report-1", seatId: "gemini", status: "processing" },
  ], ["report-1"]);
  const after = snap([], [
    { id: "d1", messageId: "m1", seatId: "gemini", status: "failed" },
    { id: "d2", messageId: "report-1", seatId: "muse", status: "replied" },
    { id: "d3", messageId: "m3", seatId: "muse", status: "replied" },
    { id: "d4", messageId: "report-1", seatId: "gemini", status: "replied" },
  ], ["report-1"]);
  assert.deepEqual(Array.from(pwa.diffSnapshots(before, after), (e) => e.type).sort(),
    ["delivery-failed", "report-ready"],
    "رد Muse العادي ورد غيره على طلب التقرير لا يشعران");
  assert.equal(pwa.diffSnapshots(after, after).length, 0, "لا تكرار للفشل أو التقرير");
});

test("اقتراح دخل awaiting_ali أو نسخته تغيرت يشعر، والمستمر لا يكرر", () => {
  const base = { tasks: [], deliveries: [], reportRequestMessageIds: [], proposals: [] };
  const awaiting = { ...base, proposals: [
    { id: "p1", status: "awaiting_ali", proposalVersion: 2 }] };
  assert.deepEqual(Array.from(pwa.diffSnapshots(base, awaiting), (e) => e.type),
    ["proposal-awaiting"]);
  assert.equal(pwa.diffSnapshots(awaiting, awaiting).length, 0);
  const gate = { ...base, proposals: [
    { id: "p1", status: "awaiting_president", proposalVersion: 2 }] };
  assert.equal(pwa.diffSnapshots(base, gate).length, 0,
    "اقتراح عند الرئيس لا يزعج Ali قبل تمريره");
  const newVersion = { ...base, proposals: [
    { id: "p1", status: "awaiting_ali", proposalVersion: 3 }] };
  assert.deepEqual(Array.from(pwa.diffSnapshots(awaiting, newVersion), (e) => e.type),
    ["proposal-awaiting"]);
  assert.equal(pwa.diffSnapshots(null, awaiting).length, 0,
    "أول لقطة خط أساس صامت حتى للاقتراحات");
});

test("لقطة app.js مصغرة: لا أجسام رسائل ولا عناوين مهام تصل pwa.js", () => {
  const app = readFileSync("app.js", "utf8");
  const start = app.indexOf("function observePwa()");
  assert.ok(start !== -1);
  const segment = app.slice(start, app.indexOf("function renderAll", start));
  assert.ok(!/body:\s*m\.body|title:\s*t\.title|lastError/.test(segment), segment);
  assert.match(segment, /reportRequestMessageIds/);
  const pwaSource = readFileSync("pwa.js", "utf8");
  assert.ok(!/localStorage\.setItem\([^,]+,\s*JSON\.stringify\((?!settings)/.test(pwaSource),
    "localStorage للإعدادات فقط");
});

test("غياب config.js دون اتصال يقفل التطبيق ولا يسقط لوضع تجريبي", () => {
  const store = readFileSync("store.js", "utf8");
  assert.match(store, /configLoaded = typeof window\.HQ_CONFIG !== "undefined"/);
  assert.match(store, /if \(!configLoaded\) \{[\s\S]*?auth\.mode = "misconfigured"/);
  assert.match(store, /لن تُعرض بيانات تجريبية بدل بياناتك/);
  const html = readFileSync("index.html", "utf8");
  assert.match(html, /typeof window\.HQ_CONFIG === "undefined"[\s\S]*?auth-locked/);
});
