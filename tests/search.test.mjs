// اختبارات البحث العربي المحلي (search.js): تطبيع ومطابقة جزئية
// وترتيب وفلاتر ومقتطف آمن المقاطع. تشغيل: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const HQSearch = require("../search.js");
const { normalizeArabic, queryTokens, makeSnippet, searchMessages } = HQSearch;

function msg(id, body, extra = {}) {
  return {
    id,
    roomId: "general",
    senderType: "agent",
    senderId: "gemini",
    senderName: "Gemini",
    body,
    createdAt: "2026-12-24T10:00:00.000Z",
    ...extra
  };
}

test("normalize: alef variants, teh marbuta, alef maksura", () => {
  assert.equal(normalizeArabic("الألمانيا إيطاليا آمن"), "الالمانيا ايطاليا امن");
  assert.equal(normalizeArabic("زراعة وماجستير على"), "زراعه وماجستير علي");
});

test("normalize: diacritics and tatweel removed", () => {
  assert.equal(normalizeArabic("السَّلَامُ عَلَيْكُم"), "السلام عليكم");
  assert.equal(normalizeArabic("مقـــر الفريق"), "مقر الفريق");
});

test("normalize: eastern arabic digits and whitespace", () => {
  assert.equal(normalizeArabic("  حد   ١٢  ردًا  و٤٥  "), "حد 12 ردا و45");
  assert.equal(normalizeArabic("۱۲۳"), "123");
});

test("normalize: latin lowercased, empty safe", () => {
  assert.equal(normalizeArabic("Antigravity API"), "antigravity api");
  assert.equal(normalizeArabic(""), "");
  assert.equal(normalizeArabic(null), "");
  assert.deepEqual(queryTokens("  زراعة   زراعه  ألمانيا "), ["زراعه", "المانيا"]);
});

test("search: partial word match with normalized teh marbuta", () => {
  const rows = [msg("1", "منح زراعة في ألمانيا"), msg("2", "موضوع آخر تمامًا")];
  const hits = searchMessages(rows, "زراع");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].message.id, "1");
});

test("search: query with diacritics/digits matches plain body", () => {
  const rows = [msg("1", "سقف المحادثة 12 ردا"), msg("2", "سقف آخر")];
  const hits = searchMessages(rows, "١٢");
  assert.deepEqual(hits.map((h) => h.message.id), ["1"]);
});

test("search: full phrase ranks before scattered tokens, then token count, then newest", () => {
  const rows = [
    msg("scattered-new", "زراعة ثم كلام كثير ثم ألمانيا", { createdAt: "2026-12-24T12:00:00Z" }),
    msg("phrase-old", "منح زراعة ألمانيا للماجستير", { createdAt: "2026-12-20T12:00:00Z" }),
    msg("one-token-newest", "زراعة فقط هنا", { createdAt: "2026-12-24T13:00:00Z" })
  ];
  const hits = searchMessages(rows, "زراعة ألمانيا");
  assert.deepEqual(hits.map((h) => h.message.id),
    ["phrase-old", "scattered-new", "one-token-newest"]);
  assert.equal(hits[0].phraseHit, true);
  assert.equal(hits[1].matchedTokens, 2);
  assert.equal(hits[2].matchedTokens, 1);
});

test("search: equal score falls back to newest first", () => {
  const rows = [
    msg("old", "بحث عربي", { createdAt: "2026-12-20T10:00:00Z" }),
    msg("new", "بحث عربي", { createdAt: "2026-12-24T10:00:00Z" })
  ];
  assert.deepEqual(searchMessages(rows, "بحث").map((h) => h.message.id), ["new", "old"]);
});

test("filters: room, sender, and date range", () => {
  const rows = [
    msg("a", "بحث المنح", { roomId: "general", senderId: "gemini", createdAt: "2026-12-24T10:00:00Z" }),
    msg("b", "بحث المنح", { roomId: "scholarship-radar", senderId: "muse", createdAt: "2026-12-24T10:00:00Z" }),
    msg("c", "بحث المنح", { roomId: "general", senderId: "ali", senderType: "ali", createdAt: "2026-11-01T10:00:00Z" })
  ];
  assert.deepEqual(
    searchMessages(rows, "بحث", { roomId: "scholarship-radar" }).map((h) => h.message.id), ["b"]);
  assert.deepEqual(
    searchMessages(rows, "بحث", { senderId: "ali" }).map((h) => h.message.id), ["c"]);
  assert.deepEqual(
    searchMessages(rows, "بحث", { from: "2026-12-01T00:00:00Z" }).map((h) => h.message.id).sort(),
    ["a", "b"]);
  assert.deepEqual(
    searchMessages(rows, "بحث", { roomId: "all", senderId: "all" }).length, 3);
});

test("snippet: highlights original spelling, segments are raw text only", () => {
  const body = "قبل <script>alert(1)</script> منح زراعة في الألمانيا بعد";
  const snip = makeSnippet(body, "زراعه المانيا");
  const joined = snip.segments.map((s) => s.text).join("");
  assert.ok(joined.includes("<script>alert(1)</script>"),
    "segment text stays literal; app.js escapes before HTML");
  const matched = snip.segments.filter((s) => s.match).map((s) => s.text);
  assert.deepEqual(matched, ["زراعة", "ألمانيا"]);
});

test("snippet: truncates long bodies around the match", () => {
  const body = "كلمة ".repeat(60) + "الهدف هنا " + "أخرى ".repeat(60);
  const snip = makeSnippet(body, "الهدف", 30);
  assert.equal(snip.truncatedStart, true);
  assert.equal(snip.truncatedEnd, true);
  assert.ok(snip.segments.some((s) => s.match && s.text === "الهدف"));
  assert.ok(snip.segments.map((s) => s.text).join("").length < body.length);
});

test("search: empty query and no-match return empty", () => {
  const rows = [msg("1", "نص ما")];
  assert.deepEqual(searchMessages(rows, "   "), []);
  assert.deepEqual(searchMessages(rows, "غيرموجود"), []);
  assert.deepEqual(searchMessages(null, "نص"), []);
});

test("search: maxResults caps output", () => {
  const rows = Array.from({ length: 10 }, (_, i) =>
    msg(String(i), "بحث متكرر", { createdAt: `2026-12-${10 + i}T10:00:00Z` }));
  assert.equal(searchMessages(rows, "بحث", {}, { maxResults: 3 }).length, 3);
});
