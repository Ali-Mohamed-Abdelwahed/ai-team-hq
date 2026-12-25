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

test("member chips are one fixed-size draggable scroll strip, never wrapped or shrunk", () => {
  const strip = css.slice(css.lastIndexOf("/* شريط أعضاء واحد قابل للسحب"));
  assert.ok(strip.length > 0);
  assert.match(strip, /\.member-chips\{[^}]*display:flex;flex-wrap:nowrap/);
  assert.match(strip, /\.member-chips\{[^}]*height:62px;min-height:62px;max-height:62px/);
  assert.match(strip, /\.member-chips\{[^}]*overflow-x:auto;overflow-y:hidden/);
  assert.match(strip, /\.member-chips\{[^}]*align-items:flex-start/);
  assert.match(strip, /\.member-chips\{[^}]*padding:6px 10px 10px;gap:6px/);
  assert.match(strip, /scroll-padding-inline:10px/);
  assert.match(strip, /\.member-chips\{[^}]*cursor:grab/);
  assert.match(strip, /\.member-chip\{[^}]*flex:0 0 190px;width:190px;height:46px;min-height:46px/);
  assert.match(strip, /@media \(max-width:860px\)[\s\S]*\.member-chips\{[^}]*padding:7px 10px 9px;gap:7px/);
  assert.match(strip, /@media \(max-width:860px\)[\s\S]*\.member-chip\{flex:0 0 154px;width:154px\}/);
  assert.doesNotMatch(strip, /display:grid|flex-wrap:wrap/);
  // scrollbar رفيع محجوز مكانه في حشو الحاوية، mauve عند hover/focus
  // على سطح المكتب وظاهر دائمًا على الهاتف، مع تلاشي جهة المحتوى المخفي.
  assert.match(strip, /\.member-chips::-webkit-scrollbar\{height:6px\}/);
  assert.match(strip, /\.member-chips:hover::-webkit-scrollbar-thumb,[\s\S]*background:rgba\(167,139,250,\.55\)/);
  assert.match(strip, /@media \(max-width:860px\)[\s\S]*\.member-chips::-webkit-scrollbar-thumb\{background:rgba\(167,139,250,\.72\)\}/);
  assert.match(strip, /\.member-chips\.fade-left\{[^}]*mask-image:linear-gradient\(to right,transparent 0,#000 18px/);
  assert.match(strip, /\.member-chips\.fade-right\{[^}]*mask-image:linear-gradient\(to right,#000 0,#000 calc\(100% - 18px\),transparent 100%\)/);
  assert.match(strip, /\.member-chip:focus-visible\{outline:2px solid var\(--mauve\)/);
  // سحب ماوس لا يتحول لنقرة، عجلة أفقية، أسهم/Home/End،
  // وحفظ موضع التمرير والتركيز عبر إعادة رسم الشيبس.
  assert.match(app, /setupMemberChipsScroll/);
  assert.match(app, /box\.addEventListener\("pointerdown"/);
  assert.match(app, /box\.scrollLeft = drag\.startScroll - dx/);
  assert.match(app, /suppressClickUntil = Date\.now\(\) \+ 250/);
  assert.match(app, /box\.addEventListener\("wheel"/);
  assert.match(app, /box\.scrollLeft \+= rtl \? -delta : delta/);
  assert.match(app, /e\.key === "ArrowLeft"/);
  assert.match(app, /e\.key === "Home"/);
  assert.match(app, /e\.key === "End"/);
  assert.match(app, /var previousScrollLeft = chipsBox\.scrollLeft/);
  assert.match(app, /chipsBox\.scrollLeft = previousScrollLeft/);
  assert.match(app, /restored\.focus\(\{ preventScroll: true \}\)/);
  assert.match(app, /function scrollMemberChipIntoView\(chip, smooth\)/);
  assert.match(app, /function updateMemberChipsFade\(box\)/);
  assert.match(app, /pos > 14/);
  assert.match(app, /shortConnectionLabel\(s\)/);
  assert.match(app, /aria-label="' \+ esc\(s\.name/);
  assert.match(app, /aria-pressed="/);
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

test("roles and permissions are stated concisely in the team drawer", () => {
  const team = html.slice(html.indexOf('id="tab-team"'), html.indexOf('id="tab-tasks"'));
  assert.match(team, /class="roles-card" aria-labelledby="rolesTitle"/);
  assert.match(team, /<h3 id="rolesTitle">المناصب والصلاحيات<\/h3>/);
  assert.ok(team.indexOf("فريقك يا Ali") < team.indexOf("المناصب والصلاحيات"));
  assert.ok(team.indexOf("المناصب والصلاحيات") < team.indexOf('id="seatsGrid"'));
  const list = team.slice(team.indexOf('class="roles-card"'), team.indexOf("</section>", team.indexOf('class="roles-card"')));
  assert.equal((list.match(/<li>/g) || []).length, 4);
  assert.match(list, /Ali:<\/b> رئيس المشروع وصاحب القرار الأخير/);
  assert.match(list, /اعتماد التنفيذ الخارجي\/الفولدر\/الإرسال\/النشر\/الصرف\/الحسابات عنده بـ«اعتمد مرة» على النطاق الدقيق/);
  assert.match(list, /Muse:<\/b> مساعد رئيس المشروع ورئيس تشغيل الفريق/);
  assert.match(list, /يوزع الداخلي الآمن بنطاق محدد لمنفذ ومراجع مستقل، ولا يعتمد تنفيذه ولا ينتحل Ali/);
  assert.match(list, /نائب بوابة مستقل:<\/b> يراجع اقتراحات التنفيذ قبل Ali، خصوصًا اقتراحات Muse/);
  assert.match(list, /باقي الأعضاء:<\/b> بحث وتنفيذ ومراجعة ونقد داخل النطاق فقط/);
  assert.match(css, /\.roles-card\{[^}]*background:var\(--panel\)[^}]*border:1px solid var\(--line\)/);
  assert.match(css, /\.roles-card li\{[^}]*overflow-wrap:anywhere/);
  assert.doesNotMatch(css, /\.roles-card\{[^}]*(height:|overflow:hidden|white-space:nowrap)/);
});
