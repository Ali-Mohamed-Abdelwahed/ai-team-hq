// اختبارات Markdown الآمن لرسائل الأعضاء (markdown.js + vendor/).
// تشغيل: npm test  (يحتاج jsdom كاعتماد تطوير فقط لتشغيل DOMPurify
// في Node؛ المتصفح يستخدم DOM الحقيقي ولا يحتاج jsdom).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const dom = new JSDOM("<!doctype html><html dir=\"rtl\"><body></body></html>");

// marked المثبت محليًا: UMD يعرّف global marked في سياق متصفح.
const markedCtx = { console };
markedCtx.globalThis = markedCtx;
vm.createContext(markedCtx);
vm.runInContext(
  readFileSync(new URL("../vendor/marked-18.4.4.umd.js", import.meta.url), "utf8"),
  markedCtx
);
assert.equal(typeof markedCtx.marked.Marked, "function", "marked vendor loads");

// DOMPurify المثبت محليًا: UMD factory تأخذ window.
const purifyFactory = require("../vendor/dompurify-3.5.2.min.js");
const DOMPurify = purifyFactory(dom.window);
assert.equal(DOMPurify.version, "3.5.2");

const HQMarkdown = require("../markdown.js");
const renderer = HQMarkdown.createRenderer({
  Marked: markedCtx.marked.Marked,
  DOMPurify
});
assert.ok(renderer, "renderer created");
const render = (body) => renderer.render(body);

