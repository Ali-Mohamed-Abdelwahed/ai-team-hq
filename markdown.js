/* markdown.js — عرض Markdown آمن لرسائل أعضاء فريق AI فقط.
 *
 * القرار الموثق: رسائل الأعضاء (senderType="agent") وردود جلسات
 * النقاش وتركيب الجولة ٤ تُعرض Markdown عبر marked ثم DOMPurify.
 * رسائل Ali والرسائل النظامية تبقى نصًا مهربًا كما كانت في app.js،
 * فلا نوسع سطح الحقن بلا حاجة.
 *
 * المكتبات مثبتة محليًا في vendor/ بإصدارات محددة وتراخيصها،
 * ولا CDN متغير. انظر vendor/README.md للنسبة والإصدارات والبصمات.
 */
(function (global) {
  "use strict";

  var ALLOWED_TAGS = [
    "p", "br", "strong", "em", "del", "s", "code", "pre", "blockquote",
    "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "a",
    "table", "thead", "tbody", "tfoot", "tr", "th", "td", "hr", "span"
  ];
  var ALLOWED_ATTR = ["href", "title", "class", "align", "dir"];
  var FORBID_TAGS = [
    "script", "iframe", "object", "embed", "form", "style", "img",
    "input", "button", "svg", "math", "video", "audio", "source",
    "link", "meta", "base", "title", "textarea", "select", "option"
  ];

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  // بروتوكولات الروابط المسموحة فقط. أي شيء آخر (file:, javascript:,
  // data:, vbscript: ...) لا يتحول لرابط قابل للضغط أبدًا.
  function safeHref(href) {
    var raw = String(href == null ? "" : href)
      .replace(/[\u0000-\u0020\u007f]/g, "").trim();
    if (/^(https?:|mailto:)/i.test(raw)) return raw;
    if (/^#[^\s]*$/.test(raw)) return raw;
    return null;
  }
  function isFileHref(href) {
    return /^file:/i.test(String(href == null ? "" : href).trim());
  }
  function decodeHref(href) {
    var raw = String(href == null ? "" : href).trim();
    try { return decodeURI(raw); } catch (e) { return raw; }
  }

  function createRenderer(deps) {
    deps = deps || {};
    var MarkedCtor = deps.Marked;
    var purify = deps.DOMPurify;
    if (!MarkedCtor || !purify || typeof purify.sanitize !== "function") {
      return null;
    }

    var marked = new MarkedCtor({ breaks: true, gfm: true });
    marked.use({
      renderer: {
        link: function (token) {
          var text = this.parser.parseInline(token.tokens || []);
          var href = safeHref(token.href);
          if (!href) {
            // file:// يظهر كنص واضح بمساره (ردود Antigravity المحلية)،
            // وباقي البروتوكولات الخطرة يظهر نص الرابط فقط.
            if (isFileHref(token.href)) {
              return text + ' <span class="md-file-path" dir="ltr">(' +
                esc(decodeHref(token.href)) + ")</span>";
            }
            return text;
          }
          var title = token.title ? ' title="' + esc(token.title) + '"' : "";
          return '<a href="' + esc(href) + '"' + title + ">" + text + "</a>";
        },
        image: function (token) {
          // الصور الخارجية معطلة افتراضيًا: لا تحميل ولا تتبع،
          // ويظهر النص البديل فقط.
          var alt = String(token.text || "").trim();
          return esc(alt ? "[صورة: " + alt + "]" : "[صورة]");
        },
        checkbox: function (token) {
          return token.checked ? "☑ " : "☐ ";
        }
      }
    });

    if (!purify.__hqMarkdownHooks) {
      purify.__hqMarkdownHooks = true;
      purify.addHook("uponSanitizeAttribute", function (node, data) {
        var name = String(data.attrName || "").toLowerCase();
        if (name === "href") {
          var href = safeHref(data.attrValue);
          if (!href) data.keepAttr = false;
          else data.attrValue = href;
        } else if (name === "class") {
          // class مسموح فقط لوسم لغة كتلة الكود ولكلاس مسار file://
          // الذي نولّده نحن، حتى لا يستطيع عضو انتحال كلاسات واجهة
          // المقر داخل رسالته.
          var tag = String(node.tagName || "").toLowerCase();
          var value = String(data.attrValue || "");
          var ok = (tag === "code" && /^language-[\w-]+$/.test(value)) ||
            (tag === "span" && value === "md-file-path");
          if (!ok) data.keepAttr = false;
        } else if (name === "dir") {
          if (!/^(ltr|rtl|auto)$/.test(String(data.attrValue || ""))) {
            data.keepAttr = false;
          }
        } else if (name === "align") {
          if (!/^(left|right|center)$/.test(String(data.attrValue || ""))) {
            data.keepAttr = false;
          }
        }
      });
      purify.addHook("afterSanitizeAttributes", function (node) {
        if (String(node.tagName || "").toLowerCase() === "a" &&
            node.getAttribute && node.getAttribute("href")) {
          node.setAttribute("rel", "noopener noreferrer");
          node.setAttribute("target", "_blank");
        }
      });
    }

    function render(body) {
      var html = marked.parse(String(body == null ? "" : body));
      return purify.sanitize(html, {
        ALLOWED_TAGS: ALLOWED_TAGS,
        ALLOWED_ATTR: ALLOWED_ATTR,
        FORBID_TAGS: FORBID_TAGS,
        FORBID_ATTR: ["style", "id", "name", "target", "rel", "src", "srcset", "action", "formaction", "xlink:href"],
        ALLOW_DATA_ATTR: false,
        ALLOW_ARIA_ATTR: false,
        ALLOW_UNKNOWN_PROTOCOLS: false
      });
    }

    return { render: render };
  }

  // تحسينات بعد الإدراج في DOM: تمييز المنشنات في العقد النصية فقط
  // (لا داخل كود أو رابط)، وزر نسخ لكل كتلة كود. تعمل على جذر
  // الحاوية وتُستدعى بعد كل رسم؛ idempotent بعلامة data-md-enhanced.
  var MENTION_RE = /@([^\s@،,.!?؟:;()[\]{}"']+)/g;
  function enhance(root) {
    if (!root || !root.querySelectorAll) return;
    var doc = root.ownerDocument || global.document;
    if (!doc) return;

    root.querySelectorAll(".msg-body.md:not([data-md-enhanced])").forEach(function (body) {
      body.setAttribute("data-md-enhanced", "1");

      var walker = doc.createTreeWalker(body, 4 /* NodeFilter.SHOW_TEXT */);
      var textNodes = [];
      var node;
      while ((node = walker.nextNode())) {
        var parent = node.parentNode;
        var skip = false;
        while (parent && parent !== body) {
          var tag = String(parent.tagName || "").toLowerCase();
          if (tag === "code" || tag === "pre" || tag === "a") { skip = true; break; }
          parent = parent.parentNode;
        }
        if (!skip && node.nodeValue.indexOf("@") !== -1) textNodes.push(node);
      }
      textNodes.forEach(function (textNode) {
        var text = textNode.nodeValue;
        MENTION_RE.lastIndex = 0;
        if (!MENTION_RE.test(text)) return;
        MENTION_RE.lastIndex = 0;
        var frag = doc.createDocumentFragment();
        var last = 0;
        var match;
        while ((match = MENTION_RE.exec(text))) {
          if (match.index > last) {
            frag.appendChild(doc.createTextNode(text.slice(last, match.index)));
          }
          var span = doc.createElement("span");
          span.className = "mention";
          span.setAttribute("dir", "ltr");
          span.textContent = "@" + match[1];
          frag.appendChild(span);
          last = match.index + match[0].length;
        }
        if (last < text.length) frag.appendChild(doc.createTextNode(text.slice(last)));
        textNode.parentNode.replaceChild(frag, textNode);
      });

      body.querySelectorAll("pre").forEach(function (pre) {
        if (pre.querySelector(".md-copy-btn")) return;
        var btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "md-copy-btn";
        btn.textContent = "نسخ";
        btn.setAttribute("aria-label", "نسخ الكود");
        btn.addEventListener("click", function () {
          var code = pre.querySelector("code");
          var text = code ? code.textContent : pre.textContent;
          function done() {
            btn.textContent = "اتنسخ ✓";
            setTimeout(function () { btn.textContent = "نسخ"; }, 1600);
          }
          if (global.navigator && global.navigator.clipboard &&
              global.navigator.clipboard.writeText) {
            global.navigator.clipboard.writeText(text).then(done, function () {
              fallbackCopy(doc, text); done();
            });
          } else {
            fallbackCopy(doc, text); done();
          }
        });
        pre.appendChild(btn);
      });
    });
  }
  function fallbackCopy(doc, text) {
    var ta = doc.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    doc.body.appendChild(ta);
    ta.select();
    try { doc.execCommand("copy"); } catch (e) { /* النسخ اليدوي يبقى متاحًا */ }
    doc.body.removeChild(ta);
  }

  var browserRenderer = null;
  function renderAgentMarkdown(body) {
    if (!browserRenderer) {
      var MarkedCtor = global.marked && global.marked.Marked;
      browserRenderer = createRenderer({ Marked: MarkedCtor, DOMPurify: global.DOMPurify });
      if (!browserRenderer) return null;
    }
    try {
      return browserRenderer.render(body);
    } catch (e) {
      return null;
    }
  }

  var api = {
    createRenderer: createRenderer,
    renderAgentMarkdown: renderAgentMarkdown,
    enhance: enhance,
    safeHref: safeHref
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.HQMarkdown = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
