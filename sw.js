// Service worker مقر فريق AI — قشرة ثابتة فقط، لا بيانات خاصة أبدًا.
//
// القواعد الصارمة:
// - يُخزَّن فقط ما في SHELL_ASSETS: HTML/CSS/JS ثابت وأيقونات وmanifest.
// - config.js لا يُخزَّن (فيه مفتاح Supabase العام)، وكل ما هو cross-origin
//   (Supabase API/Realtime، CDN، خطوط) يمر للشبكة مباشرة بلا كاش.
// - أي طلب غير GET، وأي URL فيه باراميترات حساسة (توكنات استعادة/جلسة)،
//   وأي مسار خارج القائمة البيضاء: شبكة فقط، لا قراءة كاش ولا كتابة فيه.
// - الرسائل والمهام والردود لا تصل هنا أصلًا لأنها تأتي من Supabase
//   cross-origin، فلا يمكن أن تدخل الكاش بهذا التصميم.
// - التحديث آمن: النسخة الجديدة تنتظر، والواجهة تعرض زر «تحديث جاهز»؛
//   لا skipWaiting تلقائيًا في تحديث، فلا تُحبس نسخة قديمة ولا تُقطع
//   جلسة شغالة فجأة. عند التفعيل تُحذف كاشات القشرة القديمة فقط.
// - حدث push موجود كحد مستقبلي فقط: GitHub Pages وحده لا يرسل Web Push،
//   ولا اشتراك ولا VAPID ولا خادم إرسال مفعّل الآن. إن وصل push يومًا
//   بعد تفعيل خادمي كامل، يُعرض نص عام ثابت حسب نوع مسموح فقط،
//   ولا يُعرض أي نص من حمولة الرسالة حتى لا تتسرب بيانات على شاشة القفل.

"use strict";

var SHELL_CACHE = "hq-shell-v22";
var SHELL_ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./store.js",
  "./pwa.js",
  "./task-workflow.js",
  "./task-evidence.js",
  "./room-memory-context.js",
  "./visual-evidence.js",
  "./chat-attachments.js",
  "./task-proposals.js",
  "./suggestion-requests.js",
  "./artifact-viewer.js",
  "./artifact-registry.js",
  "./markdown.js",
  "./search.js",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png",
  "./vendor/marked-18.4.4.umd.js",
  "./vendor/dompurify-3.5.2.min.js"
];

// مسارات القشرة المسموح تخزينها، نسبة إلى نطاق الـservice worker.
var SHELL_PATHS = {};
SHELL_ASSETS.forEach(function (asset) {
  SHELL_PATHS[new URL(asset, self.registration.scope).pathname] = true;
});

var SENSITIVE_PARAMS = [
  "access_token", "refresh_token", "token", "token_hash", "code",
  "password", "apikey", "api_key", "authorization", "secret"
];

function hasSensitiveParams(url) {
  for (var i = 0; i < SENSITIVE_PARAMS.length; i++) {
    if (url.searchParams.has(SENSITIVE_PARAMS[i])) return true;
  }
  return false;
}

function isShellRequest(url) {
  // مرفقات الشات وروابطها الموقعة وتخزين Supabase شبكة فقط أبدًا:
  // لا صور/فيديو/ملفات ولا signed URLs في كاش القشرة.
  if (/\/storage\/v1\//.test(url.pathname) ||
      url.searchParams.has("token")) return false;
  return url.origin === self.location.origin &&
    !hasSensitiveParams(url) &&
    SHELL_PATHS[url.pathname] === true;
}

