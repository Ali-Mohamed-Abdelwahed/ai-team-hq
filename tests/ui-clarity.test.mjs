import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const html = readFileSync(new URL("index.html", root), "utf8");
const app = readFileSync(new URL("app.js", root), "utf8");
const css = readFileSync(new URL("styles.css", root), "utf8");

test("discussion panel is bounded with an internal scroll body above messages/composer", () => {
  assert.match(html, /class="discussions-body"/);
  assert.ok(html.indexOf('class="discussions-panel"') < html.indexOf('id="messages"'));
  assert.ok(html.indexOf('id="messages"') < html.indexOf('class="composer"'));
  assert.match(css, /\.discussions-panel\[open\]\{max-height:min\(28dvh,300px\)\}/);
  assert.match(css, /\.discussions-body\{max-height:calc\(min\(28dvh,300px\) - 42px\)\}/);
  assert.match(css, /\.app-shell>\*\{min-width:0\}/);
  assert.match(css, /\.discussions-body\{[^}]*overflow-y:auto/);
  assert.match(css, /\.messages\{flex:1 1 150px;min-height:126px\}/);
  assert.match(css, /\.composer\{flex:none/);
});

test("member chips wrap on desktop and show a persistent scroll affordance on phone", () => {
  assert.match(css, /\.member-chips\{[^}]*display:grid;grid-template-columns:repeat\(auto-fit,minmax\(min\(168px,100%\),1fr\)\)/);
  assert.match(css, /@media \(max-width:860px\)[\s\S]*\.member-chips\{[^}]*overflow-x:auto/);
  assert.match(css, /\.member-chips::-webkit-scrollbar-thumb\{background:rgba\(167,139,250,\.72\)/);
  assert.match(css, /mask-image:linear-gradient/);
  assert.match(app, /shortConnectionLabel\(s\)/);
  assert.match(app, /aria-label="' \+ esc\(s\.name/);
});

test("Latin handles are bidi-isolated in text and rendered HTML", () => {
  assert.match(app, /\\u2066@.*\\u2069/);
  assert.match(app, /<bdi class="handle-ltr" dir="ltr">@/);
  assert.match(app, /class="mention-handle" dir="ltr"/);
  assert.match(css, /\.handle-ltr,\.mention-handle\{direction:ltr;unicode-bidi:isolate/);
});

test("discussion participants expose replied, waiting, unconnected, and skipped states", () => {
  for (const state of ["replied", "waiting", "unconnected", "skipped"]) {
    assert.match(app, new RegExp(`"${state}"`));
    assert.match(css, new RegExp(`\\.disc-state-${state}\\{`));
  }
  assert.match(app, /participantStateLabel/);
  assert.match(css, /\.discussion-participants\{[^}]*display:grid/);
  assert.match(css, /\.round-steps li\{[^}]*min-height:42px/);
});

test("secondary header actions move to More without losing their controls", () => {
  const more = html.slice(html.indexOf('class="top-more"'), html.indexOf("</details>", html.indexOf('class="top-more"')));
  for (const id of ["checkRepliesBtn", "shortcutsBtn", "pwaSettingsBtn", "changePasswordBtn", "logoutBtn"]) {
    assert.match(more, new RegExp(`id="${id}"`));
  }
  for (const id of ["searchBtn", "addAgentBtn", "pwaInstallBtn", "pwaUpdateBtn"]) {
    assert.match(html, new RegExp(`id="${id}"`));
    assert.doesNotMatch(more, new RegExp(`id="${id}"`));
  }
  assert.match(app, /document\.querySelector\("\.top-more"\)/);
});

test("message packet is a cancellable overlay that preserves the composer draft", () => {
  assert.match(html, /id="messagePacketBox" role="dialog"/);
  assert.match(html, /id="cancelMessagePacketBtn"[^>]*>إلغاء الحزمة/);
  assert.ok(html.indexOf('id="cancelMessagePacketBtn"') < html.indexOf('id="messagePacketText"'));
  assert.match(css, /\.packet-box\{[^}]*position:fixed/);
  assert.match(css, /\.packet-box\[hidden\]\{display:none !important\}/);
  assert.match(css, /\.packet-box textarea\{[^}]*overflow-y:auto/);
  assert.match(css, /@media \(max-width:860px\)[\s\S]*\.packet-box\{[^}]*max-height:min\(46dvh,430px\)/);

  const start = app.indexOf("function closeMessagePacket()");
  const end = app.indexOf("\n  // ---------- المهام ----------", start);
  assert.ok(start >= 0 && end > start);
  const closeBody = app.slice(start, end);
  assert.match(closeBody, /box\.hidden = true/);
  assert.match(closeBody, /\$\("messagePacketText"\)\.value = ""/);
  assert.match(closeBody, /\$\("composerText"\)\.focus\(\{ preventScroll: true \}\)/);
  assert.doesNotMatch(closeBody, /\$\("composerText"\)\.value\s*=/);
  assert.doesNotMatch(closeBody, /clipboard|execCommand|createMessage|requestSubmit|store\./);
  assert.match(app, /\$\("cancelMessagePacketBtn"\)\.addEventListener\("click", closeMessagePacket\)/);
  assert.match(app, /if \(e\.key === "Escape" && closeMessagePacket\(\)\)/);
});

test("packet copy reports success and failure honestly", () => {
  assert.match(app, /navigator\.clipboard\.writeText\(text\)\.then\(done, failed\)/);
  assert.match(app, /hintEl\.classList\.add\("is-success"\)/);
  assert.match(app, /hintEl\.classList\.add\("is-error"\)/);
  assert.match(app, /ما قدرتش أنسخ تلقائيًا/);
  assert.doesNotMatch(app, /writeText\(text\)\.then\(done, function \(\) \{ done\(\); \}\)/);
  assert.match(css, /\.hint\.is-success\{/);
  assert.match(css, /\.hint\.is-error\{/);
});

test("room rows are compact, badge cannot overlap the name, and scrolling is visible", () => {
  assert.match(app, /class="room-btn-main"><span class="room-name">/);
  assert.match(app, /<\/span>' \+\s*'<span class="room-count">/);
  assert.doesNotMatch(app, /"<b>" \+ esc\(p\.name\) \+ '<span class="room-count">/);
  assert.match(css, /\.rooms-panel\{display:flex;flex-direction:column;overflow:hidden/);
  assert.match(css, /\.rooms-list\{[^}]*overflow-y:auto[^}]*scrollbar-color:rgba\(167,139,250,\.72\)/);
  assert.match(css, /\.rooms-list\{[^}]*mask-image:linear-gradient\(to bottom/);
  assert.match(css, /\.rooms-list::-webkit-scrollbar-thumb\{background:rgba\(167,139,250,\.72\)/);
  assert.match(css, /\.room-btn\{display:grid;gap:1px;min-height:48px;padding:7px 9px\}/);
  assert.match(css, /\.room-btn-main\{[^}]*display:flex[^}]*justify-content:space-between[^}]*min-width:0/);
  assert.match(css, /\.room-name\{[^}]*min-width:0[^}]*overflow-wrap:anywhere/);
  assert.match(css, /\.room-count\{[^}]*flex:none[^}]*white-space:nowrap/);
  assert.match(css, /@media \(max-width:860px\)[\s\S]*\.room-btn-main\{flex-direction:column/);
  assert.match(css, /@media \(max-width:860px\)[\s\S]*\.rooms-list\{[^}]*overflow-x:auto/);
});
