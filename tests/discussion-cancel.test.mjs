import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const read = (name) => readFileSync(new URL(name, root), "utf8");
const app = read("app.js");
const storeCode = read("store.js");
const css = read("styles.css");
const sql = read("supabase/discussion-cancel.sql");
const schema = read("supabase/schema.sql");
const proposals = read("supabase/task-proposals.sql");
const setup = read("supabase/SETUP.md");

function localStore() {
  const values = new Map();
  const sandbox = {
    console,
    window: { HQ_CONFIG: {} },
    localStorage: {
      getItem: (key) => values.has(key) ? values.get(key) : null,
      setItem: (key, value) => values.set(key, String(value)),
      removeItem: (key) => values.delete(key),
    },
  };
  vm.runInNewContext(storeCode, sandbox, { filename: "store.js" });
  return sandbox.window.HQStore;
}

test("local cancel preserves replies, blocks new reply/round, and repeats safely", async () => {
  const store = localStore();
  const session = await store.createDiscussion({
    roomId: "general", title: "اتعرفوا على بعض", question: "هل كل واحد عارف التاني؟",
    goal: "", constraints: "", criteria: "", participantIds: ["muse", "gemini"],
    redTeamSeatId: "", factCheckerSeatId: "", roundsTotal: 4, currentRound: 1,
    status: "active", skipped: [], synthesis: "", decision: "", decisionNote: "",
  });
  await store.createDiscussionReply({
    sessionId: session.id, roomId: "general", round: 1, seatId: "muse", body: "رد قديم محفوظ",
  });

  const cancelled = await store.cancelDiscussion(session.id);
  assert.equal(cancelled.status, "cancelled");
  assert.ok(cancelled.cancelledAt);
  const replies = await store.listDiscussionReplies();
  assert.equal(replies.length, 1);
  assert.equal(replies[0].body, "رد قديم محفوظ");

  await assert.rejects(
    store.createDiscussionReply({
      sessionId: session.id, roomId: "general", round: 1, seatId: "gemini", body: "رد بعد الإلغاء",
    }),
    /discussion_cancelled/,
  );
  await assert.rejects(
    store.updateDiscussion(session.id, { currentRound: 2, status: "active" }),
    /discussion_cancelled/,
  );
  const repeated = await store.cancelDiscussion(session.id);
  assert.equal(repeated.status, "cancelled");
  assert.equal(repeated.cancelledAt, cancelled.cancelledAt);
  assert.equal((await store.listDiscussionReplies()).length, 1);
});

test("local cancel refuses ended sessions and unknown sessions", async () => {
  const store = localStore();
  const approved = await store.createDiscussion({
    roomId: "general", title: "منتهية", question: "سؤال", goal: "", constraints: "",
    criteria: "", participantIds: ["muse", "gemini"], redTeamSeatId: "",
    factCheckerSeatId: "", roundsTotal: 4, currentRound: 4, status: "approved",
    skipped: [], synthesis: "تركيب", decision: "approved", decisionNote: "",
  });
  await assert.rejects(store.cancelDiscussion(approved.id), /discussion_not_cancellable/);
  await assert.rejects(store.cancelDiscussion("missing"), /discussion_not_found/);
  const listed = await store.listDiscussions();
  assert.equal(listed.find((d) => d.id === approved.id).status, "approved");
});

test("cancel button is only for cancellable sessions and confirm explains consequences", () => {
  assert.match(app, /DISCUSSION_CANCELLABLE = \["active", "synthesis", "awaiting_approval", "changes_requested"\]/);
  assert.match(app, /discussionCanCancel\(session\)[\s\S]*data-disc-act="cancel-session">إلغاء الجلسة/);
  assert.doesNotMatch(app, /DISCUSSION_CANCELLABLE = \[[^\]]*"(approved|rejected|cancelled)"/);
  const start = app.indexOf('if (act === "cancel-session")');
  const end = app.indexOf('if (session.status === "cancelled") return;', start);
  const body = app.slice(start, end);
  assert.match(body, /ستتوقف الجولات القادمة/);
  assert.match(body, /الردود الموجودة ستبقى محفوظة للقراءة/);
  assert.match(body, /لن يُنسب رد لمن لم يرد/);
  assert.ok(body.indexOf("window.confirm") < body.indexOf("store.cancelDiscussion"));
  assert.match(body, /if \(!window\.confirm\([\s\S]*?\)\) return;/);
});