self.addEventListener("install", function (event) {
  // لا skipWaiting هنا: أول تثبيت يتفعل وحده، والتحديث ينتظر قرار Ali
  // من زر «تحديث جاهز» في الواجهة.
  event.waitUntil(
    caches.open(SHELL_CACHE).then(function (cache) {
      // طلبات reload صريحة: تثبيت النسخة الجديدة يمر على fetch handler
      // النسخة القديمة المسيطرة، ولو ردّت stale-while-revalidate من
      // كاشها امتلأ كاش النسخة الجديدة بأصول أقدم واختلطت النسخ (index جديد
      // مع app/store قدام) وعلّقت الواجهة فاضية. reload يعني شبكة
      // أولًا عند القديم والجديد معًا، فالكاش الجديد نقي من الشبكة.
      return Promise.all(SHELL_ASSETS.map(function (asset) {
        return cache.add(new Request(asset, { cache: "reload" }));
      }));
    })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        // نحذف كاشات قشرة المقر القديمة فقط، ولا نلمس كاش أي تطبيق آخر
        // على نفس الأصل (GitHub Pages يشارك الأصل بين مشاريع Ali).
        if (key.indexOf("hq-shell-") === 0 && key !== SHELL_CACHE) {
          return caches.delete(key);
        }
        return null;
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener("message", function (event) {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", function (event) {
  var request = event.request;
  if (request.method !== "GET") return; // شبكة فقط
  var url;
  try {
    url = new URL(request.url);
  } catch (e) {
    return;
  }
  // كل cross-origin (Supabase/CDN/خطوط) وconfig.js وأي مسار خارج
  // القائمة البيضاء أو فيه باراميتر حساس: شبكة فقط بلا تدخل.
  if (!isShellRequest(url)) return;

  if (request.mode === "navigate") {
    // التنقل: شبكة أولًا حتى لا تُحبس نسخة قديمة، والقشرة المخزنة
    // احتياط عند انقطاع الاتصال فقط. لا نخزن رد تنقل فيه باراميترات.
    event.respondWith(
      fetch(request).catch(function () {
        return caches.match("./index.html", { ignoreSearch: true });
      })
    );
    return;
  }

  // طلب reload/no-cache صريح (تثبيت SW أحدث أو تحديث قسري):
  // شبكة أولًا وتحديث الكاش، ولا رد stale أبدًا — ده اللي يمنع
  // تسميم كاش النسخة الجديدة بأصول النسخة المسيطرة القديمة،
  // ويخلي Ctrl+Shift+R فعّالًا رغم ignoreSearch تحت.
  if (request.cache === "reload" || request.cache === "no-cache" ||
      request.cache === "no-store") {
    event.respondWith(
      fetch(request).then(function (response) {
        if (response && response.status === 200 && response.type === "basic") {
          var copy = response.clone();
          caches.open(SHELL_CACHE).then(function (cache) {
            cache.put(request, copy);
          });
        }
        return response;
      }).catch(function () {
        return caches.match(request, { ignoreSearch: true });
      })
    );
    return;
  }

  // أصول القشرة: stale-while-revalidate — رد فوري من الكاش وتحديث
  // في الخلفية، فلا نسخة محبوسة ولا انتظار شبكة عند كل فتح.
  event.respondWith(
    caches.open(SHELL_CACHE).then(function (cache) {
      return cache.match(request, { ignoreSearch: true }).then(function (cached) {
        var network = fetch(request).then(function (response) {
          if (response && response.status === 200 && response.type === "basic") {
            cache.put(request, response.clone());
          }
          return response;
        }).catch(function () {
          return cached;
        });
        return cached || network;
      });
    })
  );
});

// حدود push المستقبلية: لا اشتراك مفعّل الآن (يحتاج VAPID وخادم إرسال
// وجدول اشتراكات — انظر PWA.md). النص المعروض ثابت وعام، والحمولة لا
// تُقرأ إلا لاختيار نوع من قائمة مسموحة؛ أي نوع آخر يُتجاهل بصمت.
var PUSH_TEXTS = {
  "approval": "فيه مهمة مستنية اعتمادك في المقر.",
  "report-ready": "التقرير اللي طلبته جاهز في المقر.",
  "delivery-failed": "فيه تسليم فشل في المقر ومحتاج نظرة."
};

self.addEventListener("push", function (event) {
  var type = "";
  try {
    var data = event.data ? event.data.json() : null;
    type = data && typeof data.type === "string" ? data.type : "";
  } catch (e) {
    type = "";
  }
  var body = PUSH_TEXTS[type];
  if (!body) return;
  event.waitUntil(
    self.registration.showNotification("مقر فريق AI", {
      body: body,
      icon: "icons/icon-192.png",
      badge: "icons/icon-192.png",
      tag: "hq-" + type,
      dir: "rtl",
      lang: "ar",
      data: { type: type }
    })
  );
});

self.addEventListener("notificationclick", function (event) {
  event.notification.close();
  var target = new URL("./", self.registration.scope).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true })
      .then(function (clients) {
        for (var i = 0; i < clients.length; i++) {
          var client = clients[i];
          if (client.url.indexOf(self.registration.scope) === 0 && "focus" in client) {
            return client.focus();
          }
        }
        if (self.clients.openWindow) return self.clients.openWindow(target);
        return null;
      })
  );
});
