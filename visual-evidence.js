/* visual-evidence.js — حزمة بصرية لمهام المقر.
 *
 * القاعدة بعد تعديل Ali 2026-12-25 08:33:
 * Muse يلتقط/يرفع السكرين افتراضيًا من مصدر مشروع متاح له
 * (صفحة حية في المتصفح، render محلي بنفس viewport، أو صورة
 * أرسلها Ali أصلًا في المحادثة/الملفات). لا تصوير سطح مكتب
 * كامل ولا نوافذ خارج نطاق المهمة، ويُقص ما خارج النطاق
 * وتُخفى الأسرار/النوافذ الخاصة قبل الإرسال.
 * لا يُطلب من Ali الرفع إلا بعد 3 محاولات حقيقية مختلفة
 * وموثقة فشلت؛ إعادة نفس المحاولة بلا تغيير لا تُحسب ثلاثًا.
 * رفع Ali اليدوي fallback ظاهر عند الحاجة، لا الخطوة الافتراضية.
 *
 * الوحدة نقية بلا DOM ولا شبكة حتى تعمل في الواجهة والاختبارات.
 * manifest يصف الصور ولا يحمل بايتاتها: مرجع خاص، بصمة، أبعاد،
 * viewport/zoom/تركيز/قبل-بعد/معيار بكسل/نسخ/خصوصية لكل صورة.
 * وجود manifest لا يعني أن عضوًا رأى الصورة؛ التوصيل الفعلي
 * مرفق بريد Instinct أو مدخل بصري Gemini، وGO يشترط تصريح
 * رؤية وترديد بصمات الصور كلها.
 */
