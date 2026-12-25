// اختبارات سياق ذاكرة الغرفة المضغوط بحد معلن.
// لا ملخص تلقائي: اختيار معتمد فقط + أولوية + حذف تكرار + قص معلّم.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  selectRoomMemoryContext as selectBridgeContext,
} from "../supabase/functions/muse-bridge/index.ts";
import {
  buildGeminiRequest,
  selectRoomMemoryContext as selectGeminiContext,
} from "../supabase/functions/dispatch-gemini/index.ts";

const require = createRequire(import.meta.url);
const HQ = require("../room-memory-context.js");
const select = HQ.selectRoomMemoryContext;

function item(id, kind, body, extra = {}) {
  return {
    id,
    kind,
    body,
    status: "approved",
    source_message_id: `msg-${id}`,
    created_at: "2026-12-24T10:00:00.000Z",
    ...extra,
  };
}

test("empty memory stays empty; proposed/rejected/missing-status never leak", () => {
  assert.equal(select([], { channel: "muse" }).text, "");
  const out = select([
    item("p1", "decision", "مقترح سري لا يدخل", { status: "proposed" }),
    item("r1", "fact", "مرفوض سري لا يدخل", { status: "rejected" }),
    { id: "n1", kind: "fact", body: "بلا حالة لا يدخل" },
    item("a1", "fact", "حقيقة معتمدة تدخل"),
  ], { channel: "instinct" });
  assert.match(out.text, /حقيقة معتمدة تدخل/);
  assert.doesNotMatch(out.text, /مقترح سري|مرفوض سري|بلا حالة/);
  assert.deepEqual(out.selectedIds, ["a1"]);
  assert.equal(out.meta.excludedNonApprovedOrInvalidCount, 3);
  assert.match(
    select([], { includeEmptyNotice: true }).text,
    /لا بنود معتمدة بعد/);
});

test("channel budgets are explicit and rendered text never exceeds them", () => {
  const many = Array.from({ length: 80 }, (_, i) =>
    item(`f${i}`, "fact", `حقيقة رقم ${i} ` + "نص عربي للسياق ".repeat(20), {
      created_at: `2026-12-24T10:${String(i % 60).padStart(2, "0")}:00.000Z`,
    }));
  for (const [channel, max] of [
    ["muse", 6000], ["instinct", 4500], ["antigravity", 6000],
    ["gemini", 4500], ["packet", 4500],
  ]) {
    const out = select(many, { channel });
    assert.equal(out.meta.channel, channel);
    assert.equal(out.meta.maxChars, max);
    assert.ok(out.text.length <= max, `${channel}: ${out.text.length} <= ${max}`);
    assert.equal(out.meta.usedChars, out.text.length);
    assert.ok(out.meta.omittedCount > 0);
    assert.match(out.text, /لم يدخل بسبب الحد/);
    assert.match(out.text, /غياب بند بسبب الحد لا يعني أنه أُلغي أو رُفض/);
  }
  const tokenCapped = select(many, { channel: "muse", maxApproxTokens: 300 });
  assert.equal(tokenCapped.meta.maxChars, 900);
  assert.ok(tokenCapped.text.length <= 900);
});

test("decisions are not skipped or silently cut for lower-priority facts", () => {
  const decision = item(
    "d-long", "decision",
    "قرار ملزم طويل " + "يجب الحفاظ على أولويته في السياق ".repeat(35));
  const fact = item("f-short", "fact", "حقيقة قصيرة");
  const question = item("q-short", "open_question", "سؤال قصير؟");
  const out = select([question, fact, decision], {
    channel: "packet", maxChars: 1050, maxItemChars: 900,
  });
  assert.ok(out.text.length <= 1050);
  assert.deepEqual(out.selectedIds, ["d-long"]);
  assert.deepEqual(out.omitted.map((x) => x.id), ["f-short", "q-short"]);
  assert.equal(out.truncated[0].id, "d-long");
  assert.match(out.text, /مقصوص عند حد السياق: عُرض \d+ من \d+ حرفًا/);
  assert.doesNotMatch(out.text, /حقيقة قصيرة|سؤال قصير/);
  assert.match(out.text, /لم يدخل بسبب الحد: قرارات 0، حقائق 1، أسئلة مفتوحة 1/);
});

test("priority order is decision, fact, then open question kept unresolved", () => {
  const out = select([
    item("q1", "open_question", "هل نختار المسار أ أم ب؟", {
      created_at: "2026-12-24T12:00:00.000Z",
    }),
    item("f1", "fact", "الحقيقة المعتمدة هنا", {
      created_at: "2026-12-24T11:00:00.000Z",
    }),
    item("d1", "decision", "القرار المعتمد هنا", {
      created_at: "2026-12-24T10:00:00.000Z",
    }),
  ], { channel: "gemini" });
  assert.ok(out.text.indexOf("القرار المعتمد") < out.text.indexOf("الحقيقة المعتمدة"));
  assert.ok(out.text.indexOf("الحقيقة المعتمدة") < out.text.indexOf("هل نختار"));
  assert.match(out.text, /\[سؤال مفتوح — غير محسوم\] هل نختار/);
  assert.match(out.text, /الأسئلة المفتوحة غير محسومة وليست حقائق/);
  assert.match(out.text, /المصدر: رسالة msg-d1/);
});

