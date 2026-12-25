// PWA هادئة لمقر فريق AI: تثبيت، حالة اتصال، وإشعارات محلية
// لأحداث محددة فقط — اعتماد مطلوب، تقرير طلبه Ali جاهز، فشل تسليم،
// واقتراح مهمة مرّ ببوابة الرئيس ومستني مراجعة Ali (اختياري، مطفأ
// افتراضيًا ولا يعمل إلا بتفعيل Ali لنوعه صراحة في الإعدادات).
//
// صدق تقني:
// - الإشعارات هنا محلية أثناء فتح التطبيق (أو تابه حي في الخلفية):
//   تُكتشف من تحديثات الحالة التي يجلبها التطبيق نفسه أصلًا.
// - لا Web Push مفعّل: GitHub Pages وحده لا يرسل push، والتفعيل الكامل
//   يحتاج VAPID وخادم إرسال وجدول اشتراكات وجدولة — التصميم والحدود
//   في PWA.md، ولا يُدّعى هنا أن إشعارًا سيصل والتطبيق مقفول.
// - نص الإشعار عام ثابت: لا عنوان مهمة ولا جسم رسالة ولا اسم محتوى،
//   حتى لا يتسرب شيء على شاشة القفل.
// - الإعدادات وحدها تُحفظ في localStorage؛ لا رسائل ولا معرّفات أحداث
//   تُخزن، وخط الأساس في الذاكرة فقط فلا إشعارات قديمة عند كل فتح.
// - الافتراضي صامت: لا طلب إذن إشعارات إلا بضغطة Ali على التفعيل،
//   ولا إشعار وهو ينظر للتطبيق مركزًا، وساعات هدوء افتراضية ليلية.

