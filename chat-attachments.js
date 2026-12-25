/* chat-attachments.js — مرفقات شات المقر العامة (Ali 2026-12-25).
 * زر إرفاق واحد ولصق سكرين Ctrl+V/Cmd+V وسحب وإفلات:
 * صور PNG/JPG حتى 5MB، فيديو MP4/WebM/MOV
 * حتى 20MB، وملفات PDF/TXT/MD/CSV/JSON/DOCX/XLSX/PPTX حتى
 * 10MB، بحد 3 مرفقات وإجمالي 25MB للرسالة حتى تصلح مرفق
 * Gmail. الفحص بالامتداد وMIME المعلن وبايتات الملف حيث أمكن؛
 * التنفيذي وHTML وSVG والسكريبت وZIP العام وأي نوع خارج القائمة
 * مرفوض. لا تصغير ولا تحويل صامت: الأصل كما هو إلى bucket خاص.
 * الوحدة نقية بلا DOM ولا شبكة حتى تعمل في الواجهة والاختبارات.
 * manifest لا يحمل بايتات ولا روابط: مرجع hq-visual: خاص وبصمة
 * وحجم ونوع لكل مرفق، والصور تحمل أيضًا حقول الحزمة البصرية
 * (شاشة/حالة/viewport/تركيز/معيار بكسل) ونسخة images للتوافق
 * مع claim وGemini. وجود المرفق لا يعني أن عضوًا شاهده أو قرأه؛
 * الإثبات رد العضو بتفصيلة من المحتوى + filename لكل نوع وعضو.
 */