test("failed cancel save does not display cancelled and re-enables the button", () => {
  const start = app.indexOf('store.cancelDiscussion(session.id)');
  const end = app.indexOf('if (session.status === "cancelled") return;', start);
  const body = app.slice(start, end);
  assert.match(body, /\.then\(function \(cancelled\) \{[\s\S]*state\.discussions =/);
  assert.match(body, /\.catch\(function \(err\) \{/);
  assert.match(body, /btn\.disabled = false/);
  assert.match(body, /btn\.textContent = "إلغاء الجلسة"/);
  assert.match(body, /ما اتلغتش الجلسة: ترحيل إلغاء النقاش لسه ما اتطبقش/);
  assert.match(body, /الحالة زي ما هي/);
  const catchBody = body.slice(body.indexOf(".catch(function (err)"));
  assert.doesNotMatch(catchBody, /state\.discussions =|status = "cancelled"|renderDiscussions\(\)/);
});

test("cancelled card keeps old replies visible with no packet, reply, round, or decision controls", () => {
  assert.match(app, /cancelled: "ملغاة"/);
  assert.match(app, /أُلغيت الجلسة/);
  assert.match(app, /session\.cancelledAt \? ' في ' \+ esc\(fmtDate\(session\.cancelledAt\)\)/);
  assert.match(app, /لم يرد قبل الإلغاء/);
  const controls = app.slice(app.indexOf('} else if (isCancelled) {'),
    app.indexOf('} else if (session.status === "approved"', app.indexOf('} else if (isCancelled) {')));
  assert.match(controls, /لا حزم ولا ردود ولا جولات جديدة/);
  assert.doesNotMatch(controls, /data-disc-act|data-disc-reply-form|data-disc-packet/);
  assert.match(app, /if \(session\.status === "cancelled"\) return;/);
  assert.match(app, /advanceDiscussion\(session, false\)\.catch/);
  assert.match(app, /ما اتسجلش الرد: الجلسة ملغاة/);
});

test("migration adds cancelled state/time, atomic RPC, and database guards", () => {
  assert.match(sql, /add column if not exists cancelled_at timestamptz/);
  assert.match(sql, /'approved', 'rejected', 'cancelled'/);
  assert.match(sql, /create or replace function public\.cancel_hq_discussion_session/);
  assert.match(sql, /auth\.uid\(\) is null/);
  assert.match(sql, /where id = p_session_id\s+for update/);
  assert.match(sql, /if v_row\.status = 'cancelled' then\s+return v_row;/);
  assert.match(sql, /discussion_not_cancellable/);
  assert.match(sql, /hq_guard_discussion_session_cancel/);
  assert.match(sql, /new\.current_round <> old\.current_round/);
  assert.match(sql, /hq_guard_discussion_reply_cancel/);
  assert.match(sql, /from public\.discussion_sessions\s+where id = new\.session_id\s+for update/);
  assert.match(sql, /before insert or update on public\.discussion_replies/);
  assert.match(sql, /revoke all on function public\.cancel_hq_discussion_session\(uuid\)\s+from public, anon, service_role/);
  assert.match(sql, /grant execute on function public\.cancel_hq_discussion_session\(uuid\)\s+to authenticated/);
  assert.match(sql, /تحقق قراءة فقط بعد التطبيق/);
  assert.ok(schema.includes(sql.trim()), "schema.sql must embed discussion-cancel.sql verbatim");
  assert.ok(schema.indexOf("cancel_hq_discussion_session") > schema.indexOf("decide_hq_task_proposal"),
    "discussion cancel migration comes after proposals in schema.sql");
  assert.doesNotMatch(proposals, /cancel_hq_discussion_session|discussion-cancel/);
  assert.match(setup, /## 16\. إلغاء جلسة نقاش/);
  assert.match(setup, /لا يصبح حيًا[\s\S]*discussion-cancel\.sql/);
  assert.match(storeCode, /client\.rpc\("cancel_hq_discussion_session"/);
  assert.match(storeCode, /cancelledAt: r\.cancelled_at \|\| null/);
});

test("cancel action fits card head on desktop and phone without crowding rounds", () => {
  assert.match(css, /\.discussion-head-actions\{[^}]*display:flex;flex-wrap:wrap/);
  assert.match(css, /\.discussion-cancel-btn\{min-height:38px;white-space:nowrap\}/);
  assert.match(css, /\.status-chip\.status-cancelled\{/);
  assert.match(css, /\.discussion-cancelled-note\{/);
  assert.match(css, /@media \(max-width:860px\)[\s\S]*\.discussion-title\{flex:1 1 120px;min-width:0\}/);
  assert.match(css, /@media \(max-width:860px\)[\s\S]*\.discussion-head-actions\{\s+flex:0 1 48%;max-width:48%/);
  assert.match(css, /@media \(max-width:860px\)[\s\S]*\.discussion-cancel-btn\{order:-1;min-height:42px\}/);
});