test("Arabic and English duplicates collapse to the higher-priority item", () => {
  const out = select([
    item("fact-ar", "fact", "الحقيقةُ المعتمدةُ ثابتةٌ."),
    item("decision-ar", "decision", "الحقيقه المعتمده ثابته"),
    item("fact-en", "fact", "Approved Fact stays SAME!"),
    item("decision-en", "decision", "approved fact stays same"),
  ], { channel: "muse" });
  assert.deepEqual(new Set(out.selectedIds), new Set(["decision-ar", "decision-en"]));
  assert.equal(out.meta.duplicateCount, 2);
  assert.match(out.text, /حُذف تكرار معتمد: 2/);
  assert.equal(
    HQ.normalizeMemoryText("الحقيقةُ ١٢٣"),
    HQ.normalizeMemoryText("الحقيقه 123"));
});

test("per-item truncation is marked with shown/total and source", () => {
  const body = "Approved decision " + "with traceable context ".repeat(60);
  const out = select([
    item("d1", "decision", body, { source_message_id: "source-42" }),
  ], { channel: "gemini", maxChars: 1800, maxItemChars: 220 });
  assert.ok(out.text.length <= 1800);
  assert.equal(out.items[0].truncated, true);
  assert.ok(out.items[0].shownChars <= 220);
  assert.equal(out.items[0].originalBodyChars, body.trim().replace(/\s+/g, " ").length);
  assert.match(out.text, /المصدر: رسالة source-42/);
  assert.match(out.text, /لا تعامل المقتطف كأنه النص الكامل/);
});

test("Edge copies match root selector semantics for bridge and Gemini", () => {
  const fixture = [
    item("q1", "open_question", "سؤال مفتوح؟"),
    item("d1", "decision", "قرار " + "ملزم ".repeat(180)),
    item("f1", "fact", "حقيقة قصيرة"),
    item("p1", "decision", "مقترح لا يدخل", { status: "proposed" }),
  ];
  const root = select(fixture, { channel: "instinct", maxChars: 1200 });
  for (const edgeSelect of [selectBridgeContext, selectGeminiContext]) {
    const edge = edgeSelect(fixture, { channel: "instinct", maxChars: 1200 });
    assert.equal(edge.text, root.text);
    assert.deepEqual(edge.selectedIds, root.selectedIds);
    assert.deepEqual(edge.omitted, root.omitted);
    assert.deepEqual(edge.meta, root.meta);
  }
});

test("Gemini prompt uses bounded approved-only memory, no silent 500-char cut", () => {
  const built = buildGeminiRequest({
    roomName: "المجلس العام",
    recent: [],
    aliMessage: "رأيك؟",
    roomMemory: [
      item("q1", "open_question", "سؤال مفتوح هنا؟"),
      item("d1", "decision", "قرار محسوم هنا " + "بتفاصيل معتمدة ".repeat(80)),
      item("p1", "fact", "مقترح Gemini لا يدخل", { status: "proposed" }),
    ],
  });
  const text = built.contents[0].parts[0].text;
  assert.match(text, /ذاكرة الغرفة المعتمدة فقط/);
  assert.ok(text.indexOf("قرار محسوم") < text.indexOf("سؤال مفتوح"));
  assert.doesNotMatch(text, /مقترح Gemini لا يدخل/);
  assert.match(text, /حد سياق الذاكرة: 4500 حرفًا/);
  assert.match(text, /مقصوص عند حد السياق/);
});

test("packet and Antigravity watcher consume the authoritative context text", () => {
  const index = readFileSync("index.html", "utf8");
  const app = readFileSync("app.js", "utf8");
  const watcher = readFileSync(
    "antigravity-watcher/Watch-AntigravityBridge.ps1", "utf8");
  assert.match(index, /<script src="room-memory-context\.js"><\/script>/);
  assert.ok(
    index.indexOf("room-memory-context.js") < index.indexOf("app.js"),
    "memory context module loads before app.js");
  assert.match(app, /function packetMemoryContext\(room, seat\)/);
  assert.match(app, /packetMemoryContext\(room, seat\)/);
  assert.match(app, /selector\.selectRoomMemoryContext\(items/);
  assert.match(watcher, /\$Claim\.room_memory_context\.text/);
  assert.match(watcher, /حد الذاكرة الاحتياطي/);
});