(function (global) {
  "use strict";

  var MAX_ATTACHMENTS = 3;
  var MAX_TOTAL_BYTES = 25 * 1024 * 1024;
  var LIMITS = {
    image: 5 * 1024 * 1024,
    video: 20 * 1024 * 1024,
    file: 10 * 1024 * 1024
  };
  var SHA256_RE = /^sha256:[0-9a-f]{64}$/;
  // الامتداد -> {kind, mime, mimes معلنة مقبولة إضافية}
  var TYPES = {
    png: { kind: "image", mime: "image/png", declared: ["image/png"] },
    jpg: { kind: "image", mime: "image/jpeg", declared: ["image/jpeg", "image/jpg"] },
    jpeg: { kind: "image", mime: "image/jpeg", declared: ["image/jpeg", "image/jpg"] },
    mp4: { kind: "video", mime: "video/mp4", declared: ["video/mp4", "application/mp4"] },
    webm: { kind: "video", mime: "video/webm", declared: ["video/webm"] },
    mov: { kind: "video", mime: "video/quicktime", declared: ["video/quicktime", "video/mov"] },
    pdf: { kind: "file", mime: "application/pdf", declared: ["application/pdf"] },
    txt: { kind: "file", mime: "text/plain", declared: ["text/plain"] },
    md: { kind: "file", mime: "text/markdown", declared: ["text/markdown", "text/plain", "text/x-markdown"] },
    csv: { kind: "file", mime: "text/csv", declared: ["text/csv", "text/plain", "application/csv"] },
    json: { kind: "file", mime: "application/json", declared: ["application/json", "text/json", "text/plain"] },
    docx: { kind: "file", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      declared: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"] },
    xlsx: { kind: "file", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      declared: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"] },
    pptx: { kind: "file", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      declared: ["application/vnd.openxmlformats-officedocument.presentationml.presentation"] }
  };
  var OFFICE_MAIN_PART = {
    docx: "word/document.xml",
    xlsx: "xl/workbook.xml",
    pptx: "ppt/presentation.xml"
  };

  function text(value, max) {
    var out = String(value == null ? "" : value).trim().replace(/\r\n?/g, "\n");
    return max ? out.slice(0, max) : out;
  }
  function extensionOf(filename) {
    var match = String(filename || "").toLowerCase().match(/\.([a-z0-9]+)$/);
    return match ? match[1] : "";
  }
  function ascii(bytes, start, end) {
    return String.fromCharCode.apply(null,
      Array.from(bytes.slice(start, end)));
  }
  function startsWithBytes(bytes, signature) {
    if (bytes.length < signature.length) return false;
    for (var i = 0; i < signature.length; i++) {
      if (bytes[i] !== signature[i]) return false;
    }
    return true;
  }
  function containsAscii(bytes, needle, limit) {
    var hay = ascii(bytes, 0, Math.min(bytes.length, limit || bytes.length));
    return hay.indexOf(needle) !== -1;
  }
  function decodeUtf8(bytes) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (e) {
      return null;
    }
  }
  // بايتات تنفيذي/HTML/SVG/سكريبت تترفض مهما كان الامتداد.
  function dangerousSniff(bytes) {
    if (startsWithBytes(bytes, [0x4d, 0x5a])) return "تنفيذي Windows (MZ)";
    if (startsWithBytes(bytes, [0x7f, 0x45, 0x4c, 0x46])) return "تنفيذي ELF";
    if (startsWithBytes(bytes, [0xfe, 0xed, 0xfa, 0xce]) ||
        startsWithBytes(bytes, [0xfe, 0xed, 0xfa, 0xcf]) ||
        startsWithBytes(bytes, [0xcf, 0xfa, 0xed, 0xfe])) {
      return "تنفيذي Mach-O";
    }
    var head = ascii(bytes, 0, Math.min(bytes.length, 1024))
      .replace(/^\ufeff/, "").trimStart().toLowerCase();
    if (head.indexOf("<!doctype html") === 0 || head.indexOf("<html") === 0 ||
        head.indexOf("<script") === 0 || head.indexOf("<svg") === 0 ||
        (head.indexOf("<?xml") === 0 && head.indexOf("<svg") !== -1)) {
      return "HTML/SVG/سكريبت";
    }
    if (head.indexOf("#!") === 0) return "سكريبت تنفيذي (shebang)";
    return "";
  }
  // يرجع {kind, mime, ext} أو {error} — البايتات هي الحكم.
  function sniffAttachment(bytesInput, filename, declaredMime) {
    var bytes = bytesInput instanceof Uint8Array ? bytesInput
      : bytesInput instanceof ArrayBuffer ? new Uint8Array(bytesInput)
      : Array.isArray(bytesInput) ? Uint8Array.from(bytesInput) : null;
    var ext = extensionOf(filename);
    var spec = TYPES[ext];
    if (!spec) {
      return { error: "نوع غير مسموح: الصور PNG/JPG، الفيديو MP4/WebM/MOV، " +
        "والملفات PDF/TXT/MD/CSV/JSON/DOCX/XLSX/PPTX فقط. " +
        "التنفيذي وHTML وSVG والسكريبت وZIP مرفوضة." };
    }
    if (!bytes || bytes.length < 4) {
      return { error: "ملف فارغ أو أصغر من أن يُفحص بايتاته." };
    }
    var danger = dangerousSniff(bytes);
    if (danger) return { error: "بايتات الملف " + danger + "؛ مرفوض مهما كان امتداده." };
    var declared = text(declaredMime, 120).toLowerCase();
    if (declared && declared !== "application/octet-stream" &&
        spec.declared.indexOf(declared) === -1) {
      return { error: "MIME المعلن (" + declared + ") لا يطابق نوع ." + ext + " المسموح." };
    }
    function ok() { return { kind: spec.kind, mime: spec.mime, ext: ext }; }
    function mismatch(what) {
      return { error: "بايتات الملف لا تطابق ." + ext + " (" + what + ")؛ لا إعادة تسمية ولا تحويل صامت." };
    }
    if (ext === "png") {
      return startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
        ? ok() : mismatch("ليست PNG");
    }
    if (ext === "jpg" || ext === "jpeg") {
      return startsWithBytes(bytes, [0xff, 0xd8, 0xff]) ? ok() : mismatch("ليست JPEG");
    }
    if (ext === "mp4" || ext === "mov") {
      if (bytes.length < 12 || ascii(bytes, 4, 8) !== "ftyp") {
        return mismatch("بلا صندوق ftyp");
      }
      var brand = ascii(bytes, 8, 12).toLowerCase();
      var mp4Brands = ["isom", "iso2", "iso3", "iso4", "iso5", "iso6",
        "avc1", "mp41", "mp42", "dash", "mmp4", "3gp4", "3gp5"];
      if (ext === "mov") {
        return brand === "qt  " || mp4Brands.indexOf(brand) !== -1
          ? ok() : mismatch("brand ‏" + brand + " ليس QuickTime/MP4");
      }
      return mp4Brands.indexOf(brand) !== -1
        ? ok() : mismatch("brand ‏" + brand + " ليس MP4");
    }
    if (ext === "webm") {
      if (!startsWithBytes(bytes, [0x1a, 0x45, 0xdf, 0xa3])) {
        return mismatch("ليست حاوية EBML");
      }
      // DocType داخل أول 4KB: webm مقبولة وmatroska (MKV) مرفوضة.
      if (containsAscii(bytes, "matroska", 4096)) {
        return mismatch("حاوية Matroska/MKV لا WebM");
      }
      return containsAscii(bytes, "webm", 4096)
        ? ok() : mismatch("DocType ليس webm");
    }
    if (ext === "pdf") {
      return ascii(bytes, 0, 5) === "%PDF-" ? ok() : mismatch("ليست PDF");
    }
    if (ext === "txt" || ext === "md" || ext === "csv" || ext === "json") {
      if (bytes.indexOf(0) !== -1) return mismatch("فيه بايتات صفرية/ثنائية");
      var decoded = decodeUtf8(bytes);
      if (decoded == null) return mismatch("ليست UTF-8 صالحة");
      if (ext === "json") {
        try { JSON.parse(decoded); } catch (e) { return mismatch("JSON غير صالح"); }
      }
      return ok();
    }
    if (OFFICE_MAIN_PART[ext]) {
      if (!startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04])) {
        return mismatch("ليست حاوية Office Open XML");
      }
      // أسماء مداخل ZIP ظاهرة في الترويسات المحلية: نشترط
      // [Content_Types].xml والجزء الرئيسي للنوع، فZIP عام
      // معاد تسميته DOCX/XLSX/PPTX يترفض.
      if (!containsAscii(bytes, "[Content_Types].xml", bytes.length) ||
          !containsAscii(bytes, OFFICE_MAIN_PART[ext], bytes.length)) {
        return mismatch("ZIP عام بلا بنية " + ext.toUpperCase());
      }
      return ok();
    }
    return { error: "نوع غير مسموح." };
  }

  function validateAttachmentSelection(files) {
    var list = Array.from(files || []);
    var errors = [];
    if (!list.length) {
      errors.push({ code: "attachment_required",
        detail: "اختر مرفقًا واحدًا على الأقل أو ابعت الرسالة نصًا فقط." });
    }
    if (list.length > MAX_ATTACHMENTS) {
      errors.push({ code: "attachment_too_many",
        detail: "عدد المرفقات " + list.length +
          " فوق الحد الأقصى 3 مرفقات في الرسالة الواحدة؛ " +
          "لم يُرفع أي ملف، والرفض بسبب العدد لا الحجم." });
    }
    var total = 0;
    var declaredTotal = list.reduce(function (sum, file) {
      var size = Number(file && (file.size != null ? file.size
        : file.size_bytes != null ? file.size_bytes : file.sizeBytes));
      return sum + (Number.isFinite(size) && size > 0 ? size : 0);
    }, 0);
    var checked = list.map(function (file, index) {
      var name = text(file && (file.name || file.filename), 300) ||
        ("مرفق " + (index + 1));
      var size = Number(file && (file.size != null ? file.size
        : file.size_bytes != null ? file.size_bytes : file.sizeBytes));
      var sniffed = sniffAttachment(file && file.bytes, name,
        file && (file.type || file.mime_type || file.mimeType));
      if (sniffed.error) {
        errors.push({ code: "attachment_type_rejected", filename: name,
          detail: name + ": " + sniffed.error });
        return null;
      }
      if (!Number.isFinite(size) || size <= 0 || size > LIMITS[sniffed.kind]) {
        errors.push({ code: "attachment_size_rejected", filename: name,
          detail: name + ": الحجم الفعلي " +
            (Number.isFinite(size) && size > 0
              ? (size / 1048576).toFixed(1) + "MB" : "غير صالح") +
            " فوق حد " + (sniffed.kind === "image" ? "الصورة 5MB"
            : sniffed.kind === "video" ? "الفيديو 20MB" : "الملف 10MB") +
            " بالأصل بلا تصغير أو تحويل؛ لم يُرفع الملف." });
        return null;
      }
      total += size;
      return { filename: name, kind: sniffed.kind, mime: sniffed.mime,
        ext: sniffed.ext, sizeBytes: size };
    });
    if (declaredTotal > MAX_TOTAL_BYTES) {
      errors.push({ code: "attachment_total_too_large",
        detail: "إجمالي مرفقات الرسالة " +
          (declaredTotal / 1048576).toFixed(1) +
          "MB فوق سقف الإجمالي 25MB؛ لم يُرفع أي ملف ولا يوجد إيصال نجاح" +
          (list.length <= MAX_ATTACHMENTS
            ? "، والرفض بسبب الحجم/الإجمالي لا عدد المرفقات." : ".") +
          " قلّل الحجم بنفسك، لا تصغير صامت." });
    }
    return { ok: errors.length === 0, errors: errors,
      count: list.length, totalBytes: declaredTotal, checked: checked };
  }

  // manifest رسالة شات: attachments كل الأنواع، وimages نسخة
  // الصور بحقول الحزمة البصرية للتوافق مع claim/Gemini/hook.
  // items: [{ref, filename, kind, mimeType, sizeBytes, sha256,
  //   width, height, durationSeconds, capturedAt}]
  function buildChatManifest(input) {
    input = input || {};
    var roomName = text(input.roomName, 120) || "غرفة المقر";
    var messageText = text(input.text, 2000);
    var now = text(input.now, 80) || new Date().toISOString();
    var attachments = (input.items || []).map(function (item) {
      var base = {
        kind: item.kind,
        ref: text(item.ref, 700),
        filename: text(item.filename, 300),
        mime_type: text(item.mimeType || item.mime_type, 120).toLowerCase(),
        size_bytes: Number(item.sizeBytes != null ? item.sizeBytes : item.size_bytes),
        sha256: text(item.sha256, 80).toLowerCase(),
        uploaded_at: now,
        captured_at: text(item.capturedAt || item.captured_at, 80) || now
      };
      if (item.kind === "image") {
        var w = Number(item.width), h = Number(item.height);
        Object.assign(base, {
          screenshot_ref: base.ref,
          width: w, height: h,
          screen_state: "رسالة شات في " + roomName,
          route_state: "رسالة شات في " + roomName,
          viewport: { width: w, height: h },
          device_profile: "custom",
          device_pixel_ratio: 1,
          zoom_percent: 100,
          focus_point: { x: 0.5, y: 0.5 },
          focus_notes: messageText
            ? "ركز على ما يطلبه نص الرسالة: " + messageText.slice(0, 300)
            : "الصورة كلها هي موضوع الرسالة؛ صف ما تراه فيها فعلًا.",
          comparison_role: "single",
          pair_id: "",
          pixel_acceptance: "اذكر تفصيلة موجودة في بكسلات الصورة " +
            w + "x" + h + "px نفسها (نص/عدد/لون/موضع) مع filename والأبعاد، " +
            "أو صرّح أن الصورة لم تصلك/لم ترها بدل التخمين من النص.",
          task_version: "chat-message-v1",
          image_version: "v1",
          // صدق الخصوصية: التحذير ظهر قبل الإرسال وAli أرفق
          // بنفسه؛ لا ندّعي قصًا أو خلوًا من خاص لم نتحقق منه.
          privacy_warning_shown: true,
          cropped_to_scope: false,
          secrets_hidden: false,
          contains_out_of_scope: true,
          contains_secret_or_private: true,
          out_of_scope: "ما يظهر في الصورة كما أرفقها Ali في الشات بعد تحذير الخصوصية؛ أي ظاهر جزء من السجل",
          do_not_touch: "لا توسع الحكم أو التنفيذ لما خارج الصورة ونص الرسالة"
        });
      } else if (item.kind === "video") {
        Object.assign(base, {
          width: Number(item.width) || null,
          height: Number(item.height) || null,
          duration_seconds: Number(item.durationSeconds) || null,
          content_acceptance: "إن شاهدت الفيديو فعلًا اذكر تفصيلة من محتواه " +
            "مع توقيتها بالثواني وfilename؛ وإن لم يصلك/لم تستطع تشغيله " +
            "صرّح بذلك بدل وصف متخيل."
        });
      } else {
        Object.assign(base, {
          content_acceptance: "إن قرأت الملف فعلًا اذكر تفصيلة من محتواه " +
            "مع filename؛ وإن لم يصلك/لم تستطع فتحه صرّح بذلك بدل التخمين."
        });
      }
      return base;
    });
    var images = attachments.filter(function (a) { return a.kind === "image"; });
    return {
      version: 1,
      source: "ali_chat",
      capture_method: "ali_chat_upload",
      privacy_warning_shown: true,
      upload_attempts: [],
      ali_fallback_requested: false,
      attachments: attachments,
      images: images,
      // مرآة أول صورة لتوافق مسارات الحزمة البصرية القديمة.
      screenshot_ref: images.length ? images[0].screenshot_ref : "",
      filename: images.length ? images[0].filename : "",
      mime_type: images.length ? images[0].mime_type : "",
      size_bytes: images.length ? images[0].size_bytes : null,
      width: images.length ? images[0].width : null,
      height: images.length ? images[0].height : null,
      sha256: images.length ? images[0].sha256 : "",
      screen_state: images.length ? images[0].screen_state : "",
      route_state: images.length ? images[0].route_state : "",
      viewport: images.length ? images[0].viewport : null,
      device_profile: images.length ? images[0].device_profile : "custom",
      device_pixel_ratio: 1,
      zoom_percent: 100,
      focus_point: images.length ? images[0].focus_point : { x: 0.5, y: 0.5 },
      focus_notes: images.length ? images[0].focus_notes : "",
      comparison_role: "single",
      pair_id: "",
      pixel_acceptance: images.length ? images[0].pixel_acceptance : "",
      task_version: "chat-message-v1",
      image_version: "v1",
      captured_at: images.length ? images[0].captured_at : now,
      privacy_warning_shown_image: images.length ? true : false,
      cropped_to_scope: false,
      secrets_hidden: false,
      contains_out_of_scope: true,
      contains_secret_or_private: true,
      out_of_scope: images.length ? images[0].out_of_scope : "",
      do_not_touch: images.length ? images[0].do_not_touch : ""
    };
  }

  function attachmentManifestErrors(manifest) {
    var errors = [];
    function bad(code, detail) { errors.push({ code: code, detail: detail }); }
    if (!manifest || !Array.isArray(manifest.attachments) ||
        !manifest.attachments.length) {
      bad("attachments_required", "رسالة بمرفقات بلا manifest مرفقات.");
      return errors;
    }
    if (manifest.source !== "ali_chat" ||
        manifest.capture_method !== "ali_chat_upload") {
      bad("attachment_source_invalid",
        "مرفقات الشات مصدرها ali_chat وطريقتها ali_chat_upload صراحة.");
    }
    if (manifest.privacy_warning_shown !== true) {
      bad("attachment_privacy_warning_missing",
        "تحذير خصوصية الصور/الفيديو يجب أن يظهر قبل الإرسال ويتسجل.");
    }
    if (manifest.attachments.length > MAX_ATTACHMENTS) {
      bad("attachment_too_many",
        "عدد المرفقات " + manifest.attachments.length +
        " فوق الحد الأقصى 3 في الرسالة؛ لم يُرفع أي ملف، " +
        "والرفض بسبب العدد لا الحجم.");
    }
    var total = 0;
    var digests = {};
    manifest.attachments.forEach(function (a, index) {
      var label = "المرفق " + (index + 1) +
        (a.filename ? " (" + a.filename + ")" : "");
      var ext = extensionOf(a.filename);
      var spec = TYPES[ext];
      if (!spec || spec.kind !== a.kind || spec.mime !== a.mime_type) {
        bad("attachment_type_rejected",
          label + ": kind/MIME/امتداد خارج قائمة الشات المسموحة.");
      }
      if (!/^hq-visual:messages\/[A-Za-z0-9-]+\/[0-9a-f]{64}\.(png|jpe?g|mp4|webm|mov|pdf|txt|md|csv|json|docx|xlsx|pptx)$/
          .test(a.ref || "") && !/^local-visual:/.test(a.ref || "")) {
        bad("attachment_ref_invalid",
          label + ": المرجع خاص hq-visual:messages/<عشوائي>/<بصمة>.<امتداد> فقط، لا رابط عام.");
      }
      if (!SHA256_RE.test(a.sha256 || "")) {
        bad("attachment_digest_invalid",
          label + ": sha256 بصيغة sha256:<64 hex صغيرة> لبايتات الأصل.");
      } else if (digests[a.sha256]) {
        bad("attachment_duplicate", label + ": مرفق مكرر بنفس البصمة.");
      }
      digests[a.sha256] = true;
      if (!(a.size_bytes > 0) || a.size_bytes > (LIMITS[a.kind] || 0)) {
        bad("attachment_size_rejected",
          label + ": الحجم خارج حد نوعه (صورة 5MB/فيديو 20MB/ملف 10MB).");
      }
      total += Number(a.size_bytes) || 0;
      if (a.kind === "image" &&
          (!(a.width > 0) || !(a.height > 0) ||
           a.screenshot_ref !== a.ref || !a.pixel_acceptance)) {
        bad("attachment_image_metadata_invalid",
          label + ": الصورة تحتاج أبعادًا فعلية وscreenshot_ref=ref ومعيار بكسل.");
      }
    });
    if (total > MAX_TOTAL_BYTES) {
      bad("attachment_total_too_large",
        "إجمالي مرفقات الرسالة " + (total / 1048576).toFixed(1) +
        "MB فوق سقف الإجمالي 25MB؛ لم يُرفع أي ملف ولا يوجد إيصال نجاح" +
        (manifest.attachments.length <= MAX_ATTACHMENTS
          ? "، والرفض بسبب الحجم/الإجمالي لا عدد المرفقات." : "."));
    }
    return errors;
  }


  function pad2(n) { return String(n).padStart(2, "0"); }
  // اسم واضح لسكرين ملصوق بلا اسم أو باسم عام من النظام،
  // بالتوقيت المحلي: screenshot-20261225-091200.png (-2 للثاني).
  function pastedScreenshotFilename(dateInput, mimeType, sequence) {
    var d = dateInput instanceof Date ? dateInput : new Date(dateInput || Date.now());
    if (isNaN(d.getTime())) d = new Date();
    var subtype = text(mimeType, 80).toLowerCase().split("/")[1] || "png";
    subtype = subtype.replace(/[^a-z0-9]/g, "") || "png";
    var ext = subtype === "jpeg" ? "jpg" : subtype;
    var stamp = d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
      "-" + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
    var seq = Number(sequence) || 1;
    return "screenshot-" + stamp + (seq > 1 ? "-" + seq : "") + "." + ext;
  }
  function isGenericClipboardName(name) {
    return !text(name, 300) ||
      /^(image|blob|screenshot|clipboard)(\.[a-z0-9]+)?$/i.test(text(name, 300));
  }
  function renameClipboardFile(file, filename, now) {
    var type = text(file && file.type, 120).toLowerCase();
    var lastModified = now instanceof Date ? now.getTime() : Number(now) || Date.now();
    if (typeof File !== "undefined" && typeof Blob !== "undefined" &&
        file instanceof Blob) {
      return new File([file], filename, { type: type, lastModified: lastModified });
    }
    // بيئات اختبار بلا File: نسخة سطحية بنفس arrayBuffer/الحجم.
    var copy = {};
    Object.keys(file || {}).forEach(function (key) { copy[key] = file[key]; });
    copy.name = filename;
    copy.type = type;
    copy.lastModified = lastModified;
    if (file && typeof file.arrayBuffer === "function") {
      copy.arrayBuffer = file.arrayBuffer.bind(file);
    }
    return copy;
  }
  // صور الحافظة فقط من حدث لصق واحد، بلا تكرار التمثيل نفسه:
  // items أولًا وfiles احتياط فقط، فلا تُحسب الصورة مرتين لأن
  // المتصفح عرضها في القائمتين. نص بلا صورة يرجع imageCount=0
  // حتى يمر اللصق النصي الافتراضي كما هو تمامًا.
  function clipboardImageFiles(clipboardData, nowInput) {
    var now = nowInput instanceof Date ? nowInput : new Date(nowInput || Date.now());
    var items = Array.from((clipboardData && clipboardData.items) || []);
    var imageItems = items.filter(function (item) {
      return item && item.kind === "file" &&
        /^image\//i.test(text(item.type, 120));
    });
    var raw = [];
    var imageCount = 0;
    if (imageItems.length) {
      imageCount = imageItems.length;
      raw = imageItems.map(function (item) {
        return typeof item.getAsFile === "function" ? item.getAsFile() : null;
      }).filter(Boolean);
    } else {
      raw = Array.from((clipboardData && clipboardData.files) || [])
        .filter(function (file) {
          return file && /^image\//i.test(text(file.type, 120));
        });
      imageCount = raw.length;
    }
    var seenObjects = [];
    var seenSignatures = {};
    var generated = 0;
    var files = [];
    raw.forEach(function (file) {
      if (seenObjects.indexOf(file) !== -1) return;
      seenObjects.push(file);
      var signature = [text(file.name, 300).toLowerCase(), Number(file.size) || 0,
        text(file.type, 120).toLowerCase(), Number(file.lastModified) || 0].join("|");
      if (seenSignatures[signature]) return;
      seenSignatures[signature] = true;
      if (isGenericClipboardName(file.name)) {
        generated += 1;
        files.push(renameClipboardFile(file,
          pastedScreenshotFilename(now, file.type, generated), now));
      } else {
        files.push(file);
      }
    });
    return { files: files, imageCount: imageCount };
  }
  function droppedFiles(dataTransfer) {
    var seenObjects = [];
    var seenSignatures = {};
    return Array.from((dataTransfer && dataTransfer.files) || []).filter(function (file) {
      if (!file || seenObjects.indexOf(file) !== -1) return false;
      seenObjects.push(file);
      var signature = [text(file.name, 300).toLowerCase(), Number(file.size) || 0,
        text(file.type, 120).toLowerCase(), Number(file.lastModified) || 0].join("|");
      if (seenSignatures[signature]) return false;
      seenSignatures[signature] = true;
      return true;
    });
  }
  function isFileDrag(dataTransfer) {
    return Array.from((dataTransfer && dataTransfer.types) || [])
      .some(function (type) { return String(type) === "Files"; });
  }

  // ---------- سطر الاستلام النظامي لكل مرفق ولكل عضو ----------
  // مصدره النظام/الخادم/الhook وحده، لا نص يكتبه العضو. الحالة
  // تصف قناة التسليم فقط ولا تدّعي رؤية أو قراءة: إثبات الرؤية
  // يبقى رد العضو بتفصيلة من المحتوى + filename. الحالات المخزنة
  // في message_deliveries.attachment_receipts هي ما بعد pending
  // حتى failed؛ وpending/unconnected/no_record/no_delivery
  // مشتقة في العرض: صف جديد بلا حدث = بانتظار، تسليم
  // unconnected = غير متصل، وصف قديم attachment_receipts=null
  // = لا سجل قبل تفعيل السطر.
  // file_copied_verified (بطاقة Antigravity، محلي غير مفعل حيًا):
  // نسخة أصلية متحقق من بصمتها داخل نطاق Antigravity المعتمد
  // وحده؛ لا تعني أنه فتحها أو رآها، والقراءة تثبتها تفصيلة
  // محتوى في رده. manifest_only التاريخية نهائية لا تُرقّى
  // إليها بأثر رجعي ولا تُستبدل بها.
  var RECEIPT_LABELS = {
    pending: "بانتظار التسليم",
    email_attached: "أُرسل كمرفق إيميل",
    inline: "أُدرج inline في طلب Gemini",
    declared_not_delivered: "مُعلن غير مُسلَّم",
    manifest_only: "manifest فقط — لم يستلم الملف",
    file_copied_verified:
      "نُسخ أصل متحقق داخل نطاق Antigravity — لا يعني أنه فتحه",
    downloaded_verified: "نزّله Muse وتحقق من البصمة",
    failed: "فشل التسليم",
    unconnected: "غير متصل — لم يصله شيء",
    no_record: "لا سجل استلام نظامي — قبل تفعيل السطر",
    no_delivery: "لا صف تسليم ظاهر بعد"
  };
  var RECEIPT_TERMINAL = {
    email_attached: true, inline: true, declared_not_delivered: true,
    manifest_only: true, file_copied_verified: true,
    downloaded_verified: true
  };
  // الحالات التي يجوز لكل كرسي تسجيلها عن تسليمه هو فقط عبر
  // الجسر؛ Gemini يسجل من dispatch الخادمي لا من كرسي عميل،
  // فلا حالة inline/declared تُقبل من أي سر كرسي.
  // file_copied_verified لكرسي Antigravity وحده، ولا تُسجل إلا
  // بعد تحقق watcher من بصمة النسخة النهائية على القرص داخل
  // النطاق المعتمد (تفعيلها الحي منفصل: SQL/جسر/watcher/UI).
  var RECEIPT_STATUSES_BY_SEAT = {
    muse: ["downloaded_verified", "failed"],
    instinct: ["email_attached", "failed"],
    "instinct-2": ["email_attached", "failed"],
    antigravity: ["file_copied_verified", "manifest_only", "failed"]
  };
  // detail/evidence لا يعرضان مسار Windows أو مسار/مرجع bucket
  // أو signed URL خامًا أبدًا، حتى لو وصلت في حدث مسجل: الواجهة
  // تعرض entry.detail كما يرجع من summarizeReceipts، فالتنقية
  // هنا هي الحارس، وتُطبق أيضًا عند كتابة حدث جديد في الدمج.
  // أكواد آمنة مثل failed/hash_mismatch تمر كما هي.
  function safeReceiptText(value, max) {
    var out = text(value, max || 200);
    out = out.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi,
      "[رابط محذوف]");
    out = out.replace(/\bhq-visual:[^\s"'<>]+/gi, "[مرجع محذوف]");
    out = out.replace(
      /[^\s"'<>]*(?:storage\/v1|hq-visual-evidence|\/object\/sign)[^\s"'<>]*/gi,
      "[مرجع محذوف]");
    out = out.replace(
      /[^\s"'<>]*[?&](?:token|signature|x-amz-[a-z-]+)=[^\s"'<>]*/gi,
      "[رابط محذوف]");
    // أي رمز فيه شرطة مائلة عكسية: مسار Windows/UNC/نسبي.
    out = out.replace(/[^\s"'<>]*\\[^\s"'<>]*/g, "[مسار محذوف]");
    out = out.replace(/[^\s"'<>]*\b[A-Za-z]:\/[^\s"'<>]*/g,
      "[مسار محذوف]");
    out = out.replace(
      /(^|\s)(?:hq-attachments|messages|artifacts)\/[^\s"'<>]*/g,
      "$1[مسار محذوف]");
    // مسار بامتداد ملف بعد شرطة مائلة (نسبي أو مطلق).
    out = out.replace(/[^\s"'<>]*\/[^\s"'<>]*\.[a-z0-9]{2,5}\b[^\s"'<>]*/gi,
      "[مسار محذوف]");
    out = out.replace(/(^|\s)\/(?:[\w.-]+\/)+[\w.-]*/g,
      "$1[مسار محذوف]");
    return out.replace(/\s+/g, " ").trim();
  }
  // evidence_ref مرجع آمن بلا مسافات (معرف تسليم/بصمة)؛ أي
  // مسار/رابط/مرجع bucket فيه يعني إسقاطه كله لا عرضه منقّحًا.
  function safeEvidenceRef(value) {
    var ref = text(value, 120);
    if (!ref || /[\s"'<>\\]/.test(ref)) return "";
    return safeReceiptText(ref, 120) === ref ? ref : "";
  }
  // نسخة عرض منقّاة من حدث مخزن، بلا تعديل الصف الأصلي.
  function safeReceiptEntry(entry) {
    if (!entry) return null;
    var copy = Object.assign({}, entry);
    copy.detail = safeReceiptText(entry.detail, 200);
    if (copy.duplicate_detail) {
      copy.duplicate_detail = safeReceiptText(copy.duplicate_detail, 200);
    }
    var ref = safeEvidenceRef(entry.evidence_ref);
    if (ref) copy.evidence_ref = ref; else delete copy.evidence_ref;
    return copy;
  }
  function receiptEntryFor(delivery, sha256) {
    var list = delivery && delivery.attachmentReceipts;
    if (!Array.isArray(list)) return null;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].sha256 === sha256) return list[i];
    }
    return null;
  }
  // حالة مرفق واحد عند عضو واحد كما تُعرض، من صف التسليم وحده.
  function receiptStateFor(delivery, attachment) {
    var sha256 = attachment && attachment.sha256;
    if (!delivery) return { status: "no_delivery", entry: null };
    if (delivery.status === "unconnected") {
      return { status: "unconnected", entry: null };
    }
    var entry = receiptEntryFor(delivery, sha256);
    if (entry && RECEIPT_LABELS[entry.status]) {
      // entry المعروض منقّى دائمًا: detail/evidence بلا مسار
      // Windows أو bucket أو signed URL خام، مهما كان المخزن.
      return { status: entry.status, entry: safeReceiptEntry(entry) };
    }
    if (delivery.attachmentReceipts == null) {
      return { status: "no_record", entry: null };
    }
    return { status: "pending", entry: null };
  }
  // سطر واحد لكل مرفق يلخص الأعضاء + تفاصيل لكل عضو للطي.
  // recipients: [{id, name}] بترتيب العرض، deliveries: صفوف
  // الرسالة بصيغة الواجهة (seatId/attachmentReceipts).
  function summarizeReceipts(attachments, recipients, deliveries) {
    var bySeat = {};
    (deliveries || []).forEach(function (d) { bySeat[d.seatId] = d; });
    return (attachments || []).map(function (attachment) {
      var members = (recipients || []).map(function (recipient) {
        var state = receiptStateFor(bySeat[recipient.id], attachment);
        return {
          seatId: recipient.id,
          name: recipient.name || recipient.id,
          status: state.status,
          label: RECEIPT_LABELS[state.status] || state.status,
          entry: state.entry
        };
      });
      return {
        attachment: attachment,
        members: members,
        line: members.map(function (m) {
          return m.name + ": " + m.label;
        }).join(" · ")
      };
    });
  }
  // دمج أحداث نظامية في قائمة receipts صف تسليم واحد. الاسم
  // والحجم يُنسخان من manifest الرسالة لا من ادعاء المسجل،
  // والوقت وقت الخادم الممرر. حدث نهائي لا يُستبدل بفشل لاحق
  // ولا بنجاح مختلف (يُحتفظ بالأول ويُعلن kept): manifest_only
  // التاريخية لا تُرقّى إلى file_copied_verified ولا تُستبدل،
  // وfile_copied_verified لا يعلوها failed ولا manifest_only،
  // وفشل سابق وحده يجوز أن يعلوه نجاح إعادة محاولة. تكرار نفس
  // الحالة يحفظ وقت أول حدث ودليله وتفصيله. حدث ببصمة خارج
  // manifest الرسالة يُرفض وحده ولا يفسد بقية الأحداث.
  // detail يُخزن منقّى وevidence_ref المسار/الرابط يُسقط، فلا
  // مسار Windows ولا bucket ولا signed URL في السجل أو العرض.
  function mergeReceiptEntries(existing, events, manifestAttachments,
      recordedBy, recordedAtIso) {
    var manifestByDigest = {};
    (manifestAttachments || []).forEach(function (a) {
      if (a && a.sha256) manifestByDigest[a.sha256] = a;
    });
    var merged = Array.isArray(existing) ? existing.slice() : [];
    var results = [];
    (events || []).forEach(function (event) {
      var sha256 = String((event && event.sha256) || "");
      var status = String((event && event.status) || "");
      var attachment = manifestByDigest[sha256];
      if (!attachment) {
        var sameId = (manifestAttachments || []).find(function (a) {
          return a && ((event && event.filename &&
              a.filename === event.filename) ||
            (event && event.ref && (a.ref === event.ref ||
              a.screenshot_ref === event.ref)));
        });
        if (sameId && sameId.sha256 && sameId.sha256 !== sha256) {
          results.push({ sha256: sha256, status: status,
            outcome: "conflict_digest_mismatch",
            declared_sha256: sha256,
            manifest_sha256: sameId.sha256,
            filename: sameId.filename || (event && event.filename) || "",
            detail: "same attachment identity with a different digest; " +
              "the old receipt/GO is not inherited" });
          return;
        }
        results.push({ sha256: sha256, status: status,
          outcome: "rejected_unknown_attachment" });
        return;
      }
      if (!RECEIPT_TERMINAL[status] && status !== "failed") {
        results.push({ sha256: sha256, status: status,
          outcome: "rejected_unknown_status" });
        return;
      }
      var at = -1;
      for (var i = 0; i < merged.length; i++) {
        if (merged[i] && merged[i].sha256 === sha256) { at = i; break; }
      }
      var current = at === -1 ? null : merged[at];
      if (current && current.status === status) {
        // أول وقت/evidence/detail محفوظة كما هي (منقّاة فقط إن
        // حملت مسارًا/رابطًا)؛ التكرار يزيد العداد ولا يرقي ولا
        // يستبدل، ولو حمل الحدث المكرر detail/evidence جديدين.
        var duplicate = Object.assign({}, safeReceiptEntry(current), {
          duplicate_count: (Number(current.duplicate_count) || 0) + 1,
          last_duplicate_at: recordedAtIso,
          duplicate_detail: "duplicate/redelivery — first receipt preserved"
        });
        merged[at] = duplicate;
        results.push({ sha256: sha256, status: status,
          outcome: "duplicate_redelivery", duplicate: true,
          first_recorded_at: current.recorded_at || "",
          first_evidence_ref: safeEvidenceRef(current.evidence_ref),
          duplicate_count: duplicate.duplicate_count });
        return;
      }
      if (current && RECEIPT_TERMINAL[current.status] &&
          current.status !== status) {
        results.push({ sha256: sha256, status: status,
          outcome: "kept_existing", keptStatus: current.status });
        return;
      }
      var entry = {
        sha256: sha256,
        filename: String(attachment.filename ||
          String(attachment.ref || attachment.screenshot_ref || "")
            .split("/").pop() || "attachment"),
        size_bytes: Number(attachment.size_bytes) || null,
        status: status,
        recorded_at: recordedAtIso,
        recorded_by: String(recordedBy || "system"),
        detail: safeReceiptText(event && event.detail, 200)
      };
      var evidenceRef = safeEvidenceRef(event && event.evidence_ref);
      if (evidenceRef) entry.evidence_ref = evidenceRef;
      if (at === -1) merged.push(entry); else merged[at] = entry;
      results.push({ sha256: sha256, status: status, outcome: "recorded" });
    });
    // ترتيب ثابت بترتيب manifest حتى لا يقفز السطر بين التحديثات.
    var order = {};
    (manifestAttachments || []).forEach(function (a, i) {
      if (a && a.sha256) order[a.sha256] = i;
    });
    merged.sort(function (a, b) {
      return (order[a.sha256] == null ? 99 : order[a.sha256]) -
        (order[b.sha256] == null ? 99 : order[b.sha256]);
    });
    return { receipts: merged, results: results };
  }

  function shortDigest(sha256) {
    var hex = String(sha256 || "").replace(/^sha256:/, "");
    return hex ? "sha256:" + hex.slice(0, 12) + "…" : "";
  }
  function humanSize(bytes) {
    var n = Number(bytes) || 0;
    if (n >= 1048576) return (n / 1048576).toFixed(1) + "MB";
    if (n >= 1024) return (n / 1024).toFixed(1) + "KB";
    return n + "B";
  }

  var api = {
    MAX_ATTACHMENTS: MAX_ATTACHMENTS,
    MAX_TOTAL_BYTES: MAX_TOTAL_BYTES,
    LIMITS: LIMITS,
    TYPES: TYPES,
    extensionOf: extensionOf,
    sniffAttachment: sniffAttachment,
    validateAttachmentSelection: validateAttachmentSelection,
    buildChatManifest: buildChatManifest,
    attachmentManifestErrors: attachmentManifestErrors,
    pastedScreenshotFilename: pastedScreenshotFilename,
    clipboardImageFiles: clipboardImageFiles,
    droppedFiles: droppedFiles,
    isFileDrag: isFileDrag,
    RECEIPT_LABELS: RECEIPT_LABELS,
    RECEIPT_TERMINAL: RECEIPT_TERMINAL,
    RECEIPT_STATUSES_BY_SEAT: RECEIPT_STATUSES_BY_SEAT,
    safeReceiptText: safeReceiptText,
    receiptStateFor: receiptStateFor,
    summarizeReceipts: summarizeReceipts,
    mergeReceiptEntries: mergeReceiptEntries,
    shortDigest: shortDigest,
    humanSize: humanSize
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.HQChatAttachments = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