(function (global) {
  "use strict";

  var MAX_IMAGES = 3;
  var MAX_IMAGE_BYTES = 5 * 1024 * 1024;
  var SHA256_RE = /^sha256:[0-9a-f]{64}$/;
  var SOURCES = ["muse_capture", "muse_upload", "ali_fallback"];
  var CAPTURE_METHODS = [
    "live_browser", "local_render", "conversation_file", "manual_fallback"
  ];
  var ATTEMPT_METHODS = [
    "live_browser", "local_render", "conversation_file",
    "private_bucket_upload", "gmail_attachment_prepare", "manual_fallback"
  ];
  var COMPARISON_ROLES = ["single", "before", "after"];
  var DEVICE_PROFILES = ["desktop", "phone-320", "phone-390", "custom"];

  function text(value, max) {
    var out = String(value == null ? "" : value).trim().replace(/\r\n?/g, "\n");
    return max ? out.slice(0, max) : out;
  }
  function pick(input, camel, snake) {
    if (!input) return undefined;
    return input[camel] != null ? input[camel] : input[snake];
  }
  function bool(value) {
    return value === true || value === "true" || value === 1 || value === "1";
  }
  function numberOrNull(value) {
    if (value == null || value === "") return null;
    var n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  function intOrNull(value) {
    var n = numberOrNull(value);
    return n != null && Number.isSafeInteger(n) ? n : null;
  }
  function normalizeViewport(value) {
    if (typeof value === "string") {
      var match = value.trim().match(/^(\d{2,5})\s*[x×]\s*(\d{2,5})$/i);
      return match ? { width: Number(match[1]), height: Number(match[2]) } : null;
    }
    if (value && typeof value === "object") {
      var width = intOrNull(value.width != null ? value.width : value.w);
      var height = intOrNull(value.height != null ? value.height : value.h);
      if (width != null && height != null) return { width: width, height: height };
    }
    return null;
  }
  function normalizeFocusPoint(value) {
    if (!value || typeof value !== "object") return null;
    var x = numberOrNull(value.x);
    var y = numberOrNull(value.y);
    if (x == null || y == null) return null;
    // نقبل نسبة 0..1 فقط في الصيغة القانونية؛ الإحداثي بالبكسل
    // يُكتب في focus_notes/pixel_acceptance حتى لا يلتبس المقياس.
    return { x: x, y: y };
  }
  function normalizeAttempt(raw) {
    raw = raw || {};
    return {
      attempted_at: text(pick(raw, "attemptedAt", "attempted_at") || raw.at, 80),
      method: text(raw.method, 80),
      source: text(raw.source || raw.target, 300),
      outcome: text(raw.outcome || raw.status, 30).toLowerCase(),
      reason: text(raw.reason || raw.error || raw.detail, 1000)
    };
  }
  function normalizeAttempts(value) {
    return Array.isArray(value) ? value.map(normalizeAttempt) : [];
  }
  function attemptFailureKey(attempt) {
    return [
      attempt.method,
      attempt.source.toLowerCase().replace(/\s+/g, " "),
      attempt.reason.toLowerCase().replace(/\s+/g, " ")
    ].join("|");
  }
  function distinctFailedAttempts(attempts) {
    var seen = {};
    var out = [];
    normalizeAttempts(attempts).forEach(function (attempt) {
      if (attempt.outcome !== "failure" && attempt.outcome !== "failed") return;
      if (!attempt.attempted_at || Number.isNaN(Date.parse(attempt.attempted_at)) ||
          ATTEMPT_METHODS.indexOf(attempt.method) === -1 ||
          attempt.reason.length < 8) return;
      var key = attemptFailureKey(attempt);
      if (seen[key]) return;
      seen[key] = true;
      out.push(attempt);
    });
    return out;
  }
  function uploadState(input) {
    var manifest = input && (input.images || input.source || input.upload_attempts ||
      input.uploadAttempts) ? normalizeManifest(input) : null;
    var attempts = manifest ? manifest.upload_attempts
      : normalizeAttempts(input);
    var source = manifest ? manifest.source : "";
    var failures = distinctFailedAttempts(attempts);
    var succeeded = attempts.some(function (attempt) {
      return attempt.outcome === "success" || attempt.outcome === "succeeded";
    }) || source === "muse_capture" || source === "muse_upload";
    var canRequestAli = !succeeded && failures.length >= 3;
    return {
      source: source,
      attempts: attempts,
      distinctFailedAttempts: failures,
      distinctFailureCount: failures.length,
      succeeded: succeeded,
      canRequestAli: canRequestAli,
      shouldRequestAli: canRequestAli,
      remainingMuseAttempts: succeeded ? 0 : Math.max(0, 3 - failures.length),
      status: source === "ali_fallback"
        ? "ali_fallback_after_3_failures"
        : succeeded
          ? "muse_uploaded_no_ali_request"
          : canRequestAli
            ? "ali_fallback_allowed_after_3_failures"
            : "muse_retry_no_ali_request",
      sourceLabel: source === "ali_fallback"
        ? "Ali fallback بعد 3 فشل موثقة"
        : source === "muse_capture"
          ? "Muse capture/upload"
          : source === "muse_upload"
            ? "Muse upload"
            : canRequestAli
              ? "يجوز طلب Ali fallback بعد 3 فشل موثقة"
              : "Muse يرفع افتراضيًا؛ لا طلب من Ali بعد"
    };
  }

  function sniffImageType(bytes) {
    var b = bytes instanceof Uint8Array ? bytes
      : bytes instanceof ArrayBuffer ? new Uint8Array(bytes)
      : Array.isArray(bytes) ? Uint8Array.from(bytes) : null;
    if (!b || b.length < 12) return "";
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
        b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) {
      return "image/png";
    }
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
    var ascii = function (start, end) {
      return String.fromCharCode.apply(null, Array.from(b.slice(start, end)));
    };
    if (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a") return "image/gif";
    if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
    if (ascii(4, 8) === "ftyp") {
      var brand = ascii(8, 12).toLowerCase();
      if (brand === "avif" || brand === "avis") return "image/avif";
      if (["heic", "heix", "hevc", "hevx", "mif1", "mif2", "msf1"]
          .indexOf(brand) !== -1) return "image/heic";
    }
    return "";
  }
  function extensionMime(filename) {
    if (/\.png$/i.test(filename || "")) return "image/png";
    if (/\.jpe?g$/i.test(filename || "")) return "image/jpeg";
    if (/\.heic$/i.test(filename || "")) return "image/heic";
    if (/\.avif$/i.test(filename || "")) return "image/avif";
    if (/\.gif$/i.test(filename || "")) return "image/gif";
    if (/\.webp$/i.test(filename || "")) return "image/webp";
    return "";
  }
  function validateFileSelection(files) {
    var list = Array.from(files || []);
    var errors = [];
    if (!list.length) {
      errors.push({ code: "visual_file_required",
        detail: "اختر صورة PNG أو JPG واحدة على الأقل للحزمة البصرية." });
    }
    if (list.length > MAX_IMAGES) {
      errors.push({ code: "visual_too_many_images",
        detail: "الحد الأقصى 3 صور في الحزمة البصرية الواحدة." });
    }
    list.forEach(function (file, index) {
      var name = text(file && file.name, 300) || ("صورة " + (index + 1));
      var declared = text(file && (file.type || file.mime_type || file.mimeType), 100)
        .toLowerCase();
      var byExtension = extensionMime(name);
      var sniffed = file && file.bytes ? sniffImageType(file.bytes) : "";
      var effective = sniffed || declared || byExtension;
      if (["image/png", "image/jpeg"].indexOf(effective) === -1) {
        errors.push({ code: "visual_file_type_rejected", filename: name,
          detail: name + ": PNG/JPG فقط؛ HEIC وAVIF وGIF (خصوصًا المتحرك) وWebP مرفوضة." });
      }
      if (sniffed && declared && sniffed !== declared) {
        errors.push({ code: "visual_file_type_mismatch", filename: name,
          detail: name + ": نوع الملف المعلن لا يطابق بايتاته؛ لا إعادة تسمية ولا تحويل صامت." });
      }
      if (sniffed && byExtension && sniffed !== byExtension) {
        errors.push({ code: "visual_file_extension_mismatch", filename: name,
          detail: name + ": امتداد الملف لا يطابق نوع الصورة الفعلي." });
      }
      var size = numberOrNull(file && (file.size != null ? file.size
        : pick(file, "sizeBytes", "size_bytes")));
      if (size == null || size <= 0 || size > MAX_IMAGE_BYTES) {
        errors.push({ code: "visual_file_size_rejected", filename: name,
          detail: name + ": كل صورة أكبر من صفر وحتى 5MB، بالحجم الأصلي بلا تصغير." });
      }
    });
    return { ok: errors.length === 0, errors: errors, count: list.length };
  }

  function normalizeImage(raw, defaults) {
    raw = raw || {};
    defaults = defaults || {};
    function field(camel, snake, fallback) {
      var value = pick(raw, camel, snake);
      if (value == null || value === "") value = pick(defaults, camel, snake);
      return value == null || value === "" ? fallback : value;
    }
    var routeState = text(field("routeState", "route_state", ""), 500);
    var screenState = text(field("screenState", "screen_state", routeState), 500);
    return {
      screenshot_ref: text(
        field("screenshotRef", "screenshot_ref", raw.ref || ""), 700),
      filename: text(raw.filename || raw.name || defaults.filename || "", 300),
      mime_type: text(field("mimeType", "mime_type", ""), 100).toLowerCase(),
      size_bytes: intOrNull(field("sizeBytes", "size_bytes", null)),
      width: intOrNull(raw.width != null ? raw.width : defaults.width),
      height: intOrNull(raw.height != null ? raw.height : defaults.height),
      sha256: text(raw.sha256 || raw.digest || defaults.sha256 || "", 80)
        .toLowerCase(),
      screen_state: screenState,
      route_state: routeState || screenState,
      viewport: normalizeViewport(raw.viewport || defaults.viewport),
      device_profile: text(field("deviceProfile", "device_profile", "desktop"), 40),
      device_pixel_ratio: numberOrNull(
        field("devicePixelRatio", "device_pixel_ratio", 1)),
      zoom_percent: numberOrNull(field("zoomPercent", "zoom_percent", 100)),
      focus_point: normalizeFocusPoint(
        pick(raw, "focusPoint", "focus_point") ||
        pick(defaults, "focusPoint", "focus_point")),
      focus_notes: text(field("focusNotes", "focus_notes", ""), 2000),
      comparison_role: text(
        field("comparisonRole", "comparison_role", "single"), 30).toLowerCase(),
      pair_id: text(field("pairId", "pair_id", ""), 120),
      pixel_acceptance: text(
        field("pixelAcceptance", "pixel_acceptance", ""), 2000),
      task_version: text(field("taskVersion", "task_version", ""), 120),
      image_version: text(field("imageVersion", "image_version", ""), 120),
      captured_at: text(field("capturedAt", "captured_at", ""), 80),
      cropped_to_scope: bool(field("croppedToScope", "cropped_to_scope", false)),
      secrets_hidden: bool(field("secretsHidden", "secrets_hidden", false)),
      contains_out_of_scope: bool(
        field("containsOutOfScope", "contains_out_of_scope", false)),
      contains_secret_or_private: bool(field(
        "containsSecretOrPrivate", "contains_secret_or_private", false)),
      out_of_scope: text(field("outOfScope", "out_of_scope", ""), 2000),
      do_not_touch: text(field("doNotTouch", "do_not_touch", ""), 2000),
      frame_visible: bool(field("frameVisible", "frame_visible", false)),
      edge_detail: text(field("edgeDetail", "edge_detail", ""), 2000),
      inside_scope_detail: text(
        field("insideScopeDetail", "inside_scope_detail", ""), 2000)
    };
  }
  function normalizeManifest(input) {
    var raw = pick(input || {}, "visualEvidence", "visual_evidence") || input;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    var rawImages = Array.isArray(raw.images) && raw.images.length
      ? raw.images : [raw];
    var images = rawImages.map(function (image) {
      return normalizeImage(image, raw);
    });
    var primary = images[0] || normalizeImage({}, raw);
    return {
      version: 1,
      source: text(raw.source || "muse_capture", 40),
      capture_method: text(
        pick(raw, "captureMethod", "capture_method") ||
          (raw.source === "ali_fallback" ? "manual_fallback" : "live_browser"),
        60),
      upload_attempts: normalizeAttempts(
        pick(raw, "uploadAttempts", "upload_attempts")),
      ali_fallback_requested: bool(
        pick(raw, "aliFallbackRequested", "ali_fallback_requested")),
      images: images,
      // مرآة الصورة الأولى لتوافق الجسر/الحزمة/GO القديم؛ الحكم
      // البصري الجديد يردد بصمات images كلها لا الأولى وحدها.
      screenshot_ref: primary.screenshot_ref,
      filename: primary.filename,
      mime_type: primary.mime_type,
      size_bytes: primary.size_bytes,
      width: primary.width,
      height: primary.height,
      sha256: primary.sha256,
      screen_state: primary.screen_state,
      route_state: primary.route_state,
      viewport: primary.viewport,
      device_profile: primary.device_profile,
      device_pixel_ratio: primary.device_pixel_ratio,
      zoom_percent: primary.zoom_percent,
      focus_point: primary.focus_point,
      focus_notes: primary.focus_notes,
      comparison_role: primary.comparison_role,
      pair_id: primary.pair_id,
      pixel_acceptance: primary.pixel_acceptance,
      task_version: primary.task_version,
      image_version: primary.image_version,
      captured_at: primary.captured_at,
      cropped_to_scope: primary.cropped_to_scope,
      secrets_hidden: primary.secrets_hidden,
      contains_out_of_scope: primary.contains_out_of_scope,
      contains_secret_or_private: primary.contains_secret_or_private,
      out_of_scope: primary.out_of_scope,
      do_not_touch: primary.do_not_touch,
      frame_visible: primary.frame_visible,
      edge_detail: primary.edge_detail,
      inside_scope_detail: primary.inside_scope_detail
    };
  }
  var VISUAL_EDGE_RE =
    /حافة|حواف|إطار|frame|border|edge|clipping|clipped|cut\s*off|overflow|قص\s*جانبي|مقصوص|يُقص|لا\s+يُقص/i;
  var VISUAL_OUTSIDE_RE =
    /خارج\s+النطاق|outside\s+(the\s+)?scope|beyond\s+(the\s+)?crop|خارج\s+القص/i;
  function concreteVisualDetail(detail) {
    var value = String(detail || "").trim();
    if (value.length < 18) return false;
    if (!/[0-9٠-٩]|«|»|"|“|”|'|px|%|x\s*=|y\s*=|#[0-9a-f]{3,8}|\.(png|jpe?g)\b|زر|عنوان|نص|رقم|لون|أيقونة|شريط|بطاقة|حقل|قائمة|button|label|text|icon|card|field|menu/i
        .test(value)) return false;
    var generic = value
      .replace(/الصورة|التصميم|الشكل|واضحة|واضح|جميل|جيد|تمام|ممتاز|رائع|لا\s+مشاكل|looks?\s+good|fine|clear|great|perfect/gi, "")
      .replace(/[\s.,،؛:!?؟-]+/g, "");
    return generic.length >= 8;
  }
  function validateVisualGoDetails(manifestInput, input) {
    var manifest = normalizeManifest(manifestInput);
    var images = manifest && manifest.images ? manifest.images : [];
    input = input || {};
    var raw = input.visual_details != null ? input.visual_details
      : input.visualDetails != null ? input.visualDetails
      : input.visual_detail != null ? input.visual_detail
      : input.visualDetail;
    var scope = String(input.visual_scope || input.visualScope ||
      input.scope || "inside_scope").trim().toLowerCase();
    var frameVisible = input.frame_visible === true ||
      input.frameVisible === true || input.frame_visible === "true";
    var entries = [];
    if (Array.isArray(raw)) {
      entries = raw.map(function (item) {
        return typeof item === "string"
          ? { detail: item }
          : { sha256: String(item && (item.sha256 || item.visual_sha256) || "")
                .toLowerCase(),
              detail: String(item && (item.detail || item.visual_detail) || ""),
              location: String(item && (item.location || item.scope) || "")
                .toLowerCase(),
              frame_visible: !!(item && (item.frame_visible === true ||
                item.frameVisible === true)) };
      });
    } else if (typeof raw === "string") {
      entries = raw.split(/\n|;|؛/).map(function (detail) {
        return { detail: detail.trim() };
      }).filter(function (entry) { return entry.detail; });
    }
    if (!images.length || entries.length < images.length) {
      return { ok: false, error: "visual_detail_required",
        detail: "Visual GO requires one specific, human-checkable detail inside the cropped scope for every image; a generic description alone is not evidence. Declare NO-GO/incomplete if that detail is absent." };
    }
    var required = images.map(function (image) { return image.sha256; });
    if (entries.some(function (entry) {
      return entry.sha256 && required.indexOf(entry.sha256) === -1;
    })) {
      return { ok: false, error: "visual_detail_digest_mismatch",
        detail: "visual_details sha256 values must bind only to images in this manifest." };
    }
    for (var i = 0; i < images.length; i++) {
      var image = images[i];
      var entry = entries.find(function (candidate) {
        return candidate.sha256 === image.sha256;
      }) || entries[i];
      var detail = String(entry.detail || "").trim();
      if (!concreteVisualDetail(detail)) {
        return { ok: false, error: "visual_detail_generic",
          detail: "Visual GO detail for " + (image.filename || image.sha256) +
            " is generic or too short; name a concrete text/number/button/position/color inside this exact image. This is human/president-checkable evidence, not automated pixel proof." };
      }
      if (VISUAL_OUTSIDE_RE.test(detail) ||
          String(entry.location || scope) === "outside_scope") {
        return { ok: false, error: "visual_out_of_scope_claim",
          detail: "Visual GO cannot judge anything outside cropped_to_scope. Recapture with that area inside scope or declare NO-GO/incomplete." };
      }
      var edgeClaim = VISUAL_EDGE_RE.test(detail) ||
        VISUAL_EDGE_RE.test(image.pixel_acceptance || "") ||
        String(entry.location || scope) === "edge";
      if (edgeClaim &&
          !(image.frame_visible && concreteVisualDetail(image.edge_detail) &&
            (frameVisible || entry.frame_visible) &&
            String(entry.location || scope) === "edge")) {
        return { ok: false, error: "visual_edge_unproven",
          detail: "Visual GO on an edge/frame/clipping claim requires manifest frame_visible=true, a concrete edge_detail, review visual_scope=edge, frame_visible=true, and a concrete edge detail. Otherwise judge only inside scope or declare NO-GO/incomplete." };
      }
      entry.sha256 = image.sha256;
      entry.detail = detail.slice(0, 1000);
      entry.location = String(entry.location || scope || "inside_scope");
    }
    return { ok: true, details: entries.slice(0, images.length),
      scope: scope, frame_visible: frameVisible,
      limit: "Specific-detail form is checked; semantic pixel truth remains human/president verification, not automated proof." };
  }
  function imageErrors(image, index) {
    var errors = [];
    var label = "الصورة " + (index + 1) +
      (image.filename ? " (" + image.filename + ")" : "");
    function bad(code, detail) {
      errors.push({ code: code, criterion: "evidence_sources",
        detail: label + ": " + detail });
    }
    if (!image.screenshot_ref || image.screenshot_ref.length < 3) {
      bad("visual_evidence_invalid",
        "screenshot_ref إلزامي: hq-visual:<مسار bucket خاص> أو مسار ملف موثق.");
    } else if (/^(https?:\/\/|data:|blob:)/i.test(image.screenshot_ref)) {
      bad("visual_evidence_invalid",
        "screenshot_ref لا يكون رابطًا عامًا ولا data:/blob:؛ مرجع خاص فقط والتوصيل مرفقًا.");
    }
    if (!image.filename || !/\.(png|jpe?g)$/i.test(image.filename)) {
      bad("visual_file_type_rejected", "اسم الملف يجب أن ينتهي PNG أو JPG/JPEG.");
    }
    if (["image/png", "image/jpeg"].indexOf(image.mime_type) === -1) {
      bad("visual_file_type_rejected",
        "mime_type PNG/JPG فقط؛ HEIC/AVIF/GIF/WebP مرفوضة.");
    } else if (extensionMime(image.filename) &&
        extensionMime(image.filename) !== image.mime_type) {
      bad("visual_file_extension_mismatch", "امتداد الملف لا يطابق mime_type.");
    }
    if (image.size_bytes == null || image.size_bytes <= 0 ||
        image.size_bytes > MAX_IMAGE_BYTES) {
      bad("visual_file_size_rejected", "الحجم الأصلي أكبر من صفر وحتى 5MB بلا تصغير.");
    }
    if (image.width == null || image.height == null ||
        image.width < 50 || image.width > 10000 ||
        image.height < 50 || image.height > 10000) {
      bad("visual_evidence_invalid", "أبعاد الصورة الفعلية width/height إلزامية ضمن 50..10000.");
    }
    if (!SHA256_RE.test(image.sha256 || "")) {
      bad("visual_evidence_invalid",
        "sha256 يجب أن يكون sha256:<64 hex صغيرة> لبايتات الملف الأصلي.");
    }
    if (!image.screen_state || image.screen_state.length < 3 ||
        !image.route_state || image.route_state.length < 3) {
      bad("visual_evidence_invalid", "الشاشة/الحالة وroute/state إلزاميان بالضبط.");
    }
    if (!image.viewport || image.viewport.width < 100 ||
        image.viewport.width > 10000 || image.viewport.height < 100 ||
        image.viewport.height > 10000) {
      bad("visual_evidence_invalid", "viewport إلزامي بصيغة 1280x720 أو {width,height}.");
    }
    if (DEVICE_PROFILES.indexOf(image.device_profile) === -1) {
      bad("visual_evidence_invalid",
        "device_profile واحد من desktop/phone-320/phone-390/custom.");
    }
    if (image.device_pixel_ratio == null || image.device_pixel_ratio < 1 ||
        image.device_pixel_ratio > 4) {
      bad("visual_evidence_invalid", "device_pixel_ratio بين 1 و4.");
    }
    if (image.viewport && image.width != null &&
        image.device_pixel_ratio != null) {
      var phoneWidth = image.device_profile === "phone-320" ? 320
        : image.device_profile === "phone-390" ? 390
        : [320, 390].indexOf(image.viewport.width) !== -1
          ? image.viewport.width : null;
      if (phoneWidth != null) {
        var expectedWidth = Math.round(phoneWidth * image.device_pixel_ratio);
        if (image.viewport.width !== phoneWidth ||
            Math.abs(image.width - expectedWidth) > 2) {
          bad("visual_phone_actual_width_required",
            "هاتف " + phoneWidth + " لازم render بعرضه الفعلي: viewport " +
            phoneWidth + " وعرض صورة " + expectedWidth + "px عند DPR " +
            image.device_pixel_ratio + "، لا تصغير سكرين واسع.");
        }
      }
    }
    if (image.zoom_percent == null || image.zoom_percent < 25 ||
        image.zoom_percent > 500) {
      bad("visual_evidence_invalid", "zoom_percent بين 25 و500.");
    }
    if (!image.focus_point || image.focus_point.x < 0 ||
        image.focus_point.x > 1 || image.focus_point.y < 0 ||
        image.focus_point.y > 1) {
      bad("visual_evidence_invalid",
        "focus_point نسبة {x,y} بين 0 و1 داخل الصورة.");
    }
    if (!image.focus_notes || image.focus_notes.length < 10) {
      bad("visual_evidence_invalid",
        "focus_notes من 10 أحرف: أين يركز العضو وأي أسهم/مناطق نصية.");
    }
    if (COMPARISON_ROLES.indexOf(image.comparison_role) === -1) {
      bad("visual_evidence_invalid", "comparison_role: single أو before أو after.");
    } else if (image.comparison_role !== "single" && !image.pair_id) {
      bad("visual_evidence_invalid", "صورة before/after تحتاج pair_id يربط الزوج.");
    }
    if (!image.pixel_acceptance || image.pixel_acceptance.length < 12 ||
        !/px|pixel|بكسل|إحداث|عرض|ارتفاع|320|390|viewport/i
          .test(image.pixel_acceptance)) {
      bad("visual_evidence_invalid",
        "pixel_acceptance معيار قبول مربوط بالبكسل/الإحداثي/العرض، لا انطباع عام.");
    }
    if (!image.task_version || !image.image_version) {
      bad("visual_evidence_invalid", "task_version وimage_version إلزاميان.");
    }
    var captured = Date.parse(image.captured_at || "");
    if (!image.captured_at || Number.isNaN(captured) ||
        captured > Date.now() + 86400000) {
      bad("visual_evidence_invalid", "captured_at وقت ISO صالح لا مستقبلًا بعيدًا.");
    }
    if (image.contains_out_of_scope || image.contains_secret_or_private ||
        !image.cropped_to_scope || !image.secrets_hidden) {
      bad("visual_privacy_crop_required",
        "مرفوضة: قص/إخفاء ما خارج نطاق المهمة وأي سر/نافذة خاصة قبل الإرسال؛ أي ظاهر في الصورة يصبح جزءًا من السجل.");
    }
    if (VISUAL_EDGE_RE.test(image.pixel_acceptance || "") &&
        !(image.frame_visible && concreteVisualDetail(image.edge_detail))) {
      bad("visual_edge_unproven",
        "معيار الحافة/الإطار/القص يحتاج frame_visible=true وedge_detail محددة داخل الإطار الظاهر؛ بلا ذلك لا GO على الحواف، احكم داخل النطاق فقط أو NO-GO صادق.");
    }
    if (!image.out_of_scope || image.out_of_scope.length < 3 ||
        !image.do_not_touch || image.do_not_touch.length < 3) {
      bad("visual_evidence_invalid",
        "metadata الخصوصية إلزامية: out_of_scope «ما خارج النطاق» وdo_not_touch «الممنوع لمسه».");
    }
    return errors;
  }
  function visualEvidenceErrors(input) {
    var manifest = input && input.images && input.source && input.upload_attempts
      ? input : normalizeManifest(input);
    if (!manifest || !manifest.images.length) {
      return [{ code: "visual_evidence_required", criterion: "evidence_sources",
        detail: "مهمة بصرية بلا حزمة: Muse يلتقط/يرفع سكرين PNG/JPG حتى 3 صور، كل واحدة ≤5MB، مع metadata وخصوصية كاملة. لا توزيع ولا GO من نص وحده." }];
    }
    var errors = [];
    if (manifest.images.length > MAX_IMAGES) {
      errors.push({ code: "visual_too_many_images", criterion: "evidence_sources",
        detail: "الحد الأقصى 3 صور في الحزمة البصرية الواحدة." });
    }
    manifest.images.forEach(function (image, index) {
      errors = errors.concat(imageErrors(image, index));
    });
    var digests = {};
    manifest.images.forEach(function (image) {
      if (image.sha256 && digests[image.sha256]) {
        errors.push({ code: "visual_duplicate_image", criterion: "evidence_sources",
          detail: "صورتان بنفس بصمة البايتات في الحزمة؛ احذف التكرار أو صرّح أنهما قبل/بعد مختلفان فعلًا بملفين مختلفين." });
      }
      digests[image.sha256] = true;
    });
    if (SOURCES.indexOf(manifest.source) === -1) {
      errors.push({ code: "visual_source_invalid", criterion: "evidence_sources",
        detail: "source واحد من muse_capture/muse_upload/ali_fallback؛ الافتراضي Muse." });
    }
    if (CAPTURE_METHODS.indexOf(manifest.capture_method) === -1) {
      errors.push({ code: "visual_capture_method_invalid",
        criterion: "evidence_sources",
        detail: "capture_method واحد من live_browser/local_render/conversation_file/manual_fallback؛ لا سطح مكتب كامل ولا نوافذ خارج النطاق." });
    }
    if ((manifest.source === "muse_capture" || manifest.source === "muse_upload") &&
        manifest.capture_method === "manual_fallback") {
      errors.push({ code: "visual_source_method_mismatch",
        criterion: "evidence_sources",
        detail: "مصدر Muse لا يكون manual_fallback؛ سمِّ المصدر الحقيقي." });
    }
    if (manifest.source === "ali_fallback" &&
        manifest.capture_method !== "manual_fallback") {
      errors.push({ code: "visual_source_method_mismatch",
        criterion: "evidence_sources",
        detail: "Ali fallback يكون capture_method=manual_fallback صراحة." });
    }
    manifest.upload_attempts.forEach(function (attempt, index) {
      var validOutcome = ["success", "succeeded", "failure", "failed"]
        .indexOf(attempt.outcome) !== -1;
      if (!attempt.attempted_at ||
          Number.isNaN(Date.parse(attempt.attempted_at)) ||
          ATTEMPT_METHODS.indexOf(attempt.method) === -1 || !validOutcome ||
          ((attempt.outcome === "failure" || attempt.outcome === "failed") &&
            attempt.reason.length < 8)) {
        errors.push({ code: "visual_upload_attempt_invalid",
          criterion: "evidence_sources",
          detail: "محاولة الرفع " + (index + 1) +
            " تحتاج وقتًا وطريقة ونتيجة، وسبب فشل محددًا إن فشلت." });
      }
    });
    var state = uploadState(manifest);
    if (manifest.source === "ali_fallback" && state.distinctFailureCount < 3) {
      errors.push({ code: "visual_ali_fallback_too_early",
        criterion: "evidence_sources",
        detail: "لا يُطلب من Ali الرفع قبل 3 محاولات Muse حقيقية مختلفة وموثقة فشلت؛ الموثق المميز الآن " +
          state.distinctFailureCount + " فقط، وإعادة نفس المحاولة بلا تغيير لا تُحسب." });
    }
    if (manifest.ali_fallback_requested && !state.canRequestAli &&
        manifest.source !== "ali_fallback") {
      errors.push({ code: "visual_ali_fallback_too_early",
        criterion: "evidence_sources",
        detail: "طلب Ali fallback مفتوح قبل اكتمال 3 فشل Muse مميزة وموثقة أو بعد نجاح Muse؛ أغلقه وكمل محاولات Muse." });
    }
    return errors;
  }
  function manifestText(input) {
    var manifest = normalizeManifest(input);
    return manifest ? JSON.stringify(manifest) : "";
  }
  function sourceLabel(manifest) {
    return uploadState(manifest).sourceLabel;
  }
  function notificationLines(input) {
    var manifest = normalizeManifest(input);
    if (!manifest) return [];
    var state = uploadState(manifest);
    var lines = [
      "حزمة بصرية إلزامية — المصدر: " + state.sourceLabel +
        " · capture_method: " + manifest.capture_method +
        " · محاولات رفع موثقة: " + manifest.upload_attempts.length +
        " (فشل مميز " + state.distinctFailureCount + ")",
      "خصوصية: الصور مقصوصة لنطاق المهمة والأسرار/النوافذ الخاصة مخفية؛ أي ظاهر فيها جزء من السجل، فلا توسع النطاق لما خارجها."
    ];
    manifest.images.forEach(function (image, index) {
      lines.push(
        "صورة " + (index + 1) + "/" + manifest.images.length +
          " — filename: " + image.filename +
          " · dimensions: " + image.width + "x" + image.height +
          " · size_bytes: " + image.size_bytes +
          " · mime_type: " + image.mime_type,
        "screenshot_ref: " + image.screenshot_ref,
        "visual_sha256: " + image.sha256,
        "viewport: " + image.viewport.width + "x" + image.viewport.height +
          " · device: " + image.device_profile +
          " · DPR: " + image.device_pixel_ratio +
          " · zoom: " + image.zoom_percent + "%" +
          " · route/state: " + image.route_state +
          " · screen/state: " + image.screen_state +
          " · captured_at: " + image.captured_at,
        "focus_point: " + image.focus_point.x + "," + image.focus_point.y +
          " · تركيز: " + image.focus_notes +
          " · comparison: " + image.comparison_role +
          (image.pair_id ? " · pair_id: " + image.pair_id : "") +
          " · task_version: " + image.task_version +
          " · image_version: " + image.image_version,
        "معيار قبول بالبكسل: " + image.pixel_acceptance,
        "ما خارج النطاق: " + image.out_of_scope +
          " · الممنوع لمسه: " + image.do_not_touch
      );
    });
    if (manifest.upload_attempts.length) {
      lines.push("سجل محاولات الرفع: " + manifest.upload_attempts.map(
        function (attempt) {
          return attempt.attempted_at + " " + attempt.method + " " +
            attempt.outcome + (attempt.reason ? " — " + attempt.reason : "");
        }).join(" | "));
    }
    lines.push(
      "visual_manifest_json: " + JSON.stringify(manifest),
      "الصورة نفسها يجب أن تصلك عبر قناتك كمرفق بريد حقيقي لInstinct أو مدخل بصري لGemini؛ هذا النص وحده ليس رؤية. إن لم تصلك كل صورة فعلًا صرّح بعدم الوصول/الرؤية ولا تحكم GO بصريًا. المراجع يردد filename والأبعاد وvisual_sha256 لكل صورة رآها، وvisual_detail محددة قابلة للفحص البشري/الرئيس داخل cropped_to_scope لكل صورة؛ الوصف العام وحده مرفوض. حكم الحواف/الإطار يحتاج frame_visible وedge_detail وvisual_scope=edge، وما خارج النطاق لا يُحكم عليه GO. فحص الصيغة لا يثبت آليًا صدق تفصيلة البكسل."
    );
    return lines;
  }
  function parseManifestFromBody(body) {
    var raw = String(body || "");
    var jsonLine = raw.match(/^visual_manifest_json:\s*(\{.*\})$/m);
    if (jsonLine) {
      try { return normalizeManifest(JSON.parse(jsonLine[1])); } catch (e) { /* أكمل للأزواج */ }
    }
    var refs = Array.from(raw.matchAll(/^screenshot_ref:\s*(\S[^\n]*)$/gm))
      .map(function (match) { return match[1].trim(); });
    var digests = Array.from(raw.matchAll(
      /^visual_sha256:\s*(sha256:[0-9a-f]{64})$/gm))
      .map(function (match) { return match[1]; });
    if (!refs.length && !digests.length) return null;
    return {
      version: 1,
      source: "muse_capture",
      capture_method: "live_browser",
      upload_attempts: [],
      ali_fallback_requested: false,
      images: refs.map(function (ref, index) {
        return { screenshot_ref: ref, sha256: digests[index] || "" };
      })
    };
  }
  function requiredDigests(input) {
    var manifest = normalizeManifest(input);
    return manifest ? manifest.images.map(function (image) {
      return image.sha256;
    }).filter(Boolean) : [];
  }

  var api = {
    MAX_IMAGES: MAX_IMAGES,
    MAX_IMAGE_BYTES: MAX_IMAGE_BYTES,
    SOURCES: SOURCES,
    CAPTURE_METHODS: CAPTURE_METHODS,
    ATTEMPT_METHODS: ATTEMPT_METHODS,
    sniffImageType: sniffImageType,
    extensionMime: extensionMime,
    validateFileSelection: validateFileSelection,
    normalizeViewport: normalizeViewport,
    normalizeAttempt: normalizeAttempt,
    normalizeAttempts: normalizeAttempts,
    distinctFailedAttempts: distinctFailedAttempts,
    uploadState: uploadState,
    normalizeImage: normalizeImage,
    normalizeManifest: normalizeManifest,
    normalizeVisualEvidence: normalizeManifest,
    visualEvidenceErrors: visualEvidenceErrors,
    manifestText: manifestText,
    visualManifestText: manifestText,
    sourceLabel: sourceLabel,
    notificationLines: notificationLines,
    parseManifestFromBody: parseManifestFromBody,
    requiredDigests: requiredDigests,
    concreteVisualDetail: concreteVisualDetail,
    validateVisualGoDetails: validateVisualGoDetails
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.HQVisualEvidence = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