function assertNoExecutable(html) {
  assert.doesNotMatch(html, /<script[\s>]/i);
  assert.doesNotMatch(html, /<iframe[\s>]/i);
  assert.doesNotMatch(html, /<object[\s>]/i);
  assert.doesNotMatch(html, /<embed[\s>]/i);
  assert.doesNotMatch(html, /<form[\s>]/i);
  assert.doesNotMatch(html, /<style[\s>]/i);
  assert.doesNotMatch(html, /<img[\s>]/i);
  assert.doesNotMatch(html, /\son\w+\s*=/i);
  assert.doesNotMatch(html, /href\s*=\s*["']?\s*(javascript|data|vbscript|file):/i);
}

test("XSS: script tag is removed, text survives", () => {
  const html = render("قبل <script>alert(1)</script> بعد");
  assertNoExecutable(html);
  assert.match(html, /قبل/);
  assert.match(html, /بعد/);
});

test("XSS: img onerror removed entirely", () => {
  const html = render('<img src=x onerror="alert(1)">نص');
  assertNoExecutable(html);
  assert.match(html, /نص/);
});

test("XSS: javascript: markdown link becomes plain text", () => {
  const html = render("[اضغط](javascript:alert(1))");
  assertNoExecutable(html);
  assert.doesNotMatch(html, /<a[\s>]/);
  assert.match(html, /اضغط/);
});

test("XSS: raw HTML javascript href and on* attributes stripped", () => {
  const html = render('<a href="javascript:alert(1)" onclick="alert(2)">رابط</a> <p onmouseover="alert(3)">فقرة</p>');
  assertNoExecutable(html);
  assert.match(html, /رابط/);
  assert.match(html, /فقرة/);
});

test("XSS: iframe/object/embed/form/style removed", () => {
  const html = render(
    '<iframe src="https://evil.example"></iframe>' +
    '<object data="x"></object><embed src="x">' +
    '<form action="https://evil.example"><input name="q"></form>' +
    "<style>body{display:none}</style>سليم"
  );
  assertNoExecutable(html);
  assert.doesNotMatch(html, /<input[\s>]/i);
  assert.match(html, /سليم/);
});

test("XSS: data: and vbscript: links not clickable, class spoofing stripped", () => {
  const html = render(
    "[أ](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==) " +
    "[ب](vbscript:msgbox) " +
    '<span class="msg msg-ali" style="color:red" id="x">مزيف</span>'
  );
  assertNoExecutable(html);
  assert.doesNotMatch(html, /<a[\s>]/);
  assert.doesNotMatch(html, /class="msg/);
  assert.doesNotMatch(html, /style=/);
  assert.match(html, /مزيف/);
});

test("file:// link from Antigravity shows as text with decoded path, not a link", () => {
  const html = render(
    "الملفان هما [index.html](file:///D:/Ali%20Things/antigravity-test/index.html) " +
    "و[README.md](file:///D:/Ali%20Things/antigravity-test/README.md)."
  );
  assertNoExecutable(html);
  assert.doesNotMatch(html, /<a[\s>]/);
  assert.match(html, /index\.html/);
  assert.match(html, /file:\/\/\/D:\/Ali Things\/antigravity-test\/index\.html/);
  assert.match(html, /md-file-path/);
});

test("external images disabled: alt text only, no img, no src load", () => {
  const html = render("![وصف الصورة](https://tracker.example/pixel.png)");
  assertNoExecutable(html);
  assert.match(html, /\[صورة: وصف الصورة\]/);
  assert.doesNotMatch(html, /tracker\.example/);
});

test("valid Arabic markdown: heading, list, emphasis, https link hardened", () => {
  const html = render(
    "## النتيجة\n\n- أول **مهم**\n- ثاني *خفيف*\n\n" +
    "راجع [المصدر الرسمي](https://example.com/docs) يا @Gemini"
  );
  assert.match(html, /<h2>النتيجة<\/h2>/);
  assert.match(html, /<li>أول <strong>مهم<\/strong><\/li>/);
  assert.match(html, /<em>خفيف<\/em>/);
  assert.match(html, /<a href="https:\/\/example\.com\/docs"[^>]*rel="noopener noreferrer"[^>]*>/);
  assert.match(html, /target="_blank"/);
  assert.match(html, /@Gemini/);
});

test("valid table and code block render, code escaped with language class", () => {
  const html = render(
    "| العضو | الحالة |\n|---|---:|\n| Antigravity | متصل |\n\n" +
    "```js\nconst x = 1 < 2 && \"<script>\";\n```\n\n" +
    "كود داخل السطر `a < b` ومهام:\n\n- [x] خلصت\n- [ ] لسه"
  );
  assert.match(html, /<table>/);
  assert.match(html, /<th>العضو<\/th>/);
  assert.match(html, /<td>Antigravity<\/td>/);
  assert.match(html, /<pre><code class="language-js">/);
  assert.match(html, /1 &lt; 2/);
  assert.doesNotMatch(html, /<script[\s>]/i);
  assert.match(html, /<code>a &lt; b<\/code>/);
  assert.match(html, /☑ خلصت/);
  assert.match(html, /☐ لسه/);
  assert.doesNotMatch(html, /<input[\s>]/i);
});

test("single newlines become line breaks like the old plain rendering", () => {
  const html = render("سطر أول\nسطر ثاني");
  assert.match(html, /سطر أول<br>سطر ثاني/);
});

test("enhance: mentions highlighted in text only, copy button added once", () => {
  const body = render("اسأل @Gemini و @instinct1 عن `code @Gemini`:\n\n```\n@Gemini in code\n```");
  dom.window.document.body.innerHTML =
    '<div id="box"><div class="msg-body md">' + body + "</div></div>";
  const box = dom.window.document.getElementById("box");
  HQMarkdown.enhance(box);
  HQMarkdown.enhance(box); // idempotent
  const mentions = box.querySelectorAll(".mention");
  assert.equal(mentions.length, 2);
  assert.equal(mentions[0].textContent, "@Gemini");
  assert.equal(mentions[1].textContent, "@instinct1");
  assert.equal(box.querySelectorAll(".md-copy-btn").length, 1);
  assert.match(box.querySelector("pre code").textContent, /@Gemini in code/);
});

test("browser globals path: vendor scripts + markdown.js auto-init like index.html", () => {
  const ctx = {
    console,
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    marked: markedCtx.marked,
    DOMPurify
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(
    readFileSync(new URL("../markdown.js", import.meta.url), "utf8"),
    ctx
  );
  const html = ctx.HQMarkdown.renderAgentMarkdown("**تمام** @Gemini <script>alert(1)</script>");
  assert.match(html, /<strong>تمام<\/strong>/);
  assert.doesNotMatch(html, /<script[\s>]/i);
});

test("safeHref allows only https/http/mailto/fragment", () => {
  assert.equal(HQMarkdown.safeHref("https://example.com"), "https://example.com");
  assert.equal(HQMarkdown.safeHref("mailto:a@example.com"), "mailto:a@example.com");
  assert.equal(HQMarkdown.safeHref("#قسم"), "#قسم");
  assert.equal(HQMarkdown.safeHref("javascript:alert(1)"), null);
  assert.equal(HQMarkdown.safeHref("data:text/html,x"), null);
  assert.equal(HQMarkdown.safeHref("file:///D:/x"), null);
  assert.equal(HQMarkdown.safeHref("  java\tscript:alert(1)"), null);
});
