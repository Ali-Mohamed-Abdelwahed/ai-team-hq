/* search.js — بحث عربي محلي داخل رسائل مقر فريق AI.
 *
 * وحدة منطق نقية: لا DOM ولا شبكة ولا صلاحيات. app.js يجلب أحدث
 * الرسائل عبر نفس جلسة Supabase وRLS الحالية (store.listSearchMessages)
 * ثم يمررها هنا. التطبيع يجعل «زراعة» تطابق «زراعه» و«الألمانيا»
 * تطابق «المانيا» والأرقام المشرقية تطابق الغربية، من غير ادعاء فهم
 * جذور صرفية: المطابقة جزئية حرفية بعد التطبيع فقط.
 *
 * المقتطف يرجع مقاطع نصية {text, match} من النص الأصلي كما هو،
 * وapp.js يهرب كل مقطع قبل وضعه في HTML ويغلّف المتطابق بـ<mark>،
 * فلا حقن HTML من جسم الرسالة أبدًا.
 */
(function (global) {
  "use strict";

  var DIACRITICS = /[\u064B-\u065F\u0670\u06D6-\u06ED]/;
  var TATWEEL = "\u0640";

  function normalizeChar(ch) {
    if (ch === TATWEEL || DIACRITICS.test(ch)) return "";
    if (ch === "إ" || ch === "أ" || ch === "آ" || ch === "ٱ") return "ا";
    if (ch === "ى") return "ي";
    if (ch === "ة") return "ه";
    var code = ch.charCodeAt(0);
    if (code >= 0x0660 && code <= 0x0669) return String(code - 0x0660); // ٠-٩
    if (code >= 0x06F0 && code <= 0x06F9) return String(code - 0x06F0); // ۰-۹
    return ch.toLowerCase();
  }

  // تطبيع مع خريطة مواضع: map[i] موضع الحرف الأصلي المقابل للحرف
  // المطبّع i، حتى نميّز التطابق في النص الأصلي لا المطبّع.
  // المسافات المتتالية تنهار لمسافة واحدة، وحواف النص تُقص.
  function normalizeWithMap(text) {
    var raw = String(text == null ? "" : text);
    var out = [];
    var map = [];
    var pendingSpaceAt = -1;
    for (var i = 0; i < raw.length; i++) {
      var ch = raw[i];
      if (/\s/.test(ch)) {
        if (out.length && pendingSpaceAt === -1) pendingSpaceAt = i;
        continue;
      }
      var norm = normalizeChar(ch);
      if (!norm) continue;
      if (pendingSpaceAt !== -1) {
        out.push(" ");
        map.push(pendingSpaceAt);
        pendingSpaceAt = -1;
      }
      // حرف قد ينتج أكثر من حرف بعد خفض الحالة (نادر)؛ كل ناتج
      // يشير لنفس الموضع الأصلي.
      for (var j = 0; j < norm.length; j++) {
        out.push(norm[j]);
        map.push(i);
      }
    }
    return { text: out.join(""), map: map, originalLength: raw.length };
  }

  function normalizeArabic(text) {
    return normalizeWithMap(text).text;
  }

  function queryTokens(query) {
    var norm = normalizeArabic(query);
    if (!norm) return [];
    var seen = {};
    return norm.split(" ").filter(function (t) {
      if (!t || seen[t]) return false;
      seen[t] = true;
      return true;
    });
  }

  function countOccurrences(haystack, needle, cap) {
    var count = 0;
    var at = haystack.indexOf(needle);
    while (at !== -1 && count < cap) {
      count++;
      at = haystack.indexOf(needle, at + Math.max(1, needle.length));
    }
    return count;
  }

  function parseTime(value) {
    if (value == null || value === "") return null;
    var t = typeof value === "number" ? value : Date.parse(value);
    return isNaN(t) ? null : t;
  }

  function passesFilters(message, filters) {
    filters = filters || {};
    if (filters.roomId && filters.roomId !== "all" &&
        message.roomId !== filters.roomId) return false;
    if (filters.senderId && filters.senderId !== "all" &&
        message.senderId !== filters.senderId) return false;
    var from = parseTime(filters.from);
    var to = parseTime(filters.to);
    if (from !== null || to !== null) {
      var at = parseTime(message.createdAt);
      if (at === null) return false;
      if (from !== null && at < from) return false;
      if (to !== null && at > to) return false;
    }
    return true;
  }

  // مقتطف من النص الأصلي حول أول تطابق، مقسمًا لمقاطع عادية ومتطابقة.
  // radius عدد حروف تقريبي قبل التطابق وبعده في النص الأصلي.
  function makeSnippet(body, query, radius) {
    var raw = String(body == null ? "" : body);
    var limit = typeof radius === "number" && radius > 0 ? radius : 90;
    var norm = normalizeWithMap(raw);
    var phrase = normalizeArabic(query);
    var tokens = queryTokens(query);
    var needles = phrase && tokens.length > 1 ? [phrase].concat(tokens) : tokens;

    var firstAt = -1;
    var firstLen = 0;
    needles.forEach(function (needle) {
      var at = norm.text.indexOf(needle);
      if (at !== -1 && (firstAt === -1 || at < firstAt)) {
        firstAt = at;
        firstLen = needle.length;
      }
    });
    if (firstAt === -1) {
      var head = raw.slice(0, limit * 2);
      return {
        segments: head ? [{ text: head, match: false }] : [],
        truncatedStart: false,
        truncatedEnd: raw.length > head.length
      };
    }

    var matchStart = norm.map[firstAt];
    var matchEndNorm = firstAt + firstLen - 1;
    var matchEnd = (norm.map[matchEndNorm] != null ? norm.map[matchEndNorm] : matchStart) + 1;
    var start = Math.max(0, matchStart - limit);
    var end = Math.min(raw.length, matchEnd + limit);
    // لا نقطع كلمة في المنتصف عند الحواف إن أمكن بسهولة.
    if (start > 0) {
      var sp = raw.indexOf(" ", start);
      if (sp !== -1 && sp < matchStart) start = sp + 1;
    }
    if (end < raw.length) {
      var ep = raw.lastIndexOf(" ", end);
      if (ep > matchEnd) end = ep;
    }

    // كل مواضع التطابق داخل نافذة المقتطف، بمواضع النص الأصلي.
    var ranges = [];
    needles.forEach(function (needle) {
      var at = norm.text.indexOf(needle);
      while (at !== -1) {
        var s = norm.map[at];
        var e = (norm.map[at + needle.length - 1] != null
          ? norm.map[at + needle.length - 1] : s) + 1;
        if (e > start && s < end) {
          ranges.push([Math.max(s, start), Math.min(e, end)]);
        }
        at = norm.text.indexOf(needle, at + Math.max(1, needle.length));
      }
    });
    ranges.sort(function (a, b) { return a[0] - b[0] || b[1] - a[1]; });
    var merged = [];
    ranges.forEach(function (r) {
      var last = merged[merged.length - 1];
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
      else merged.push([r[0], r[1]]);
    });

    var segments = [];
    var cursor = start;
    merged.forEach(function (r) {
      if (r[0] > cursor) segments.push({ text: raw.slice(cursor, r[0]), match: false });
      segments.push({ text: raw.slice(r[0], r[1]), match: true });
      cursor = r[1];
    });
    if (cursor < end) segments.push({ text: raw.slice(cursor, end), match: false });
    return {
      segments: segments,
      truncatedStart: start > 0,
      truncatedEnd: end < raw.length
    };
  }

  // بحث جزئي متعدد الكلمات: أي كلمة متطابقة تؤهل الرسالة، والترتيب
  // عبارة كاملة أولًا، ثم عدد الكلمات المتطابقة، ثم تكرارها، ثم الأحدث.
  function searchMessages(messages, query, filters, options) {
    var tokens = queryTokens(query);
    if (!tokens.length || !Array.isArray(messages)) return [];
    var phrase = normalizeArabic(query);
    var maxResults = options && options.maxResults > 0 ? options.maxResults : 100;
    var results = [];
    messages.forEach(function (message) {
      if (!message || !passesFilters(message, filters)) return;
      var normBody = normalizeArabic(message.body);
      if (!normBody) return;
      var matched = 0;
      var occurrences = 0;
      tokens.forEach(function (token) {
        var n = countOccurrences(normBody, token, 5);
        if (n > 0) {
          matched++;
          occurrences += n;
        }
      });
      if (!matched) return;
      var phraseHit = tokens.length > 1 && normBody.indexOf(phrase) !== -1;
      var score = (phraseHit ? 10000 : 0) + matched * 100 + Math.min(occurrences, 20);
      results.push({
        message: message,
        score: score,
        matchedTokens: matched,
        totalTokens: tokens.length,
        phraseHit: phraseHit,
        snippet: makeSnippet(message.body, query, options && options.snippetRadius)
      });
    });
    results.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      var ta = parseTime(a.message.createdAt) || 0;
      var tb = parseTime(b.message.createdAt) || 0;
      if (tb !== ta) return tb - ta;
      return String(b.message.id).localeCompare(String(a.message.id));
    });
    return results.slice(0, maxResults);
  }

  var api = {
    normalizeArabic: normalizeArabic,
    normalizeWithMap: normalizeWithMap,
    queryTokens: queryTokens,
    makeSnippet: makeSnippet,
    searchMessages: searchMessages
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.HQSearch = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