(function (root, factory) {
  "use strict";
  var api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.HQPwa = api;
})(typeof window !== "undefined" ? window : null, function () {
  "use strict";

  var TYPES = ["approval", "report-ready", "delivery-failed", "proposal-awaiting"];
  var TEXTS = {
    "approval": "فيه مهمة مستنية اعتمادك في المقر.",
    "report-ready": "التقرير اللي طلبته جاهز في المقر.",
    "delivery-failed": "فيه تسليم فشل في المقر ومحتاج نظرة.",
    "proposal-awaiting": "فيه اقتراح مهمة عدّى بوابة الرئيس ومستني مراجعتك في المقر."
  };
  var SETTINGS_KEY = "hq-pwa-notifications-v1";

  function defaultSettings() {
    return {
      enabled: false,
      types: { "approval": true, "report-ready": true, "delivery-failed": true,
        "proposal-awaiting": false },
      quietHours: { enabled: true, start: "23:00", end: "07:00" },
      mutedUntil: 0
    };
  }

  function validTime(value, fallback) {
    return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(value || "")) ? value : fallback;
  }

  function normalizeSettings(raw) {
    var d = defaultSettings();
    if (!raw || typeof raw !== "object") return d;
    var types = raw.types && typeof raw.types === "object" ? raw.types : {};
    var quiet = raw.quietHours && typeof raw.quietHours === "object" ? raw.quietHours : {};
    return {
      enabled: raw.enabled === true,
      types: {
        "approval": types["approval"] !== false,
        "report-ready": types["report-ready"] !== false,
        "delivery-failed": types["delivery-failed"] !== false,
        // اختياري صراحة: لا يعمل إلا true مكتوبة بيد Ali في الإعدادات،
        // فإعدادات قديمة بلا هذا المفتاح تبقى صامتة عن الاقتراحات.
        "proposal-awaiting": types["proposal-awaiting"] === true
      },
      quietHours: {
        enabled: quiet.enabled !== false,
        start: validTime(quiet.start, d.quietHours.start),
        end: validTime(quiet.end, d.quietHours.end)
      },
      mutedUntil: Number(raw.mutedUntil) > 0 ? Number(raw.mutedUntil) : 0
    };
  }

  function minutesOfDay(hhmm) {
    var parts = String(hhmm).split(":");
    return Number(parts[0]) * 60 + Number(parts[1]);
  }

  // ساعات هدوء قد تعبر منتصف الليل (23:00–07:00). البداية شاملة
  // والنهاية غير شاملة، وبداية=نهاية تعني لا هدوء (لا يوم كامل صامت
  // بالخطأ من إعداد ملتبس).
  function isQuietTime(settings, date) {
    var s = normalizeSettings(settings);
    if (!s.quietHours.enabled) return false;
    var start = minutesOfDay(s.quietHours.start);
    var end = minutesOfDay(s.quietHours.end);
    if (start === end) return false;
    var now = date.getHours() * 60 + date.getMinutes();
    if (start < end) return now >= start && now < end;
    return now >= start || now < end;
  }

  // context: { permission, hidden, focused }
  function shouldNotify(settings, type, date, context) {
    var s = normalizeSettings(settings);
    var ctx = context || {};
    if (TYPES.indexOf(type) === -1) return false;
    if (!s.enabled || s.types[type] !== true) return false;
    if (ctx.permission !== "granted") return false;
    if (s.mutedUntil && date.getTime() < s.mutedUntil) return false;
    if (isQuietTime(s, date)) return false;
    // وهو ينظر للتطبيق مركزًا، الشريحة والشارة تكفيان؛ الإشعار ضوضاء.
    if (ctx.hidden === false && ctx.focused === true) return false;
    return true;
  }

  function indexBy(list, keyFn) {
    var map = {};
    (list || []).forEach(function (item) {
      if (item && item.id != null) map[String(item.id)] = item;
    });
    return map;
  }

  // مقارنة لقطتين من حالة التطبيق. أول لقطة خط أساس: لا أحداث، حتى
  // لا تنهال إشعارات عن اعتماد/فشل قديم عند كل فتح.
  // snapshot: { tasks:[{id,approvalStatus,scopeVersion}],
  //             deliveries:[{id,messageId,seatId,status}],
  //             proposals:[{id,status,proposalVersion}],
  //             reportRequestMessageIds:[id...] }
  function diffSnapshots(prev, next) {
    if (!prev || !next) return [];
    var events = [];
    var prevTasks = indexBy(prev.tasks);
    (next.tasks || []).forEach(function (task) {
      if (!task || task.approvalStatus !== "pending") return;
      var before = prevTasks[String(task.id)];
      var wasPendingSameScope = before &&
        before.approvalStatus === "pending" &&
        String(before.scopeVersion || 1) === String(task.scopeVersion || 1);
      if (!wasPendingSameScope) {
        events.push({ type: "approval", key: String(task.id) + ":" + (task.scopeVersion || 1) });
      }
    });
    var prevProposals = indexBy(prev.proposals);
    (next.proposals || []).forEach(function (proposal) {
      if (!proposal || proposal.status !== "awaiting_ali") return;
      var beforeP = prevProposals[String(proposal.id)];
      var wasAwaitingSameVersion = beforeP &&
        beforeP.status === "awaiting_ali" &&
        String(beforeP.proposalVersion || 1) ===
          String(proposal.proposalVersion || 1);
      if (!wasAwaitingSameVersion) {
        events.push({ type: "proposal-awaiting",
          key: String(proposal.id) + ":" + (proposal.proposalVersion || 1) });
      }
    });
    var reportIds = {};
    (next.reportRequestMessageIds || []).forEach(function (id) {
      reportIds[String(id)] = true;
    });
    var prevDeliveries = indexBy(prev.deliveries);
    (next.deliveries || []).forEach(function (delivery) {
      if (!delivery || delivery.id == null) return;
      var before = prevDeliveries[String(delivery.id)];
      if (delivery.status === "failed" && (!before || before.status !== "failed")) {
        events.push({ type: "delivery-failed", key: String(delivery.id) });
      }
      // التقرير جاهز فقط حين يرد Muse على رسالة طلب تقرير بعينها؛
      // أي رد عادي من Muse لا يطلق إشعارًا.
      if (delivery.status === "replied" && delivery.seatId === "muse" &&
          reportIds[String(delivery.messageId)] &&
          (!before || before.status !== "replied")) {
        events.push({ type: "report-ready", key: String(delivery.id) });
      }
    });
    return events;
  }

  var api = {
    TYPES: TYPES,
    TEXTS: TEXTS,
    SETTINGS_KEY: SETTINGS_KEY,
    defaultSettings: defaultSettings,
    normalizeSettings: normalizeSettings,
    isQuietTime: isQuietTime,
    shouldNotify: shouldNotify,
    diffSnapshots: diffSnapshots
  };

  // ---------- ربط المتصفح (لا يعمل في الاختبارات) ----------
  if (typeof window === "undefined" || typeof document === "undefined") return api;

  var settings = defaultSettings();
  try {
    settings = normalizeSettings(JSON.parse(window.localStorage.getItem(SETTINGS_KEY) || "null"));
  } catch (e) {
    settings = defaultSettings();
  }
  var lastSnapshot = null;
  var registration = null;
  var deferredInstallPrompt = null;
  var reloadOnControllerChange = false;

  function $(id) { return document.getElementById(id); }
  function saveSettings() {
    try {
      window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch (e) { /* إعدادات فقط؛ فشل الحفظ لا يكسر التطبيق */ }
  }
  function permission() {
    return typeof Notification !== "undefined" ? Notification.permission : "unsupported";
  }
  function isStandalone() {
    return (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) ||
      window.navigator.standalone === true;
  }
  function isIos() {
    return /iphone|ipad|ipod/i.test(window.navigator.userAgent || "");
  }

  function setStatus(text) {
    var el = $("pwaStatus");
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || "";
  }
  function paintConnection() {
    if (window.navigator.onLine === false) {
      setStatus("غير متصل — القشرة بس اللي شغالة، وبيانات المقر لا تُحفظ على الجهاز.");
    } else {
      setStatus("");
    }
  }

  function showLocalNotification(type, count) {
    var body = TEXTS[type];
    if (count > 1 && type === "approval") body = "فيه " + count + " مهام مستنية اعتمادك في المقر.";
    if (count > 1 && type === "delivery-failed") body = "فيه " + count + " تسليمات فشلت في المقر ومحتاجة نظرة.";
    if (count > 1 && type === "proposal-awaiting") body = "فيه " + count + " اقتراحات مهام مستنية مراجعتك في المقر.";
    var options = {
      body: body,
      icon: "icons/icon-192.png",
      badge: "icons/icon-192.png",
      tag: "hq-" + type,
      dir: "rtl",
      lang: "ar",
      silent: true
    };
    if (registration && registration.showNotification) {
      return registration.showNotification("مقر فريق AI", options).catch(function () {});
    }
    try {
      var n = new Notification("مقر فريق AI", options);
      n.onclick = function () { window.focus(); n.close(); };
    } catch (e) { /* إذن مرفوض أو متصفح لا يدعم؛ صمت صادق */ }
    return Promise.resolve();
  }

  // يستدعيها app.js بعد كل تحديث حالة بلقطة مصغرة بلا أجسام رسائل.
  api.observe = function (snapshot) {
    var events = diffSnapshots(lastSnapshot, snapshot);
    lastSnapshot = snapshot;
    if (!events.length) return;
    var now = new Date();
    var context = {
      permission: permission(),
      hidden: document.hidden,
      focused: document.hasFocus ? document.hasFocus() : false
    };
    var counts = {};
    events.forEach(function (event) {
      if (shouldNotify(settings, event.type, now, context)) {
        counts[event.type] = (counts[event.type] || 0) + 1;
      }
    });
    Object.keys(counts).forEach(function (type) {
      showLocalNotification(type, counts[type]);
    });
  };

  function paintSettings() {
    var master = $("pwaNotifyEnabled");
    if (!master) return;
    master.checked = settings.enabled;
    TYPES.forEach(function (type) {
      var box = $("pwaType-" + type);
      if (box) box.checked = settings.types[type] === true;
    });
    var quietOn = $("pwaQuietEnabled");
    if (quietOn) quietOn.checked = settings.quietHours.enabled;
    var quietStart = $("pwaQuietStart");
    if (quietStart) quietStart.value = settings.quietHours.start;
    var quietEnd = $("pwaQuietEnd");
    if (quietEnd) quietEnd.value = settings.quietHours.end;
    var muteBtn = $("pwaMuteBtn");
    var muted = settings.mutedUntil && Date.now() < settings.mutedUntil;
    if (muteBtn) muteBtn.textContent = muted ? "إلغاء الكتم" : "كتم ٨ ساعات";
    var note = $("pwaNotifyNote");
    if (note) {
      var perm = permission();
      if (perm === "unsupported") {
        note.textContent = "المتصفح ده لا يدعم إشعارات الويب. التثبيت والشات شغالين عادي، والشارات داخل المقر هي التنبيه.";
      } else if (perm === "denied") {
        note.textContent = "إذن الإشعارات مرفوض من المتصفح. لتفعيلها اسمح بها من إعدادات الموقع في المتصفح، ثم فعّلها هنا.";
      } else if (!settings.enabled) {
        note.textContent = "الإشعارات المحلية مقفولة. تفعيلها يطلب إذن المتصفح مرة واحدة، وتعمل والتطبيق مفتوح أو تابه حي في الخلفية؛ والتطبيق مقفول تمامًا لا يصل إشعار حتى يُفعَّل إرسال خادمي لاحقًا.";
      } else if (muted) {
        note.textContent = "مكتومة مؤقتًا حتى " +
          new Date(settings.mutedUntil).toLocaleTimeString("ar-EG", { hour: "numeric", minute: "2-digit" }) +
          ". الأنواع المسموحة بس: اعتماد مطلوب، تقرير طلبته جاهز، فشل تسليم.";
      } else {
        note.textContent = "شغالة محليًا والتطبيق مفتوح أو تابه حي، لثلاثة أنواع بس وبنص عام بلا محتوى. والتطبيق مقفول تمامًا لا يصل إشعار حتى يُفعَّل إرسال خادمي لاحقًا.";
      }
    }
    var installBtn = $("pwaInstallBtn");
    if (installBtn) {
      installBtn.hidden = isStandalone() || (!deferredInstallPrompt && !isIos());
    }
    var iosHint = $("pwaIosHint");
    if (iosHint) iosHint.hidden = !(isIos() && !isStandalone());
  }

  function wireUi() {
    var installBtn = $("pwaInstallBtn");
    if (installBtn) {
      installBtn.addEventListener("click", function () {
        if (deferredInstallPrompt) {
          deferredInstallPrompt.prompt();
          deferredInstallPrompt.userChoice.then(function () {
            deferredInstallPrompt = null;
            paintSettings();
          }).catch(function () {});
        } else {
          openDialog();
        }
      });
    }
    var openBtn = $("pwaSettingsBtn");
    if (openBtn) openBtn.addEventListener("click", openDialog);
    var closeBtn = $("pwaCloseBtn");
    if (closeBtn) closeBtn.addEventListener("click", function () {
      var dlg = $("pwaDialog");
      if (dlg && dlg.open && typeof dlg.close === "function") dlg.close();
      else if (dlg) dlg.removeAttribute("open");
    });
    var master = $("pwaNotifyEnabled");
    if (master) {
      master.addEventListener("change", function () {
        if (!master.checked) {
          settings.enabled = false;
          saveSettings();
          paintSettings();
          return;
        }
        if (typeof Notification === "undefined") {
          settings.enabled = false;
          saveSettings();
          paintSettings();
          return;
        }
        // طلب الإذن هنا فقط: بضغطة Ali، لا عند فتح الصفحة أبدًا.
        Notification.requestPermission().then(function (result) {
          settings.enabled = result === "granted";
          saveSettings();
          paintSettings();
        }).catch(function () {
          settings.enabled = false;
          saveSettings();
          paintSettings();
        });
      });
    }
    TYPES.forEach(function (type) {
      var box = $("pwaType-" + type);
      if (box) box.addEventListener("change", function () {
        settings.types[type] = box.checked === true;
        saveSettings();
      });
    });
    var quietOn = $("pwaQuietEnabled");
    if (quietOn) quietOn.addEventListener("change", function () {
      settings.quietHours.enabled = quietOn.checked === true;
      saveSettings();
    });
    [["pwaQuietStart", "start"], ["pwaQuietEnd", "end"]].forEach(function (pair) {
      var input = $(pair[0]);
      if (input) input.addEventListener("change", function () {
        settings.quietHours[pair[1]] =
          validTime(input.value, settings.quietHours[pair[1]]);
        saveSettings();
        paintSettings();
      });
    });
    var muteBtn = $("pwaMuteBtn");
    if (muteBtn) muteBtn.addEventListener("click", function () {
      var muted = settings.mutedUntil && Date.now() < settings.mutedUntil;
      settings.mutedUntil = muted ? 0 : Date.now() + 8 * 60 * 60 * 1000;
      saveSettings();
      paintSettings();
    });
    var cancelBtn = $("pwaCancelBtn");
    if (cancelBtn) cancelBtn.addEventListener("click", function () {
      // إلغاء كامل من جهة التطبيق: إيقاف وكتم منتهٍ وإعدادات افتراضية
      // صامتة. إذن المتصفح نفسه لا يُسحب برمجيًا؛ مكانه إعدادات الموقع.
      settings = defaultSettings();
      saveSettings();
      paintSettings();
      var note = $("pwaNotifyNote");
      if (note) {
        note.textContent = "اتلغت إشعارات المقر من هنا ورجعت صامتة. إذن المتصفح نفسه يتلغي من إعدادات الموقع في المتصفح لو حبيت تسحبه كمان.";
      }
    });
    var updateBtn = $("pwaUpdateBtn");
    if (updateBtn) updateBtn.addEventListener("click", function () {
      if (registration && registration.waiting) {
        reloadOnControllerChange = true;
        registration.waiting.postMessage({ type: "SKIP_WAITING" });
      }
    });
  }

  function openDialog() {
    paintSettings();
    var dlg = $("pwaDialog");
    if (!dlg) return;
    if (typeof dlg.showModal === "function" && !dlg.open) dlg.showModal();
    else dlg.setAttribute("open", "");
  }

  window.addEventListener("beforeinstallprompt", function (event) {
    event.preventDefault();
    deferredInstallPrompt = event;
    paintSettings();
  });
  window.addEventListener("appinstalled", function () {
    deferredInstallPrompt = null;
    paintSettings();
  });
  window.addEventListener("online", paintConnection);
  window.addEventListener("offline", paintConnection);

  function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    if (window.location.protocol !== "https:" &&
        window.location.hostname !== "localhost" &&
        window.location.hostname !== "127.0.0.1") return;
    navigator.serviceWorker.register("sw.js", { scope: "./" })
      .then(function (reg) {
        registration = reg;
        function offerUpdate() {
          var btn = $("pwaUpdateBtn");
          if (btn && reg.waiting && navigator.serviceWorker.controller) {
            btn.hidden = false;
          }
        }
        offerUpdate();
        reg.addEventListener("updatefound", function () {
          var installing = reg.installing;
          if (!installing) return;
          installing.addEventListener("statechange", function () {
            if (installing.state === "installed") offerUpdate();
          });
        });
        // فحص تحديث عند عودة التاب للظهور: نسخة جديدة تنتظر قرار Ali
        // ولا تُفرض على جلسة شغالة.
        document.addEventListener("visibilitychange", function () {
          if (!document.hidden) reg.update().catch(function () {});
        });
      })
      .catch(function () { /* بلا SW يشتغل المقر عادي من الشبكة */ });
    navigator.serviceWorker.addEventListener("controllerchange", function () {
      if (reloadOnControllerChange) {
        reloadOnControllerChange = false;
        window.location.reload();
      }
    });
  }

  function init() {
    wireUi();
    paintSettings();
    paintConnection();
    registerServiceWorker();
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  return api;
});
