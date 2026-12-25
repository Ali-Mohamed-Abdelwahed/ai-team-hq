// واجهة مقر فريق AI — شات جماعي عام هو القلب، والمشاريع غرف داخله.
// تتعامل مع HQStore فقط (محلي الآن، Supabase لاحقًا).
// صدق التوصيل: لا رسالة تُدّعى مرسلة لمن لم يتصل فعليًا؛ رسائل النظام
// تقول حالة التوجيه كما هي (في الانتظار / حزمة جاهزة / وصلت لـ Muse).
(function () {
  "use strict";

  var store = window.HQStore;
  var auth = window.HQAuth || { mode: "local", client: null, configError: "" };
  var enteredUserId = null;
  var appStarted = false;
  var recoveryMode = false;
  var recoverySessionReady = false;
  var pendingLoginSuccess = "";
  var shownLoginSuccess = "";
  // حالة البث اللحظي لرسائل المقر (Supabase Realtime + فحص احتياطي)
  var liveStarted = false;
  var liveSubscribed = false;
  var liveCleanups = [];
  var livePollTimer = null;
  var livePollInFlight = false;
  // حالة قائمة المنشن فوق صندوق الكتابة
  var mentionMenu = { open: false, items: [], active: 0, start: 0, end: 0, query: "" };
  // رفع Ali اليدوي fallback فقط بعد 3 فشل Muse موثقة؛ الافتراضي
  // أن Muse يلتقط/يرفع بنفسه. الملفات هنا أصلية بلا تصغير،
  // والمعاينة وحدها مصغرة للعرض ولا تغيّر البايتات المرفوعة.
  var visualSelections = [];
  // مرفقات شات عامة من زر 📎: صور/فيديو/ملفات حتى 3 وإجمالي
  // 25MB، أصول بلا تصغير إلى bucket خاص. منفصلة عن fallback
  // مهام Muse حتى لا يختلط مصدر ali_chat بسجل 3 فشل المهام.
  var chatSelections = [];
  var attachmentSignedCache = {};
  // اختيار مستلمي الرسالة الجاية حالة محلية في الواجهة وحدها، منفصلة
  // تمامًا عن seat.enabled في قاعدة البيانات. enabled تعني العضو
  // مفعّل/موقوف في بطاقته، ولا تعني أنه مختار لهذه الرسالة؛ الخلط
  // بينهما جعل Muse يظهر «مش هيرد» وهو متصل والمنشن وصله فعلًا.
  var selectedSeatIds = null;
  var knownSeatIds = {};
  // بحث Ctrl+K: جسم رسائل أحدث 2000 رسالة من كل الغرف يُجلب عند أول
  // فتح عبر نفس جلسة Supabase وRLS (store.listSearchMessages)،
  // ويُخزن مؤقتًا دقيقة واحدة. التطبيع والمطابقة في search.js.
  var SEARCH_LIMIT = 2000;
  var searchCorpus = null;
  var searchLoadedAt = 0;
  var searchLoadPromise = null;
  var searchDebounce = null;
  var searchHighlightId = "";
  var searchHighlightTimer = null;
  var artifactViewerState = null;
  var artifactViewerOpener = null;
  var artifactRegistryLoads = {};
  var TASK_STATUSES = window.HQ_TASK_STATUSES;
  var METHODS = window.HQ_METHODS || {};
  var state = {
    seats: [], projects: [], messages: [], deliveries: [], tasks: [], responses: [], activity: [],
    discussions: [], discussionReplies: [], roomMemory: [], taskApprovalsAvailable: true,
    taskEvidence: [], taskEvidenceAvailable: true, taskEvidenceError: "",
    taskProposals: [], taskProposalsAvailable: true, taskProposalsError: "",
    taskProposalEvidence: [], taskProposalEvidenceAvailable: true,
    taskProposalEvidenceError: "",
    suggestionRequests: [], suggestionRequestsAvailable: true,
    suggestionRequestsError: "",
    artifactRegistryByRoom: {},
    roomId: "general", tab: null,
    taskStatusFilter: "الكل", taskRoomFilter: "general", taskSeatFilter: "الكل",
    responseRoomFilter: "الكل", logRoomFilter: "الكل"
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function seatById(id) { return state.seats.filter(function (s) { return s.id === id; })[0] || null; }
  // قرار إداري 2026-12-25: الفريق النشط خمسة فقط. seatById يبقى
  // للسجل التاريخي والنسب القديم فقط؛ كل اختيار/منشن/إسناد جديد
  // يمر activeSeats/selectableSeats ولا يعرض المتقاعدين أبدًا.
  var ACTIVE_SEAT_IDS = ["muse", "gemini", "instinct", "instinct-2", "antigravity"];
  var RETIRED_SEAT_IDS = ["chatgpt", "claude"];
  function isActiveSeatId(id) { return ACTIVE_SEAT_IDS.indexOf(id) !== -1; }
  function isRetiredSeatId(id) { return RETIRED_SEAT_IDS.indexOf(id) !== -1; }
  function activeSeats() {
    return ACTIVE_SEAT_IDS.map(seatById).filter(Boolean);
  }
  function selectableSeats() {
    return activeSeats().filter(function (seat) {
      return seat.enabled !== false || seat.id === "muse";
    });
  }
  function roomById(id) { return state.projects.filter(function (p) { return p.id === id; })[0] || null; }
  function taskById(id) { return state.tasks.filter(function (t) { return t.id === id; })[0] || null; }
  function currentRoom() { return roomById(state.roomId) || state.projects[0] || null; }
  function fmtDate(iso) {
    try {
      return new Intl.DateTimeFormat("ar-EG", { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
    } catch (e) { return iso || ""; }
  }
  function fmtTime(iso) {
    try {
      return new Intl.DateTimeFormat("ar-EG", { hour: "numeric", minute: "2-digit" }).format(new Date(iso));
    } catch (e) { return ""; }
  }
  function initial(name) {
    var clean = String(name || "?").trim();
    var digit = clean.match(/[0-9٠-٩]$/);
    // Instinct ١ وInstinct ٢ يظهران I١ وI٢ بدل حرف I واحد ملتبس.
    return clean.charAt(0).toUpperCase() + (digit ? digit[0] : "");
  }
  function seatLabel(seat) {
    // عزل اتجاهي صريح: المقبض اللاتيني داخل نص عربي/RTL يظهر
    // @instinct1 لا instinct1@، حتى في option والحزم النصية.
    return seat ? seat.name + (seat.handle ? " (\u2066@" + seat.handle + "\u2069)" : "") : "";
  }
  function seatLabelHtml(seat) {
    if (!seat) return "";
    return esc(seat.name) + (seat.handle
      ? ' (<bdi class="handle-ltr" dir="ltr">@' + esc(seat.handle) + "</bdi>)"
      : "");
  }
  function shortConnectionLabel(seat) {
    if (!seat) return "غير متصل";
    if (seat.connection === "connected") return "متصل";
    if (seat.connection === "browser") return "غير متصل بعد";
    return "غير متصل";
  }
  function methodLabel(seat) { return METHODS[seat.method] || seat.method || ""; }


  // ---------- الدخول والجلسة ----------
  function showAppError(err) {
    var raw = String((err && err.message) || err || "خطأ غير معروف");
    var box = $("appError");
    box.textContent = "حصلت مشكلة: " + raw;
    box.hidden = false;
  }
  function clearAppError() {
    $("appError").hidden = true;
    $("appError").textContent = "";
  }
  window.addEventListener("unhandledrejection", function (e) {
    showAppError(e.reason);
  });

  function arabicAuthError(err) {
    var raw = String((err && err.message) || err || "");
    var low = raw.toLowerCase();
    if (low.indexOf("invalid login credentials") !== -1 ||
        low.indexOf("invalid email or password") !== -1 ||
        low.indexOf("user not found") !== -1) {
      return "البريد الإلكتروني أو كلمة المرور غير صحيحة. تأكد منهما وحاول مرة أخرى.";
    }
    if (low.indexOf("email not confirmed") !== -1) {
      return "هذا البريد غير مؤكد بعد في Supabase. أكّد المستخدم من لوحة Supabase ثم حاول مرة أخرى.";
    }
    if (low.indexOf("too many requests") !== -1 || low.indexOf("rate limit") !== -1) {
      return "محاولات كثيرة في وقت قصير. انتظر قليلًا ثم حاول مرة أخرى.";
    }
    if (low.indexOf("failed to fetch") !== -1 || low.indexOf("network") !== -1 ||
        low.indexOf("load failed") !== -1) {
      return "تعذر الاتصال بخادم Supabase. تحقق من الإنترنت ومن رابط المشروع في config.js ثم حاول مرة أخرى.";
    }
    if (low.indexOf("password should be at least") !== -1 ||
        low.indexOf("weak password") !== -1 ||
        low.indexOf("password is too weak") !== -1 ||
        low.indexOf("password_too_short") !== -1) {
      return "كلمة السر ضعيفة أو قصيرة على متطلبات Supabase. اختر كلمة سر أطول، 8 حروف على الأقل، وحاول مرة أخرى.";
    }
    if (low.indexOf("same password") !== -1 ||
        low.indexOf("different from the old") !== -1 ||
        low.indexOf("same_password") !== -1) {
      return "كلمة السر الجديدة لازم تكون مختلفة عن كلمة السر الحالية. اختر واحدة تانية وحاول مرة أخرى.";
    }
    if (low.indexOf("otp_expired") !== -1 || low.indexOf("otp expired") !== -1 ||
        low.indexOf("token has expired") !== -1 || low.indexOf("jwt expired") !== -1 ||
        low.indexOf("session missing") !== -1 || low.indexOf("auth session missing") !== -1 ||
        low.indexOf("refresh token") !== -1 || low.indexOf("invalid token") !== -1) {
      return "جلسة الاستعادة انتهت أو اللينك غير صالح. اطلب إيميل استعادة جديد من لوحة Supabase وافتح أحدث لينك يوصلك.";
    }
    if (low.indexOf("signups not allowed") !== -1 || low.indexOf("signup") !== -1) {
      return "إنشاء حسابات جديدة معطّل عمدًا. الدخول بحساب Ali المنشأ يدويًا في Supabase فقط.";
    }
    return "تعذر تسجيل الدخول: " + raw;
  }

  // شاشة الفتح الصريحة في index.html: ظاهرة ما دام auth-locked،
  // وتختفي أول ما تظهر شاشة حقيقية (دخول/استعادة/تطبيق/محلي).
  function hideBootScreen() {
    var boot = $("bootScreen");
    if (boot) boot.hidden = true;
  }
  function showBootFallback(message) {
    var boot = $("bootScreen");
    if (!boot) return;
    var text = $("bootText");
    if (text && message) text.textContent = message;
    var btn = $("bootReloadBtn");
    if (btn) btn.hidden = false;
    var hint = $("bootHint");
    if (hint) hint.hidden = false;
    boot.hidden = false;
  }

  function showLoginError(message) {
    var box = $("loginError");
    box.textContent = message || "";
    box.hidden = !message;
  }

  function showLoginSuccess(message) {
    var box = $("loginSuccess");
    box.textContent = message || "";
    box.hidden = !message;
  }

  // كشف رجوع لينك الاستعادة من إيميل Supabase قبل أي تحميل لبيانات المقر.
  // الشكل المعتاد: #access_token=...&refresh_token=...&type=recovery
  // واللينك المنتهي يرجع بـ error_code=otp_expired من غير type أحيانًا.
  // لا تُقرأ التوكنات ولا تُسجَّل هنا؛ supabase-js وحده يحوّلها لجلسة،
  // وكل ما نفعله هو إظهار شاشة تعيين كلمة سر جديدة بدل فتح التطبيق.
  function parseAuthRedirect() {
    var params = {};
    function collect(text) {
      String(text || "").replace(/^[#?]/, "").split("&").forEach(function (pair) {
        if (!pair) return;
        var eq = pair.indexOf("=");
        var key = eq === -1 ? pair : pair.slice(0, eq);
        var value = eq === -1 ? "" : pair.slice(eq + 1);
        try {
          params[decodeURIComponent(key)] = decodeURIComponent(value.replace(/\+/g, " "));
        } catch (e) {
          params[key] = value;
        }
      });
    }
    collect(window.location.search);
    collect(window.location.hash);
    var errorText = ((params.error_code || "") + " " + (params.error || "") + " " +
      (params.error_description || "")).toLowerCase();
    return {
      isRecovery: params.type === "recovery",
      isExpiredError: !!params.error &&
        (errorText.indexOf("otp_expired") !== -1 ||
         errorText.indexOf("expired") !== -1 ||
         errorText.indexOf("invalid") !== -1)
    };
  }
  var authRedirect = parseAuthRedirect();
  if (auth.mode === "supabase" && (authRedirect.isRecovery || authRedirect.isExpiredError)) {
    recoveryMode = true;
  }

  function cleanAuthUrl() {
    try {
      window.history.replaceState(null, document.title, window.location.pathname);
    } catch (e) { /* تنظيف الرابط تحسين أمان، لا يعطّل الاستعادة إن فشل */ }
  }

  function clearPasswordFields() {
    ["loginPassword", "recoveryPassword", "recoveryPasswordConfirm",
     "changePasswordNew", "changePasswordConfirm"].forEach(function (id) {
      var field = $(id);
      if (field) {
        field.value = "";
        field.type = "password";
      }
    });
    document.querySelectorAll("[data-toggle-password]").forEach(function (btn) {
      btn.textContent = "إظهار";
      btn.setAttribute("aria-pressed", "false");
    });
  }

  function validateNewPassword(password, confirm) {
    if (!password) return "اكتب كلمة السر الجديدة.";
    if (password.length < 8) return "كلمة السر قصيرة: 8 حروف على الأقل.";
    if (!confirm) return "اكتب تأكيد كلمة السر الجديدة.";
    if (password !== confirm) return "كلمتا السر مش متطابقتين. اكتبهما زي بعض بالضبط وحاول مرة أخرى.";
    return "";
  }

  function showRecoveryError(message) {
    var box = $("recoveryError");
    box.textContent = message || "";
    box.hidden = !message;
  }

  function showRecoveryLoading() {
    hideBootScreen();
    document.documentElement.classList.add("auth-locked");
    $("loginScreen").hidden = true;
    $("recoveryScreen").hidden = false;
    $("recoveryLoading").hidden = false;
    $("recoveryForm").hidden = true;
    $("recoveryExpired").hidden = true;
    $("userEmail").hidden = true;
    $("changePasswordBtn").hidden = true;
    $("logoutBtn").hidden = true;
  }

  function showRecoveryForm() {
    hideBootScreen();
    recoveryMode = true;
    recoverySessionReady = true;
    document.documentElement.classList.add("auth-locked");
    $("loginScreen").hidden = true;
    $("recoveryScreen").hidden = false;
    $("recoveryLoading").hidden = true;
    $("recoveryForm").hidden = false;
    $("recoveryExpired").hidden = true;
    $("userEmail").hidden = true;
    $("changePasswordBtn").hidden = true;
    $("logoutBtn").hidden = true;
    showRecoveryError("");
    clearSensitiveState();
    $("recoveryPassword").focus();
  }

  function showRecoveryExpired() {
    hideBootScreen();
    recoveryMode = true;
    recoverySessionReady = false;
    document.documentElement.classList.add("auth-locked");
    $("loginScreen").hidden = true;
    $("recoveryScreen").hidden = false;
    $("recoveryLoading").hidden = true;
    $("recoveryForm").hidden = true;
    $("recoveryExpired").hidden = false;
    $("userEmail").hidden = true;
    $("changePasswordBtn").hidden = true;
    $("logoutBtn").hidden = true;
    clearPasswordFields();
    cleanAuthUrl();
  }

  function clearSensitiveState() {
    stopLiveMessages();
    closeMentionMenu();
    state.seats = []; state.projects = []; state.messages = []; state.deliveries = [];
    state.tasks = []; state.responses = []; state.activity = [];
    state.discussions = []; state.discussionReplies = []; state.roomMemory = [];
    state.artifactRegistryByRoom = {};
    artifactRegistryLoads = {};
    state.roomId = "general"; state.tab = null;
    ["team", "tasks", "memory", "responses", "log"].forEach(function (name) {
      $("tab-" + name).hidden = true;
    });
    document.querySelectorAll(".support-tabs [data-tab]").forEach(function (b) {
      b.setAttribute("aria-selected", "false");
    });
    $("composerText").value = "";
    $("messagePacketBox").hidden = true;
    var dlg = $("agentDialog");
    if (dlg.open && typeof dlg.close === "function") dlg.close();
    var discDlg = $("discussionDialog");
    if (discDlg && discDlg.open && typeof discDlg.close === "function") discDlg.close();
    var pwDlg = $("changePasswordDialog");
    if (pwDlg && pwDlg.open && typeof pwDlg.close === "function") pwDlg.close();
    renderAll(false);
  }

  function showLogin(message, successMessage) {
    hideBootScreen();
    stopLiveMessages();
    enteredUserId = null;
    appStarted = false;
    document.documentElement.classList.add("auth-locked");
    $("loginScreen").hidden = false;
    $("recoveryScreen").hidden = true;
    $("loginLoading").hidden = true;
    $("loginForm").hidden = false;
    clearPasswordFields();
    $("userEmail").hidden = true;
    $("changePasswordBtn").hidden = true;
    $("logoutBtn").hidden = true;
    clearSensitiveState();
    showLoginError(message || "");
    shownLoginSuccess = successMessage || "";
    showLoginSuccess(shownLoginSuccess);
  }

  function enterApp(user) {
    // جلسة الاستعادة لا تفتح بيانات المقر: تعيين كلمة سر جديدة أولًا.
    if (recoveryMode) {
      if (recoverySessionReady) showRecoveryForm();
      else showRecoveryLoading();
      return;
    }
    hideBootScreen();
    document.documentElement.classList.remove("auth-locked");
    $("loginScreen").hidden = true;
    $("recoveryScreen").hidden = true;
    showLoginError("");
    shownLoginSuccess = "";
    showLoginSuccess("");
    clearPasswordFields();
    var badge = $("modeBadge");
    badge.textContent = "متصل بـ Supabase";
    badge.classList.add("is-supabase");
    badge.hidden = false;
    $("userEmail").textContent = (user && user.email) || "";
    $("userEmail").hidden = !(user && user.email);
    $("changePasswordBtn").hidden = false;
    $("logoutBtn").hidden = false;
    $("dangerZone").hidden = true;
    $("footerNote").textContent =
      "مقر فريق AI · ويب منفصل يملكه Ali · البيانات خاصة في Supabase خلف تسجيل الدخول وRLS";
    if (!appStarted || enteredUserId !== (user && user.id)) {
      enteredUserId = user && user.id;
      appStarted = true;
      refresh(true).then(function () {
        if (enteredUserId === (user && user.id) && !recoveryMode) startLiveMessages();
      });
    }
  }

  function initAuth() {
    // علم للـwatchdog المستقل في index.html: التهيئة بدأت فعلًا،
    // فلا رسالة تعليق فوق شاشة حقيقية.
    window.__HQ_BOOTED = true;
    if (auth.mode === "local") {
      hideBootScreen();
      document.documentElement.classList.remove("auth-locked", "supabase-mode");
      $("loginScreen").hidden = true;
      $("recoveryScreen").hidden = true;
      var badge = $("modeBadge");
      badge.textContent = "وضع محلي تجريبي";
      badge.classList.remove("is-supabase");
      badge.hidden = false;
      $("userEmail").hidden = true;
      $("changePasswordBtn").hidden = true;
      $("logoutBtn").hidden = true;
      $("dangerZone").hidden = false;
      $("footerNote").textContent =
        "مقر فريق AI · ويب منفصل يملكه Ali · وضع محلي تجريبي: البيانات في هذا المتصفح فقط";
      refresh(true);
      return;
    }
    if (auth.mode === "misconfigured" || !auth.client) {
      hideBootScreen();
      document.documentElement.classList.add("auth-locked");
      $("loginScreen").hidden = false;
      $("recoveryScreen").hidden = true;
      $("loginLoading").hidden = true;
      $("loginForm").hidden = true;
      showLoginError(auth.configError ||
        "إعداد Supabase غير مكتمل، فلن تُعرض أي بيانات.");
      return;
    }
    // وضع Supabase: التطبيق مقفل ولا تُطلب أي بيانات قبل ثبوت الجلسة.
    // لينك الاستعادة يسبق كل شيء: شاشة كلمة سر جديدة، لا فتح للتطبيق.
    document.documentElement.classList.add("auth-locked");
    hideBootScreen();
    $("dangerZone").hidden = true;
    if (recoveryMode) {
      if (authRedirect.isExpiredError) showRecoveryExpired();
      else showRecoveryLoading();
    } else {
      $("loginScreen").hidden = false;
      $("recoveryScreen").hidden = true;
      $("loginLoading").hidden = false;
      $("loginForm").hidden = true;
      showLoginError("");
      showLoginSuccess("");
    }
    auth.client.auth.onAuthStateChange(function (event, session) {
      if (event === "PASSWORD_RECOVERY") {
        recoveryMode = true;
        if (session && session.user) showRecoveryForm();
        else showRecoveryExpired();
        return;
      }
      if (recoveryMode) {
        // جلسة الاستعادة (INITIAL_SESSION/SIGNED_IN) لا تفتح المقر.
        if (session && session.user && !authRedirect.isExpiredError) {
          showRecoveryForm();
        }
        return;
      }
      if (session && session.user) {
        enterApp(session.user);
      } else if (event === "SIGNED_OUT") {
        // حدث الخروج قد يصل بعد عرض رسالة نجاح الاستعادة: لا يكتب فوقها.
        if (!pendingLoginSuccess && shownLoginSuccess &&
            !$("loginScreen").hidden) {
          return;
        }
        var success = pendingLoginSuccess ||
          "تم تسجيل الخروج. سجّل الدخول مرة أخرى لعرض بيانات المقر.";
        pendingLoginSuccess = "";
        showLogin("", success);
      }
    });
    // مهلة تحقق الجلسة: لو getSession علّق (قفل جلسة/تجديد توكن/
    // شبكة) لا فراغ ولا طلب كلمة سر؛ شاشة فتح صريحة بزر تحديث،
    // والوعد الأصلي شغال — لو رجع بعدها enterApp/showLogin يخفيها.
    // لا مسح جلسة ولا تخزين من هنا.
    var sessionSettled = false;
    window.setTimeout(function () {
      if (sessionSettled || enteredUserId || appStarted || recoveryMode) return;
      if (!document.documentElement.classList.contains("auth-locked")) return;
      $("loginScreen").hidden = true;
      showBootFallback(
        "التحقق من جلستك طول عن المعتاد — غالبًا تجديد جلسة أو اتصال علّق. " +
        "جلستك محفوظة ومش هنطلب كلمة السر من جديد لمجرد التأخير؛ استنى لحظات " +
        "أو حدّث الصفحة، ولو ظهرت شاشة الدخول بعد التحديث سجّل دخولك عادي.");
    }, 12000);
    auth.client.auth.getSession().then(function (res) {
      sessionSettled = true;
      if (res.error) throw res.error;
      var session = res.data && res.data.session;
      if (recoveryMode) {
        if (authRedirect.isExpiredError) {
          showRecoveryExpired();
        } else if (session && session.user) {
          showRecoveryForm();
        } else {
          // لينك recovery بلا جلسة صالحة: منتهي أو مستخدم من قبل.
          showRecoveryExpired();
        }
        return;
      }
      if (session && session.user) {
        enterApp(session.user);
      } else {
        showLogin("");
      }
    }).catch(function (err) {
      sessionSettled = true;
      if (recoveryMode) showRecoveryExpired();
      else showLogin(arabicAuthError(err));
    });
  }

  // ---------- المنشن والمستلمون ----------
  // تطبيع للمقارنة فقط: أرقام عربية/مشرقية، همزات، ة/ه، ى/ي، تشكيل،
  // ومسافات/شرطات. هكذا @instinct١ و@انستنكت١ و@Instinct1 كلها تصل
  // للحساب الصحيح، و@ميوس تصل لـ Muse. منشن المتقاعدين يُرفض صراحة.
  function normalizeMention(value) {
    return String(value || "").toLowerCase()
      .replace(/[٠-٩]/g, function (d) { return String("٠١٢٣٤٥٦٧٨٩".indexOf(d)); })
      .replace(/[۰-۹]/g, function (d) { return String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)); })
      .replace(/[\u064b-\u0652\u0670\u0640]/g, "")
      .replace(/[إأآٱ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي")
      .replace(/ؤ/g, "و").replace(/ئ/g, "ي")
      .replace(/[\s_-]+/g, "");
  }
  var MENTION_ALIASES = {
    muse: ["ميوس", "موس", "الرئيس"],
    gemini: ["جيميني", "جمناي", "جيميناي"],
    instinct: ["انستنكت", "انستينكت", "انستنكت١", "انستنكت1", "حسابانستنكت١"],
    "instinct-2": ["انستنكت٢", "انستنكت2", "انستينكت٢", "حسابانستنكت٢"],
    antigravity: ["انتيجرافيتي", "انتيغرافيتي", "انتيجرافتي"]
  };
  var RETIRED_MENTION_KEYS = [
    "chatgpt", "claude", "شات", "تشات", "شاتجيبيتي", "تشاتجيبيتي",
    "كلود", "كلاود"
  ].map(normalizeMention);
  function seatMentionKeys(seat) {
    if (!isActiveSeatId(seat && seat.id)) return [];
    var keys = [seat.handle || "", seat.name || ""]
      .concat(MENTION_ALIASES[seat.id] || []);
    return keys.map(normalizeMention).filter(Boolean);
  }
  function parseMentions(text) {
    var tokens = [];
    var re = /@([^\s@،,.!?؟:;()[\]{}"']+)/g;
    var m;
    while ((m = re.exec(text || "")) !== null) tokens.push(m[1]);
    var all = tokens.some(function (t) {
      return ["all", "الكل", "الجميع", "everyone"].indexOf(normalizeMention(t)) !== -1;
    });
    var mentioned = [];
    var retiredTokens = [];
    tokens.forEach(function (t) {
      var key = normalizeMention(t);
      if (!key || key === "all" || key === "الكل" || key === "الجميع" || key === "everyone") return;
      if (RETIRED_MENTION_KEYS.indexOf(key) !== -1) {
        retiredTokens.push(t);
        return;
      }
      var seat = selectableSeats().filter(function (s) {
        return seatMentionKeys(s).indexOf(key) !== -1;
      })[0];
      if (seat && mentioned.indexOf(seat) === -1) mentioned.push(seat);
    });
    return { tokens: tokens, all: all, mentioned: mentioned,
      retiredTokens: retiredTokens };
  }
  function ensureSelection() {
    if (!activeSeats().length) {
      if (selectedSeatIds === null) selectedSeatIds = [];
      return;
    }
    if (selectedSeatIds === null) {
      // التهيئة مرة واحدة من الأعضاء المفعّلين، وMuse الرئيس داخل
      // دائمًا في البداية حتى لو enabled=false عنده، لأن طريقه
      // موصول؛ وAli يقدر يلغي اختياره محليًا بعدها من الشيباية.
      selectedSeatIds = selectableSeats().map(function (s) { return s.id; });
      activeSeats().forEach(function (s) { knownSeatIds[s.id] = true; });
      return;
    }
    var present = {};
    selectableSeats().forEach(function (s) { present[s.id] = true; });
    selectedSeatIds = selectedSeatIds.filter(function (id) { return present[id]; });
    // عضو جديد ظهر بعد التهيئة: يدخل الاختيار إن كان مفعّلًا، دون
    // إعادة إدخال من ألغى Ali اختياره بيده من قبل.
    selectableSeats().forEach(function (s) {
      if (!knownSeatIds[s.id]) {
        knownSeatIds[s.id] = true;
        if (selectedSeatIds.indexOf(s.id) === -1) {
          selectedSeatIds.push(s.id);
        }
      }
    });
  }
  function computeRecipients(text) {
    ensureSelection();
    var parsed = parseMentions(text);
    var recipients;
    var source;
    if (parsed.retiredTokens && parsed.retiredTokens.length) {
      recipients = [];
      source = "retired_mention";
    } else if (parsed.all) {
      recipients = selectableSeats();
      source = "all";
    } else if (parsed.mentioned.length) {
      recipients = parsed.mentioned;
      source = "mention";
    } else {
      recipients = selectableSeats().filter(function (s) {
        return selectedSeatIds.indexOf(s.id) !== -1;
      });
      source = "selection";
    }
    return { recipients: recipients, parsed: parsed, source: source };
  }
  function chipLabel(seat, isEffective) {
    if (!isEffective) return "مش مختار";
    // «هيرد» وعد، فلا تُقال إلا لمن طريقه موصول فعليًا. المختار
    // غير الموصول يبقى «مختار» وحالة توصيله مكتوبة تحت اسمه.
    return seat.connection === "connected" ? "هيرد" : "مختار";
  }
  function renderRecipientsPreview() {
    var text = $("composerText").value;
    var info = computeRecipients(text);
    // الشيبايات تعكس المستلمين الفعليين لنص الرسالة الحالي، فكتابة
    // @Muse تفعّله فورًا حتى لو اختيار الشرائح المحلي مستبعده.
    renderChips(info);
    var names = info.recipients.map(function (s) { return s.name; });
    var how = info.source === "all" ? " (بمنشن @all — كل الأعضاء)"
      : info.source === "mention" ? " (بالمنشن)"
      : " (اختيارك من الشرائح فوق)";
    var hasUnconnected = info.recipients.some(function (s) {
      return s.connection !== "connected";
    });
    if (info.source === "retired_mention") {
      $("recipientsPreview").innerHTML =
        "المنشن ده لعضو خارج الفريق النشط بقرار إداري، فمش هيتبعت شيء. " +
        "الفريق النشط خمسة: Muse وGemini وInstinct ١ وInstinct ٢ وAntigravity. امسح المنشن أو اختر واحدًا منهم.";
      return info;
    }
    $("recipientsPreview").innerHTML = names.length
      ? "رسالتك هتوصل لـ: <b>" + esc(names.join("، ")) + "</b>" + esc(how) +
        (hasUnconnected
          ? " — تنبيه: غير الموصولين لن يصلهم تنبيه بعد."
          : "")
      : "مفيش حد مختار لرسالتك الجاية. اختار عضوًا من الشرائح فوق أو اعمل منشن @اسم العضو.";
    return info;
  }

  // ---------- قائمة المنشن المنسدلة ----------
  // كتابة @ عند المؤشر تفتح قائمة فوق صندوق الكتابة: @all وكل عضو
  // بصورته الملونة واسمه ومنشنه وحالة توصيله الصادقة. الترشيح يعمل
  // أثناء الكتابة بالعربي أو اللاتيني، والاختيار باللمس/الفأرة أو
  // الأسهم ثم Enter/Tab، وEsc يغلق. الإدراج يستبدل الجزء المكتوب
  // بـ @handle ومسافة ويبقي التركيز والمؤشر في مكانهما الصحيح،
  // فيمكن منشن أكثر من عضو في رسالة واحدة ومعاينة المستلمين تتحدث.
  function mentionOptions(query) {
    var q = normalizeMention(query);
    var options = [{
      kind: "all", handle: "all", name: "الكل", initialText: "@",
      color: "#7c3aed", status: "الفريق النشط الخمسة",
      keys: ["all", "الكل", "الجميع", "everyone"].map(normalizeMention)
    }].concat(selectableSeats().map(function (seat) {
      return {
        kind: "seat", seat: seat, handle: seat.handle || seat.name,
        name: seat.name, initialText: initial(seat.name), color: seat.color,
        status: seat.connectionLabel || "", keys: seatMentionKeys(seat)
      };
    }));
    if (!q) return options;
    return options.map(function (option) {
      var score = -1;
      option.keys.forEach(function (key) {
        if (key === q) score = Math.max(score, 4);
        else if (key.indexOf(q) === 0) score = Math.max(score, 3);
        else if (key.indexOf(q) !== -1) score = Math.max(score, 2);
      });
      option.score = score;
      return option;
    }).filter(function (option) { return option.score >= 0; })
      .filter(function (option, _i, all) {
        // مطابقة البداية تتغلب على مطابقة الوسط: @in تعني Instinct
        // لا Gemini لمجرد أن اسمها يحوي «in» في وسطه.
        var hasPrefix = all.some(function (o) { return o.score >= 3; });
        return !hasPrefix || option.score >= 3;
      })
      .sort(function (a, b) { return b.score - a.score; });
  }
  function mentionTokenAtCaret() {
    var input = $("composerText");
    var caret = typeof input.selectionStart === "number" ? input.selectionStart : input.value.length;
    var before = input.value.slice(0, caret);
    var match = before.match(/(^|[\s\n(\[\{،,;؛:])@([^\s@،,.!?؟:;()[\]{}"']*)$/);
    if (!match) return null;
    var query = match[2] || "";
    if (query.length > 40) return null;
    return { query: query, start: caret - query.length - 1, end: caret };
  }
  function closeMentionMenu() {
    mentionMenu.open = false;
    mentionMenu.items = [];
    mentionMenu.active = 0;
    var menu = $("mentionMenu");
    if (menu) { menu.hidden = true; menu.innerHTML = ""; }
    var input = $("composerText");
    if (input) {
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
    }
  }
  function renderMentionMenu() {
    var menu = $("mentionMenu");
    var input = $("composerText");
    if (!mentionMenu.open) { closeMentionMenu(); return; }
    menu.hidden = false;
    input.setAttribute("aria-expanded", "true");
    if (!mentionMenu.items.length) {
      menu.innerHTML = '<p class="mention-empty">لا عضو مطابق لما كتبته. امسح حرفًا أو اختر من الشرائح فوق.</p>';
      input.removeAttribute("aria-activedescendant");
      return;
    }
    if (mentionMenu.active < 0) mentionMenu.active = mentionMenu.items.length - 1;
    if (mentionMenu.active >= mentionMenu.items.length) mentionMenu.active = 0;
    menu.innerHTML = mentionMenu.items.map(function (option, i) {
      var active = i === mentionMenu.active;
      return '<button type="button" role="option" id="mention-option-' + i + '"' +
        ' class="mention-option' + (active ? " is-active" : "") + '"' +
        ' data-mention-index="' + i + '" aria-selected="' + (active ? "true" : "false") + '">' +
        '<span class="avatar" style="background:' + esc(option.color) + '" aria-hidden="true">' +
        esc(option.initialText) + "</span>" +
        '<span class="mention-main"><span class="mention-name">' + esc(option.name) + "</span>" +
        '<span class="mention-handle" dir="ltr">@' + esc(option.handle) + "</span></span>" +
        '<span class="mention-status">' + esc(option.status) + "</span></button>";
    }).join("");
    input.setAttribute("aria-activedescendant", "mention-option-" + mentionMenu.active);
    var activeEl = menu.querySelector(".mention-option.is-active");
    if (activeEl && activeEl.scrollIntoView) activeEl.scrollIntoView({ block: "nearest" });
  }
  function updateMentionMenu() {
    var token = mentionTokenAtCaret();
    if (!token || !selectableSeats().length) { closeMentionMenu(); return; }
    var sameToken = mentionMenu.open && mentionMenu.start === token.start;
    mentionMenu.open = true;
    mentionMenu.start = token.start;
    mentionMenu.end = token.end;
    mentionMenu.query = token.query;
    mentionMenu.items = mentionOptions(token.query);
    if (!sameToken || mentionMenu.active >= mentionMenu.items.length) mentionMenu.active = 0;
    renderMentionMenu();
  }
  function selectMention(index) {
    var option = mentionMenu.items[index];
    if (!option) return;
    var input = $("composerText");
    var inserted = "@" + option.handle + " ";
    input.value = input.value.slice(0, mentionMenu.start) + inserted +
      input.value.slice(mentionMenu.end);
    var caret = mentionMenu.start + inserted.length;
    closeMentionMenu();
    input.focus();
    try { input.setSelectionRange(caret, caret); } catch (e) { /* المؤشر تحسين لا يعطّل الإدراج */ }
    renderRecipientsPreview();
  }
  function mentionMenuKeydown(e) {
    if (!mentionMenu.open || e.isComposing) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (mentionMenu.items.length) {
        mentionMenu.active += e.key === "ArrowDown" ? 1 : -1;
        renderMentionMenu();
      }
      return true;
    }
    if ((e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) && mentionMenu.items.length) {
      e.preventDefault();
      selectMention(mentionMenu.active);
      return true;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      closeMentionMenu();
      return true;
    }
    return false;
  }

  // ---------- الغرف ----------
  function openTasksIn(roomId) {
    return state.tasks.filter(function (t) { return t.roomId === roomId && t.status !== "منجزة"; }).length;
  }
  function lastActivityIn(roomId) {
    var times = state.messages.filter(function (m) { return m.roomId === roomId; })
      .map(function (m) { return m.createdAt; });
    if (!times.length) return "";
    times.sort();
    return fmtDate(times[times.length - 1]);
  }
  function renderRooms() {
    $("roomsCount").textContent = state.projects.length + " غرفة";
    $("roomsList").innerHTML = state.projects.map(function (p) {
      var open = openTasksIn(p.id);
      var last = lastActivityIn(p.id);
      return '<button type="button" class="room-btn' + (p.id === state.roomId ? " is-active" : "") +
        '" data-room="' + esc(p.id) + '" aria-label="' +
        esc(p.name + "، " + open + " مهمة مفتوحة") + '" title="' +
        esc(p.name + (p.status ? " — " + p.status : "")) + '">' +
        '<span class="room-btn-main"><span class="room-name">' + esc(p.name) + '</span>' +
        '<span class="room-count" aria-hidden="true"><span class="room-count-number">' +
        open + '</span><span class="room-count-label"> مهمة مفتوحة</span></span></span>' +
        '<span class="room-meta">' + esc(p.status || "") +
        (last ? " · آخر نشاط " + esc(last) : "") + "</span></button>";
    }).join("");
    var room = currentRoom();
    if (room) {
      $("roomTitle").textContent = room.name;
      $("roomDesc").textContent = room.description || "";
    }
    updateRoomFilesButton();
  }

  // ---------- شرائح الأعضاء وبطاقات الفريق ----------
  function dotClass(seat) {
    if (seat.connection === "connected") return "dot dot-on";
    if (seat.connection === "browser") return "dot dot-browser";
    return "dot";
  }

  function updateMemberChipsFade(box) {
    box = box || $("memberChips");
    if (!box) return;
    var max = Math.max(0, box.scrollWidth - box.clientWidth);
    var pos = Math.abs(box.scrollLeft);
    box.classList.toggle("fade-left", max > 1 && pos < max - 1);
    box.classList.toggle("fade-right", max > 1 && pos > 14);
  }
  function scrollMemberChipIntoView(chip, smooth) {
    var box = $("memberChips");
    if (!box || !chip) return;
    var boxRect = box.getBoundingClientRect();
    var chipRect = chip.getBoundingClientRect();
    var pad = 10;
    var delta = 0;
    if (chipRect.left < boxRect.left + pad) delta = chipRect.left - boxRect.left - pad;
    else if (chipRect.right > boxRect.right - pad) delta = chipRect.right - boxRect.right + pad;
    if (delta) box.scrollBy({ left: delta, behavior: smooth ? "smooth" : "auto" });
    window.requestAnimationFrame(function () { updateMemberChipsFade(box); });
  }
  function renderChips(info) {
    if (!info) {
      var composer = $("composerText");
      info = computeRecipients(composer ? composer.value : "");
    }
    var effective = {};
    info.recipients.forEach(function (s) { effective[s.id] = true; });
    ensureSelection();
    var chipsBox = $("memberChips");
    var previousScrollLeft = chipsBox.scrollLeft;
    var activeChip = document.activeElement && chipsBox.contains(document.activeElement)
      ? document.activeElement.getAttribute("data-chip") : null;
    chipsBox.innerHTML = selectableSeats().map(function (s) {
      var isEffective = !!effective[s.id];
      var locallySelected = selectedSeatIds.indexOf(s.id) !== -1;
      var title = info.source === "selection"
        ? "دوس لاختيار " + s.name + " لرسالتك الجاية أو إلغاء اختياره"
        : "المنشن بيحدد مستلمي الرسالة دي؛ الدوس هنا بيغيّر اختيارك الافتراضي من الشرائح" +
          " (" + s.name + " " + (locallySelected ? "مختار افتراضيًا" : "مش مختار افتراضيًا") + ")";
      return '<button type="button" class="member-chip' + (isEffective ? "" : " is-off") +
        '" data-chip="' + esc(s.id) + '" title="' + esc(title + " · " + (s.connectionLabel || shortConnectionLabel(s))) + '"' +
        ' aria-label="' + esc(s.name + "، " + (s.connectionLabel || shortConnectionLabel(s)) + "، " + chipLabel(s, isEffective)) + '"' +
        ' aria-pressed="' + (isEffective ? "true" : "false") + '">' +
        '<span class="avatar" style="background:' + esc(s.color) + '" aria-hidden="true">' + esc(initial(s.name)) + "</span>" +
        '<span class="chip-main"><span class="chip-name">' + esc(s.name) + "</span>" +
        '<span class="chip-status"><span class="' + dotClass(s) + '"></span>' + esc(shortConnectionLabel(s)) +
        ' <span class="will-reply">' + chipLabel(s, isEffective) + "</span></span></span>" +
        "</button>";
    }).join("");
    chipsBox.scrollLeft = previousScrollLeft;
    updateMemberChipsFade(chipsBox);
    if (activeChip) {
      var restored = chipsBox.querySelector('[data-chip="' + activeChip + '"]');
      if (restored) {
        restored.focus({ preventScroll: true });
        scrollMemberChipIntoView(restored, false);
      }
    }
  }

  function lastTaskFor(seatId) {
    var mine = state.tasks.filter(function (t) { return t.assignee === seatId; });
    return mine.length ? mine[0] : null;
  }
  function renderSeats() {
    var composer = $("composerText");
    var info = computeRecipients(composer ? composer.value : "");
    $("seatsGrid").innerHTML = activeSeats().map(function (s) {
      var chipClass = s.connection === "connected" ? "chip chip-ok"
        : s.connection === "browser" ? "chip chip-browser" : "chip chip-wait";
      var last = lastTaskFor(s.id);
      var lastRoom = last ? roomById(last.roomId) : null;
      return '<article class="seat" style="border-color:' + esc(s.color) + '">' +
        '<div class="seat-top">' +
        '<span class="avatar" style="background:' + esc(s.color) + '" aria-hidden="true">' + esc(initial(s.name)) + "</span>" +
        "<div><h3>" + esc(s.name) + '</h3><p class="dept" style="color:' + esc(s.color) + '">' +
        esc(s.department || methodLabel(s)) + "</p></div>" +
        '<div class="seat-head-actions">' +
        '<span class="will-reply" style="' + (s.enabled ? "background:" + esc(s.color) + ";color:#fff" : "background:var(--panel-2);color:var(--muted)") + '">' +
        (s.enabled ? "مفعّل" : "موقوف") + "</span>" +
        '<button type="button" class="btn btn-ghost-light btn-small" data-edit-agent="' + esc(s.id) + '">عدّل</button>' +
        "</div></div>" +
        '<p class="role">' + esc(s.role) + "</p>" +
        '<p><span class="' + chipClass + '">' + esc(s.connectionLabel) + "</span> " +
        '<span class="hint">طريقة التوصيل: ' + esc(methodLabel(s)) +
        (s.contact ? " · " + esc(s.contact) : "") + ' · منشن: <bdi class="handle-ltr" dir="ltr">@' + esc(s.handle || s.name) + "</bdi></span></p>" +
        (s.note ? '<p class="note">' + esc(s.note) + "</p>" : "") +
        '<p class="last-task">آخر مهمة: <b>' +
        (last ? esc(last.title) + " (" + esc(last.status) + (lastRoom ? " · " + esc(lastRoom.name) : "") + ")"
              : "لا مهمة مسندة بعد") + "</b></p>" +
        "</article>";
    }).join("");
    var head = document.querySelector("#tab-team .section-head p");
    if (head) {
      var how = info.source === "all" ? "بمنشن @all"
        : info.source === "mention" ? "بالمنشن في رسالتك الحالية"
        : "باختيارك من الشرائح";
      head.textContent = "اكتب مرة واحدة وكل عضو في الفريق يرد عليك من تخصصه. " +
        "المختارين لرسالتك الجاية دلوقتي " + info.recipients.length +
        " من " + activeSeats().length + " (" + how + "). " +
        "«هيرد» للموصول فعليًا بس؛ المختار غير الموصول لن يصله تنبيه بعد. " +
        "شارة البطاقة «مفعّل/موقوف» حالة العضو نفسه، لا اختيار الرسالة.";
    }
  }

  function renderStats() {
    var pending = state.responses.filter(function (r) { return r.status === "جديد" || r.status === "قيد المراجعة"; }).length;
    var open = state.tasks.filter(function (t) { return t.status !== "منجزة"; }).length;
    var connected = activeSeats().filter(function (s) { return s.connection === "connected"; }).length;
    $("stats").innerHTML =
      stat(state.projects.length, "غرفة مشروع") +
      stat(open, "مهمة مفتوحة في كل الغرف") +
      stat(pending, "رد بانتظار اعتماد Ali") +
      stat(connected + " / " + activeSeats().length, "عضو نشط متصل فعليًا الآن");
    function stat(n, label) {
      return '<div class="stat"><b>' + esc(n) + "</b><span>" + esc(label) + "</span></div>";
    }
    var badge = $("pendingBadge");
    badge.hidden = pending === 0;
    badge.textContent = pending;
  }

  // ---------- جلسات النقاش والنقد المتبادل ----------
  // الفريق يتكلم مع بعض عبر جولات موثقة يديرها Muse الرئيس، لا محادثة
  // حرة غير مراقبة: استقلال أولًا، ثم نقد، ثم تعديل، ثم تركيب واعتماد.
  var ROUND_META = {
    1: { name: "اقتراحات مستقلة", short: "١ · اقتراح مستقل",
      desc: "كل مشارك يقترح وحده دون رؤية اقتراحات غيره، حتى لا يتأثر الجميع بأول رأي." },
    2: { name: "نقد متبادل", short: "٢ · نقد متبادل",
      desc: "كل مشارك ينقد اقتراحات الآخرين: أقوى نقطة، أخطر عيب، افتراض غير مثبت، دليل ناقص، مخاطرة، وتحسين عملي. نقد الشغل لا الشخص." },
    3: { name: "رد وتعديل", short: "٣ · رد وتعديل",
      desc: "كل صاحب اقتراح يرد على النقد الموجه له نقطة نقطة: يقبل أو يرفض بسبب، ثم يقدم نسخة معدلة." },
    4: { name: "تركيب وقرار", short: "٤ · تركيب وقرار",
      desc: "Muse الرئيس يجمع التوافق والاختلافات ومصفوفة المقارنة والتوصية مع حفظ الرأي المخالف، ثم قرار Ali." }
  };
  var DISCUSSION_STATUS = {
    active: "قيد النقاش", synthesis: "بانتظار تركيب Muse",
    awaiting_approval: "بانتظار اعتماد Ali", approved: "معتمدة من Ali",
    changes_requested: "طلب Ali تعديلًا", rejected: "رفضها Ali",
    cancelled: "ملغاة"
  };
  var DISCUSSION_CANCELLABLE = ["active", "synthesis", "awaiting_approval", "changes_requested"];
  function discussionCanCancel(session) {
    return !!session && DISCUSSION_CANCELLABLE.indexOf(session.status) !== -1;
  }
  function discussionById(id) {
    return (state.discussions || []).filter(function (d) { return d.id === id; })[0] || null;
  }
  function discussionRepliesFor(sessionId, round) {
    return (state.discussionReplies || []).filter(function (r) {
      return r.sessionId === sessionId && (!round || r.round === round);
    }).sort(function (a, b) { return String(a.createdAt).localeCompare(String(b.createdAt)); });
  }
  function discussionReplyOf(session, round, seatId) {
    return discussionRepliesFor(session.id, round).filter(function (r) {
      return r.seatId === seatId;
    })[0] || null;
  }
  function skippedInRound(session, round) {
    var entry = (session.skipped || []).filter(function (x) { return x.round === round; })[0];
    return entry ? (entry.seatIds || []) : [];
  }
  function missingInRound(session, round) {
    var skipped = skippedInRound(session, round);
    return (session.participantIds || []).filter(function (seatId) {
      return isActiveSeatId(seatId) && skipped.indexOf(seatId) === -1 &&
        !discussionReplyOf(session, round, seatId);
    });
  }
  function discussionRoleLabel(session, seatId) {
    var roles = [];
    if (session.redTeamSeatId === seatId) roles.push("محامي الشيطان / فريق أحمر");
    if (session.factCheckerSeatId === seatId) roles.push("مدقق حقائق");
    if (seatId === "muse") roles.push("الرئيس ومدير الجولات");
    return roles.join(" · ");
  }
  function discussionSeatOptions(session, selected) {
    // رد نقاش جديد لا يُنسب لمتقاعد حتى لو كان مشاركًا تاريخيًا.
    return (session.participantIds || []).filter(isActiveSeatId)
      .map(function (seatId) {
      var seat = seatById(seatId);
      if (!seat) return "";
      return '<option value="' + esc(seat.id) + '"' + (seat.id === selected ? " selected" : "") + ">" +
        esc(seatLabel(seat)) + "</option>";
    }).join("");
  }

  function buildDiscussionPacket(session, seat) {
    var room = roomById(session.roomId);
    var round = session.currentRound || 1;
    var meta = ROUND_META[round] || ROUND_META[1];
    var lines = [
      "حزمة جلسة نقاش ونقد متبادل من مقر فريق AI — غرفة «" + (room ? room.name : session.roomId) + "»",
      "الجلسة: " + session.title,
      "إلى: " + seatLabel(seat) + " (" + seat.role + ")",
      "هوية المستلم: هذا الحساب بعينه، لا أي حساب آخر بنفس الخدمة. ابدأ ردك بتعريف نفسك بهذا الاسم والمنشن حتى يُسجَّل الرد لصاحبه الصحيح.",
      "من: Muse، الرئيس ومدير الجولات، نيابة عن Ali صاحب المقر",
      "",
      "السؤال / القرار المطلوب: " + (session.question || session.title),
      session.goal ? "الهدف: " + session.goal : "",
      session.constraints ? "القيود: " + session.constraints : "",
      session.criteria ? "معايير القبول: " + session.criteria : "معايير القبول: لم تُحدد بعد — اجعل حكمك قابلًا للتحقق واذكر ما ينقص.",
      room && room.goal ? "هدف الغرفة: " + room.goal : "",
      room && room.rules ? "قواعد الغرفة: " + room.rules : "",
      "",
      "أنت الآن في الجولة " + round + " من ٤: «" + meta.name + "» — " + meta.desc
    ];
    var role = discussionRoleLabel(session, seat.id);
    if (role) lines.push("دورك الخاص في هذه الجلسة: " + role + ".");
    if (session.redTeamSeatId === seat.id && round === 2) {
      lines.push("بصفتك محامي الشيطان / الفريق الأحمر: افترض أن كل اقتراح سيفشل، وابحث عن سبب الفشل الأقوى، وأسوأ حالة واقعية، والافتراض الذي لو سقط سقط الحل كله. لا تخفف النقد مجاملة، لكن كن محددًا وعادلًا.");
    }
    if (session.factCheckerSeatId === seat.id) {
      lines.push("بصفتك مدقق حقائق: افصل الادعاءات عن الأدلة. لكل ادعاء مهم اذكر: مثبت بمصدر، أم غير مثبت، أم خطأ، وما الدليل الناقص. لا تختلق مصدرًا أو رقمًا.");
    }
    lines.push("");

    if (round === 1) {
      lines.push(
        "سياق هذه الجولة: اقتراحك مستقل تمامًا. لم تُعرض عليك اقتراحات بقية المشاركين عمدًا حتى لا تتأثر بهم، فلا تخمن ما قالوه ولا تنتظر رأيهم.",
        "",
        "صيغة الرد الإلزامية القصيرة:",
        "- اقتراحي في سطرين.",
        "- كيف يعمل خطوة خطوة.",
        "- لماذا يحقق معايير القبول، وبأي دليل أو تجربة.",
        "- أهم افتراضاتي وما لم أتحقق منه بعد (اذكر عدم يقينك صراحة).",
        "- أكبر مخاطرة في اقتراحي وكيف أخففها.",
        "- بديل واحد أرفضه ولماذا."
      );
    } else if (round === 2) {
      var others = discussionRepliesFor(session.id, 1).filter(function (r) { return r.seatId !== seat.id; });
      lines.push("اقتراحات الآخرين من الجولة ١ (انقد الشغل لا الشخص، ولا مجاملة ولا اتفاق مصطنع):");
      if (!others.length) {
        lines.push("(لا اقتراحات أخرى مسجلة بعد — إن وصلك هذا قبل اكتمالها فقل ذلك صراحة ولا تخترع اقتراحات.)");
      }
      others.forEach(function (r) {
        var author = seatById(r.seatId);
        lines.push("", "— اقتراح " + (author ? seatLabel(author) : r.seatId) + ":", r.body);
      });
      var own = discussionReplyOf(session, 1, seat.id);
      if (own) lines.push("", "اقتراحك أنت في الجولة ١ (للتذكير فقط، لا تنقده هنا إلا إن اكتشفت عيبًا):", own.body);
      lines.push(
        "",
        "صيغة الرد الإلزامية القصيرة — لكل اقتراح من اقتراحات الآخرين على حدة، باسمه:",
        "- أقوى نقطة.",
        "- أخطر عيب.",
        "- افتراض غير مثبت.",
        "- دليل ناقص يلزم قبل الاعتماد.",
        "- مخاطرة عملية إن نُفذ كما هو.",
        "- تحسين عملي واحد على الأقل يجعله أقوى.",
        "واختم بترتيبك للاقتراحات بحسب معايير القبول مع سبب واحد لكل ترتيب، واذكر أين تختلف مع الإجماع المتوقع إن وجد."
      );
    } else if (round === 3) {
      var mine = discussionReplyOf(session, 1, seat.id);
      lines.push("اقتراحك الأصلي في الجولة ١:", mine ? mine.body : "(لم يُسجل لك اقتراح في الجولة ١ — ابدأ من نقد الآخرين واذكر ذلك.)");
      var critiques = discussionRepliesFor(session.id, 2).filter(function (r) { return r.seatId !== seat.id; });
      lines.push("", "النقد الموجه لاقتراحك وللمقترحات في الجولة ٢:");
      if (!critiques.length) lines.push("(لا نقد مسجل بعد — لا تخترع نقدًا.)");
      critiques.forEach(function (r) {
        var critic = seatById(r.seatId);
        lines.push("", "— نقد " + (critic ? seatLabel(critic) : r.seatId) + ":", r.body);
      });
      lines.push(
        "",
        "صيغة الرد الإلزامية القصيرة:",
        "- ردي على كل نقطة نقد موجهة لاقتراحي: أقبل / أرفض، والسبب أو الدليل لكل نقطة.",
        "- نسختي المعدلة كاملة بعد أخذ النقد الصحيح في الحسبان.",
        "- ما تغير عن النسخة الأولى ولماذا.",
        "- ما بقي غير محسوم أو يحتاج دليلًا/تجربة، وعدم يقيني فيه.",
        "- هل ما زلت ترشح اقتراحك للفوز بمعايير القبول؟ نعم/لا ولماذا بصدق."
      );
    } else {
      [1, 2, 3].forEach(function (r) {
        lines.push("=== الجولة " + r + ": " + ROUND_META[r].name + " ===");
        var replies = discussionRepliesFor(session.id, r);
        if (!replies.length) lines.push("(لا ردود مسجلة في هذه الجولة.)");
        replies.forEach(function (reply) {
          var author = seatById(reply.seatId);
          lines.push("", "— " + (author ? seatLabel(author) : reply.seatId) + ":", reply.body);
        });
        var skipped = skippedInRound(session, r);
        if (skipped.length) {
          lines.push("", "تخطى Ali صراحة في هذه الجولة: " + skipped.map(function (id) {
            var s = seatById(id); return s ? seatLabel(s) : id;
          }).join("، ") + " — لا تنسب لهم رأيًا.");
        }
        lines.push("");
      });
      lines.push(
        "مهمتك بصفتك Muse الرئيس في الجولة ٤: التركيب لا مجرد التلخيص.",
        "صيغة الرد الإلزامية:",
        "- نقاط التوافق الحقيقية بين المشاركين.",
        "- الاختلافات المتبقية، ومن يقول ماذا، وأقوى دليل لكل طرف.",
        "- مصفوفة مقارنة قصيرة: كل اقتراح معدل مقابل كل معيار قبول (قوي/متوسط/ضعيف + سبب).",
        "- التوصية النهائية: ماذا ننفذ، بأي ترتيب، وما أول خطوة صغيرة قابلة للقياس.",
        "- الرأي المخالف المحفوظ كما هو، ومتى يصبح هو الصح.",
        "- المخاطر والدليل الناقص قبل التنفيذ، وما يحتاج قرار Ali نفسه.",
        "اختم بسطر: «بانتظار اعتماد Ali: اعتمد / عدّل / ارفض» — لا تنفيذ خارجي قبل قراره."
      );
    }

    lines.push(
      "",
      "قواعد ملزمة:",
      "1. لا ادعاء بلا دليل: ميّز المثبت من الافتراض من الرأي، واذكر عدم يقينك صراحة.",
      "2. انقد الشغل والافتراضات والأدلة، لا الأشخاص ولا النوايا. لا مجاملة ولا اتفاق مصطنع لإنهاء النقاش.",
      "3. لا تنفذ شيئًا خارجيًا ولا تنشر ولا ترسل لأحد ولا تستخدم أسرارًا أو مفاتيح أو كلمات مرور، ولا تقترح خدمة مدفوعة أو تتطلب بطاقة.",
      "4. ردك يعود إلى مقر فريق AI ويُسجَّل باسمك ومنشنك في خيط هذه الجلسة، وسيقرأه بقية المشاركين في الجولة التالية بحسب البروتوكول.",
      "5. إن نقصتك معلومة لازمة فاسأل عنها صراحة بدل تخمينها."
    );
    return lines.filter(function (line) { return line !== null && line !== undefined; }).join("\n");
  }

  function renderDiscussions() {
    var box = $("discussionsList");
    if (!box) return;
    var sessions = (state.discussions || []).filter(function (d) { return d.roomId === state.roomId; });
    if (!sessions.length) {
      box.innerHTML = '<p class="disc-empty">لا جلسات نقاش في الغرفة دي لسه. افتح جلسة بسؤال واحد، وخلي الفريق يقترح مستقلًا ثم ينقد شغل بعضه قبل ما Ali يعتمد أي حاجة.</p>';
      return;
    }
    box.innerHTML = sessions.map(function (session) {
      var round = session.currentRound || 1;
      var meta = ROUND_META[round] || ROUND_META[1];
      var participants = (session.participantIds || []).map(seatById).filter(Boolean);
      var missing = round <= 3 && session.status === "active" ? missingInRound(session, round) : [];
      var repliedCount = participants.filter(function (s) {
        return !!discussionReplyOf(session, Math.min(round, 3), s.id);
      }).length;
      var statusLabel = DISCUSSION_STATUS[session.status] || session.status;
      var isCancelled = session.status === "cancelled";
      var head = '<article class="discussion-card' + (isCancelled ? " is-cancelled" : "") +
        '" data-discussion="' + esc(session.id) + '">' +
        '<div class="discussion-top"><div class="discussion-title"><h3>' + esc(session.title) + '</h3>' +
        '<p class="discussion-question">' + esc(session.question || "") + '</p></div>' +
        '<div class="discussion-head-actions">' +
        '<span class="status-chip' + (session.status === "approved" ? " status-done" : session.status === "awaiting_approval" ? " status-approval" : isCancelled ? " status-cancelled" : "") + '">' +
        esc(statusLabel) + (isCancelled ? ' عند الجولة ' : ' · الجولة ') + esc(round) + '/٤ ' + esc(meta.name) + '</span>' +
        (discussionCanCancel(session)
          ? '<button type="button" class="btn btn-bad btn-small discussion-cancel-btn" data-disc-act="cancel-session">إلغاء الجلسة</button>'
          : "") +
        '<span class="hint discussion-cancel-error" data-disc-cancel-error role="alert" hidden></span>' +
        '</div></div>' +
        (isCancelled
          ? '<p class="discussion-cancelled-note"><b>أُلغيت الجلسة' +
            (session.cancelledAt ? ' في ' + esc(fmtDate(session.cancelledAt)) : "") +
            '.</b> توقفت الجولات القادمة، والردود الموجودة محفوظة تحت للقراءة، ولا رأي منسوب لمن لم يرد.</p>'
          : "") +
        '<ol class="round-steps">' + [1, 2, 3, 4].map(function (r) {
          var cls = r < round || session.status === "approved" ? "is-done"
            : r === round && isCancelled ? "is-cancelled"
            : r === round ? "is-current" : "";
          return '<li class="' + cls + '">' + esc(ROUND_META[r].short) + '</li>';
        }).join("") + '</ol>' +
        '<p class="discussion-meta">' + esc(meta.desc) + '</p>' +
        (session.goal ? '<p class="discussion-meta"><b>الهدف:</b> ' + esc(session.goal) + '</p>' : "") +
        (session.constraints ? '<p class="discussion-meta"><b>القيود:</b> ' + esc(session.constraints) + '</p>' : "") +
        (session.criteria ? '<p class="discussion-meta"><b>معايير القبول:</b> ' + esc(session.criteria) + '</p>' : "") +
        '<div class="discussion-participants" aria-label="المشاركون وحالة ردهم">' +
        participants.map(function (seat) {
          var replied = round <= 3 ? !!discussionReplyOf(session, round, seat.id)
            : !!discussionReplyOf(session, 3, seat.id);
          var skipped = skippedInRound(session, Math.min(round, 3)).indexOf(seat.id) !== -1;
          var role = discussionRoleLabel(session, seat.id);
          var participantState = replied ? "replied" : skipped ? "skipped"
            : isCancelled ? "cancelled"
            : seat.connection !== "connected" ? "unconnected" : "waiting";
          var participantStateLabel = replied ? "رد ✓"
            : skipped ? "تم تخطيه"
            : isCancelled ? "لم يرد قبل الإلغاء"
            : participantState === "unconnected" ? "غير متصل بعد" : "بانتظار الرد";
          return '<span class="disc-participant is-' + participantState + (replied ? " has-replied" : "") +
            '" title="' + esc(seat.connectionLabel || shortConnectionLabel(seat)) + '">' +
            '<span class="avatar disc-avatar" style="background:' + esc(seat.color) + '" aria-hidden="true">' + esc(initial(seat.name)) + '</span>' +
            '<span class="disc-participant-main"><b>' + seatLabelHtml(seat) + '</b>' +
            (role ? '<small class="disc-participant-role">' + esc(role) + '</small>' : "") +
            '</span>' +
            '<span class="disc-state disc-state-' + participantState + '">' +
            '<span class="disc-state-dot" aria-hidden="true"></span>' + esc(participantStateLabel) +
            (replied ? ' · جولة ' + Math.min(round, 3) : "") + '</span></span>';
        }).join("") + '</div>';

      var thread = '<div class="discussion-thread">';
      [1, 2, 3].forEach(function (r) {
        var replies = discussionRepliesFor(session.id, r);
        if (!replies.length && r > round) return;
        thread += '<h4>الجولة ' + r + ': ' + esc(ROUND_META[r].name) + '</h4>';
        if (!replies.length) {
          thread += '<p class="disc-empty">' + (isCancelled
            ? "لا ردود مسجلة في الجولة دي، وأُلغيت الجلسة قبل اكتمالها. لا رأي منسوب لمن لم يرد."
            : "لا ردود مسجلة في الجولة دي لسه. ولّد حزمة كل مشارك وسلّمها بطريقته، والصق رده هنا باسمه.") + '</p>';
        }
        thread += replies.map(function (reply) {
          var seat = seatById(reply.seatId);
          return '<article class="disc-reply"' + (seat ? ' style="border-inline-start:4px solid ' + esc(seat.color) + '"' : "") + '>' +
            '<div class="msg-name"><span' + (seat ? ' style="color:' + esc(seat.color) + '"' : "") + '>' +
            (seat ? seatLabelHtml(seat) : esc(reply.seatId)) + '</span>' +
            '<span class="hint">' + esc(fmtDate(reply.createdAt)) + '</span></div>' +
            agentBodyHtml(reply.body) + '</article>';
        }).join("");
        var skipped = skippedInRound(session, r);
        if (skipped.length) {
          thread += '<p class="disc-skipped">تخطى Ali صراحة في الجولة ' + r + ': ' +
            skipped.map(function (id) { var s = seatById(id); return s ? seatLabelHtml(s) : esc(id); }).join("، ") +
            ' — لا رأي منسوبًا لهم.</p>';
        }
      });
      if (session.synthesis || round === 4) {
        thread += '<h4>الجولة ٤: تركيب Muse وتوصيته</h4>' +
          (session.synthesis
            ? '<article class="disc-reply disc-synthesis">' + agentBodyHtml(session.synthesis) + '</article>'
            : '<p class="disc-empty">' + (isCancelled
              ? "أُلغيت الجلسة قبل تركيب Muse، فلا تركيب ولا قرار منسوب لها."
              : "لسه مفيش تركيب. ولّد حزمة الجولة ٤ لـ Muse، والصق تركيبه تحت.") + '</p>');
      }
      thread += '</div>';

      var controls = "";
      if (session.status === "active" && round <= 3) {
        var firstMissing = missing[0] || ((participants.filter(function (seat) { return isActiveSeatId(seat.id); })[0] || {}).id) || "";
        controls =
          '<div class="discussion-controls">' +
          '<div class="form-row"><label>حزمة الجولة ' + round + ' لعضو' +
          '<select data-disc-packet-seat>' + discussionSeatOptions(session, firstMissing) + '</select></label>' +
          '<button type="button" class="btn btn-ghost-light btn-small" data-disc-act="packet">توليد الحزمة</button></div>' +
          '<label>نص الحزمة<textarea data-disc-packet rows="9" readonly placeholder="اختر عضوًا وولّد حزمته. في الجولة ١ لا تحتوي حزمة أي عضو على اقتراحات غيره."></textarea></label>' +
          '<div class="form-row"><button type="button" class="btn btn-ghost-light btn-small" data-disc-act="copy-packet">نسخ الحزمة</button>' +
          '<span class="hint" data-disc-hint role="status">سلّم الحزمة بطريقة العضو الصادقة أعلاه؛ لا إرسال تلقائيًا مدّعى هنا.</span></div>' +
          '<form data-disc-reply-form><div class="form-row"><label>رد وصل من' +
          '<select name="seat">' + discussionSeatOptions(session, firstMissing) + '</select></label></div>' +
          '<label>نص رد الجولة ' + round + '<textarea name="body" rows="5" required placeholder="الصق رد العضو كما وصل باسمه ومنشنه، دون تعديل."></textarea></label>' +
          '<button type="submit" class="btn btn-accent btn-small">تسجيل الرد في الخيط</button></form>' +
          '<div class="discussion-advance"><p class="hint">رد ' + repliedCount + ' من ' + participants.length +
          ' في الجولة ' + round + (missing.length ? ' · بانتظار: ' + esc(missing.map(function (id) {
            var s = seatById(id); return s ? s.name : id;
          }).join("، ")) : ' · اكتملت ردود الجولة') + '.</p>' +
          '<button type="button" class="btn btn-accent btn-small" data-disc-act="advance"' + (missing.length ? " disabled" : "") + '>ابدأ الجولة التالية</button>' +
          (missing.length ? '<button type="button" class="btn btn-ghost-light btn-small" data-disc-act="skip-advance">تخطي المتأخرين بتأكيد Ali وابدأ التالية</button>' : "") +
          '</div></div>';
      } else if (session.status === "synthesis" || session.status === "changes_requested") {
        controls =
          '<div class="discussion-controls">' +
          (session.status === "changes_requested"
            ? '<p class="gate">طلب Ali تعديلًا على التركيب. عدّل النص تحت وأعد إرساله للاعتماد، أو ارجع للجولة ٣ لمزيد من الرد والتعديل من المشاركين.</p>' : "") +
          '<div class="form-row"><button type="button" class="btn btn-ghost-light btn-small" data-disc-act="synthesis-packet">توليد حزمة تركيب Muse</button>' +
          '<button type="button" class="btn btn-ghost-light btn-small" data-disc-act="copy-packet">نسخ الحزمة</button>' +
          '<span class="hint" data-disc-hint role="status"></span></div>' +
          '<label>حزمة الجولة ٤<textarea data-disc-packet rows="9" readonly placeholder="حزمة التركيب تجمع الجولات الثلاث ومصفوفة المقارنة والرأي المخالف."></textarea></label>' +
          '<label>تركيب Muse الرئيس وتوصيته<textarea data-disc-synthesis rows="8" placeholder="التوافق، الاختلافات، مصفوفة المقارنة بمعايير القبول، التوصية، الرأي المخالف، والمخاطر...">' +
          esc(session.synthesis || "") + '</textarea></label>' +
          '<div class="form-row"><button type="button" class="btn btn-accent btn-small" data-disc-act="submit-synthesis">إرسال التركيب لاعتماد Ali</button>' +
          '<button type="button" class="btn btn-ghost-light btn-small" data-disc-act="back-round3">رجوع للجولة ٣</button></div></div>';
      } else if (session.status === "awaiting_approval") {
        controls =
          '<div class="discussion-controls gate"><strong>بوابة اعتماد Ali:</strong> التركيب جاهز فوق. لا تنفيذ خارجي قبل قرارك.' +
          '<div class="form-row discussion-decision">' +
          '<button type="button" class="btn btn-ok btn-small" data-disc-act="approve">اعتمد</button>' +
          '<button type="button" class="btn btn-ghost-light btn-small" data-disc-act="changes">عدّل</button>' +
          '<button type="button" class="btn btn-bad btn-small" data-disc-act="reject">ارفض</button>' +
          '</div></div>';
      } else if (isCancelled) {
        controls = '<p class="discussion-meta"><b>الجلسة ملغاة:</b> لا حزم ولا ردود ولا جولات جديدة. ' +
          'الردود السابقة فوق هي السجل الكامل كما وصلت، ومن لم يرد لا رأي منسوبًا له.</p>';
      } else if (session.status === "approved" || session.status === "rejected") {
        controls = '<p class="discussion-meta"><b>قرار Ali:</b> ' +
          (session.status === "approved" ? "اعتمد التركيب" : "رفض التركيب") +
          '. أي تنفيذ خارجي خطوة منفصلة باعتماد صريح على خطته.</p>';
      }
      return head + thread + controls + '</article>';
    }).join("");
    enhanceMarkdown(box);
  }


  // ---------- رسائل الشات ----------
  function highlightMentions(escaped) {
    return escaped.replace(/@([^\s@،,.!?؟:;()[\]{}"']+)/g, '<span class="mention" dir="ltr">@$1</span>');
  }
  // جسم الرسالة: رسائل الأعضاء فقط تُعرض Markdown آمنًا (marked ثم
  // DOMPurify في markdown.js)، وردود النقاش وتركيب الجولة ٤ كذلك
  // لأنها محتوى أعضاء. رسائل Ali والنظام تبقى نصًا مهربًا كما كانت،
  // فلا نوسع سطح الحقن بلا حاجة. لو غابت المكتبات أو فشل التحويل،
  // نرجع للنص المهرب القديم بدل أي HTML غير منقّى.
  function agentBodyHtml(body) {
    var html = window.HQMarkdown && window.HQMarkdown.renderAgentMarkdown(body);
    if (html == null) {
      return '<div class="msg-body">' + highlightMentions(esc(body)) + "</div>";
    }
    return '<div class="msg-body md">' + html + "</div>";
  }
  function plainBodyHtml(body) {
    return '<div class="msg-body">' + highlightMentions(esc(body)) + "</div>";
  }
  // رسالة إيقاظ طلب اقتراح التعديل: بطاقة مضغوطة بسطر واضح
  // (الكود القصير/العضو/الغرفة/الموضوع/الحالة الحية من سجل
  // الطلب) ونص الإيقاظ الطويل مطوي في تفاصيل، فلا فقاعة زرقاء
  // ضخمة ولا UUID ظاهر مرتين. النص الأصلي والعلامة الخادمية
  // بالUUID الكامل باقيان حرفيًا داخل التفاصيل، والربط بالرد
  // والفحص لا يتغير؛ ده عرض فقط. رد العضو نفسه لا يُطوى.
  function suggestionWakeCardHtml(m) {
    var mod = window.HQSuggestionRequests;
    if (!mod || !mod.isWakeMessage || !mod.isWakeMessage(m.body)) return "";
    var summary = mod.wakeSummary(m.body);
    var request = suggestionById(summary.id);
    var memberId = request ? request.memberSeatId
      : (m.recipients || []).filter(function (id) { return id !== "muse"; })[0] ||
        (m.recipients || [])[0] || "";
    var seat = seatById(memberId);
    var room = request ? roomById(request.roomId) : null;
    var topic = (request && request.topic) || summary.topic ||
      (summary.changeNote
        ? "طلب تعديل الاقتراح: " + summary.changeNote : "اقتراح تعديل واحد");
    var status = request ? suggestionStatusLabel(request.status) : "عند العضو";
    var line = "إلى " + (seat ? seat.name : memberId || "العضو") +
      ((room && room.name) || summary.room
        ? " · " + ((room && room.name) || summary.room) : "") +
      " — " + topic;
    return '<div class="msg-body suggestion-wake-card">' +
      '<div class="suggestion-wake-head"><b>طلب اقتراح تعديل ' +
      '<span class="suggestion-code" dir="ltr" title="رقم الطلب الكامل داخلي للربط: ' +
      esc(summary.id) + '">' + esc(summary.code) + "</span></b>" +
      '<span class="status-chip">' + esc(status) + "</span></div>" +
      '<p class="suggestion-wake-line">' + esc(line) + "</p>" +
      '<details class="suggestion-wake-details">' +
      "<summary>نص الطلب كامل</summary>" +
      '<div class="suggestion-wake-full">' +
      highlightMentions(esc(m.body)) + "</div></details></div>";
  }

  // ---------- عارض ملف نتيجة المهمة داخل المقر ----------
  // ref/version/digest بيانات ربط داخلية، ليست رابطًا ولا بحثًا.
  // النص الكامل يأتي من artifact_content مستقبلًا أو من رسالة
  // تسليم مرتبطة يقينًا بالثلاثة كاملة؛ غير ذلك نعرض الغياب
  // صراحة وطلب إعادة إرفاق، ولا نحوّل الملخص إلى ملف مدّعى.
  function artifactModule() { return window.HQArtifactViewer || null; }
  function artifactTaskForMessage(message) {
    var mod = artifactModule();
    var marker = mod && mod.parseMarker(message && message.body);
    if (!marker) return null;
    return state.tasks.filter(function (task) {
      return task.roomId === message.roomId &&
        mod.markerMatchesTask(marker, task);
    })[0] || null;
  }
  function artifactDisplayBody(message) {
    var mod = artifactModule();
    if (!mod || !mod.parseMarker(message && message.body)) {
      return message && message.body || "";
    }
    return mod.stripMarker(message.body);
  }
  function artifactNameButtonHtml(task, marker) {
    var mod = artifactModule();
    var name = mod.shortDisplayName(task, marker);
    var full = mod.fullDisplayTitle(task, marker);
    return '<button type="button" class="artifact-name-btn" data-artifact-view="' +
      esc(task.id) + '" title="عرض ملف: ' + esc(full) +
      '" aria-label="عرض ملف ' + esc(full) + '">' +
      '<span class="artifact-name-text">' + esc(name) + '</span></button>';
  }
  function artifactMessageCardHtml(message) {
    var mod = artifactModule();
    var marker = mod && mod.parseMarker(message && message.body);
    if (!marker) return "";
    var task = artifactTaskForMessage(message);
    if (!task) {
      var orphanName = mod.shortDisplayName(
        { artifactRef: marker.ref, artifactVersion: marker.version }, marker);
      return '<div class="artifact-message-card is-unlinked">' +
        '<div class="artifact-message-main">' +
        '<span class="artifact-name-static" title="' + esc(orphanName) + '">' +
        esc(orphanName) + '</span>' +
        '<small>الاسم ده مش مربوط بيقين ببطاقة مهمة محملة دلوقتي، فمش قابل للضغط؛ نص الرسالة نفسه ظاهر فوق، والمرجع الكامل لا يفتح بحثًا خارجيًا.</small>' +
        '</div></div>';
    }
    return '<div class="artifact-message-card">' +
      '<div class="artifact-message-main"><small>ملف نتيجة مهمة — دوس الاسم للعرض داخل المقر</small>' +
      artifactNameButtonHtml(task, marker) + '</div></div>';
  }
  function taskLastActivityHtml(task) {
    var mod = artifactModule();
    var activity = mod && mod.taskLastActivity(task);
    if (!activity) {
      return '<p class="task-last-activity">آخر نشاط: غير مسجل بتاريخ متاح</p>';
    }
    return '<p class="task-last-activity">آخر نشاط: ' +
      esc(fmtDate(activity.at)) +
      (activity.label ? ' <span>(' + esc(activity.label) + ')</span>' : "") +
      "</p>";
  }
  function artifactRegistryModule() {
    return window.HQArtifactRegistry || null;
  }
  function roomArtifactClassification() {
    var mod = artifactModule();
    var registryMod = artifactRegistryModule();
    var registry = state.artifactRegistryByRoom[state.roomId] || {
      status: "idle", roomId: state.roomId,
      families: [], versions: [], reviews: [], message: ""
    };
    if (registryMod && registryMod.classifyMergedRoomFiles) {
      return registryMod.classifyMergedRoomFiles(
        state.tasks, state.messages, state.roomId, registry);
    }
    if (!mod || !mod.classifyRoomArtifactFiles) {
      return { roomId: state.roomId, all: [], applied: [],
        counts: { all: 0, applied: 0 }, registryStatus: "unavailable",
        registryMessage: "سجل ملفات الغرفة غير مفعّل بعد." };
    }
    var classified = mod.classifyRoomArtifactFiles(
      state.tasks, state.messages, state.roomId);
    classified.registryStatus = "unavailable";
    classified.registryMessage =
      "سجل ملفات الغرفة غير مفعّل بعد؛ المعروض ملفات بطاقات المهام فقط.";
    return classified;
  }
  function ensureRoomArtifactRegistry(roomId, force) {
    roomId = roomId || state.roomId;
    if (!roomId || (auth.mode === "supabase" && !appStarted)) {
      return Promise.resolve(null);
    }
    var cached = state.artifactRegistryByRoom[roomId];
    if (!force && cached &&
        (cached.status === "ready" || cached.status === "unavailable")) {
      return Promise.resolve(cached);
    }
    if (artifactRegistryLoads[roomId]) return artifactRegistryLoads[roomId];
    if (!store.listRoomArtifactRegistry) return Promise.resolve(null);
    if (!cached || cached.status !== "ready") {
      state.artifactRegistryByRoom[roomId] = {
        status: "loading", roomId: roomId,
        families: [], versions: [], reviews: [],
        message: "بقرأ سجل ملفات الغرفة…"
      };
    }
    var load = store.listRoomArtifactRegistry(roomId)
      .then(function (registry) {
        state.artifactRegistryByRoom[roomId] = registry || {
          status: "error", roomId: roomId, families: [], versions: [],
          reviews: [], message: "تعذر قراءة سجل ملفات الغرفة الآن."
        };
        return state.artifactRegistryByRoom[roomId];
      })
      .catch(function (err) {
        state.artifactRegistryByRoom[roomId] = {
          status: "error", roomId: roomId, families: [], versions: [],
          reviews: [], error: String((err && err.message) || err || ""),
          message: "تعذر قراءة سجل ملفات الغرفة الآن؛ ملفات بطاقات المهام ما زالت معروضة."
        };
        return state.artifactRegistryByRoom[roomId];
      })
      .then(function (registry) {
        delete artifactRegistryLoads[roomId];
        if (state.roomId === roomId) updateRoomFilesButton();
        return registry;
      });
    artifactRegistryLoads[roomId] = load;
    return load;
  }
  var roomFilesOpener = null;
  var roomFilesTab = "applied";
  var roomFilesRenderedRoomId = null;
  function updateRoomFilesButton() {
    var btn = $("roomFilesBtn");
    var count = $("roomFilesCount");
    if (!btn || !count) return;
    var classified = roomArtifactClassification();
    count.innerHTML = '<span class="room-files-count-label">معتمد</span>' +
      '<span class="room-files-count-number">' + classified.counts.applied + "</span>";
    count.hidden = false;
    btn.setAttribute("aria-label",
      "ملفات الغرفة، المعتمد المطبق " + classified.counts.applied +
      "، كل الملفات " + classified.counts.all);
    var dialog = $("roomFilesDialog");
    if (dialog && dialog.open) renderRoomFiles();
    ensureRoomArtifactRegistry(state.roomId, false);
  }
  function roomFileItemHtml(file) {
    var details = [
      file.version ? "النسخة " + file.version : "",
      file.statusLabel,
      file.newerWarning || "",
      file.lastActivityAt
        ? "آخر نشاط " + fmtDate(file.lastActivityAt) : ""
    ].filter(Boolean).join(" · ");
    var viewAttr = file.source === "registry" && file.versionId
      ? 'data-registry-artifact-view="' + esc(file.versionId) + '"'
      : 'data-artifact-view="' + esc(file.task.id) + '"';
    return '<button type="button" class="room-file-item" ' + viewAttr +
      ' aria-label="عرض ملف ' + esc(file.name) +
      "، " + esc(details) + '">' +
      '<span class="room-file-main"><span class="room-file-name">' +
      esc(file.name) + '</span>' +
      '<span class="room-file-meta">' + esc(details) + "</span></span>" +
      '<span class="room-file-state is-' + esc(file.state) +
      (file.available ? " is-available" : " is-summary") + '">' +
      esc(file.badgeLabel) + "</span></button>";
  }
  function selectRoomFilesTab(tab, focusTab) {
    roomFilesTab = tab === "all" ? "all" : "applied";
    var appliedTab = $("roomFilesAppliedTab");
    var allTab = $("roomFilesAllTab");
    var appliedPanel = $("roomFilesAppliedPanel");
    var allPanel = $("roomFilesAllPanel");
    if (!appliedTab || !allTab || !appliedPanel || !allPanel) return;
    var appliedSelected = roomFilesTab === "applied";
    appliedTab.setAttribute("aria-selected", appliedSelected ? "true" : "false");
    allTab.setAttribute("aria-selected", appliedSelected ? "false" : "true");
    appliedTab.tabIndex = appliedSelected ? 0 : -1;
    allTab.tabIndex = appliedSelected ? -1 : 0;
    appliedPanel.hidden = !appliedSelected;
    allPanel.hidden = appliedSelected;
    if (focusTab) {
      (appliedSelected ? appliedTab : allTab).focus({ preventScroll: true });
    }
  }
  function renderRoomFiles() {
    var appliedList = $("roomFilesAppliedList");
    var allList = $("roomFilesList");
    var dialog = $("roomFilesDialog");
    var room = currentRoom();
    if (!appliedList || !allList) return;
    if (roomFilesRenderedRoomId !== state.roomId) {
      roomFilesTab = "applied";
      roomFilesRenderedRoomId = state.roomId;
    }
    var activeInside = dialog && dialog.contains(document.activeElement);
    $("roomFilesTitle").textContent =
      "ملفات الغرفة" + (room ? " — " + room.name : "");
    var classified = roomArtifactClassification();
    $("roomFilesAppliedCount").textContent =
      "(" + classified.counts.applied + ")";
    $("roomFilesAllCount").textContent = "(" + classified.counts.all + ")";
    var registryStatus = $("roomFilesRegistryStatus");
    if (registryStatus) {
      var registryText = classified.registryStatus === "loading"
        ? "بقرأ سجل ملفات الغرفة…"
        : classified.registryStatus === "ready"
          ? "سجل الغرفة مفعّل."
          : classified.registryMessage || "";
      registryStatus.textContent = registryText;
      registryStatus.hidden = !registryText;
      registryStatus.classList.toggle("is-unavailable",
        classified.registryStatus === "unavailable" ||
        classified.registryStatus === "error");
    }
    appliedList.innerHTML = classified.applied.length
      ? classified.applied.map(roomFileItemHtml).join("")
      : '<div class="room-files-empty"><p class="empty">' +
        "لا نسخة معتمدة مطبقة بعد. تظهر هنا بعد استيراد الأصل الكامل وحكم GO مطابق وتفعيل مؤشر applied؛ بطاقة المهمة أو حكم الشات وحده لا يكفي." +
        '</p><button type="button" class="btn btn-ghost-light room-files-show-all" ' +
        'data-room-files-show-all>عرض كل الملفات (' +
        classified.counts.all + ")</button></div>";
    allList.innerHTML = classified.all.length
      ? classified.all.map(roomFileItemHtml).join("")
      : '<p class="empty">لا ملفات في الغرفة دي بعد. نتائج المهام هتظهر هنا باسم قصير وحالة صريحة.</p>';
    selectRoomFilesTab(roomFilesTab, false);
    if (dialog && dialog.open && activeInside &&
        !dialog.contains(document.activeElement)) {
      selectRoomFilesTab(roomFilesTab, true);
    }
  }
  function openRoomFiles(opener) {
    var dialog = $("roomFilesDialog");
    if (!dialog) return;
    roomFilesOpener = opener || document.activeElement;
    roomFilesTab = "applied";
    roomFilesRenderedRoomId = state.roomId;
    renderRoomFiles();
    ensureRoomArtifactRegistry(state.roomId, true);
    if (typeof dialog.showModal === "function" && !dialog.open) dialog.showModal();
    else if (!dialog.open) dialog.setAttribute("open", "");
    selectRoomFilesTab("applied", true);
  }
  function closeRoomFiles() {
    var dialog = $("roomFilesDialog");
    if (dialog && dialog.open) {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    }
    if (roomFilesOpener && roomFilesOpener.focus) {
      roomFilesOpener.focus({ preventScroll: true });
    }
  }
  function artifactReviewText(task) {
    if (!task || !task.reviewStatus || task.reviewStatus === "not_started") {
      return "لا حكم مراجع بعد";
    }
    return reviewStatusLabel(task) +
      (task.reviewedBySeatId ? " · " + seatName(task.reviewedBySeatId) : "") +
      (task.reviewedAt ? " · " + fmtDate(task.reviewedAt) : "") +
      (task.reviewNote ? " · " + task.reviewNote : "");
  }
  function openArtifactViewer(task, opener, orphanMessage) {
    var mod = artifactModule();
    var dialog = $("artifactDialog");
    if (!mod || !dialog || !task) return;
    var resolved = orphanMessage
      ? { available: true, source: "message",
          text: mod.stripMarker(orphanMessage.body), message: orphanMessage,
          reason: "النص من رسالة التسليم نفسها؛ لا بطاقة مهمة مطابقة محملة الآن." }
      : mod.resolveArtifact(task, state.messages);
    artifactViewerState = { task: task, resolved: resolved };
    artifactViewerOpener = opener || document.activeElement;
    $("artifactDialogTitle").textContent = task.title || task.artifactRef || "ملف نتيجة المهمة";
    $("artifactDialogMeta").textContent =
      "المنفذ: " + seatName(task.artifactSubmittedBySeatId || task.assignee) +
      " · النسخة: " + (task.artifactVersion || "غير مذكورة") +
      " · البصمة: " + shortDigest(task.artifactDigest) +
      (task.artifactSubmittedAt ? " · سُلّم " + fmtDate(task.artifactSubmittedAt) : "") +
      " · المراجعة: " + artifactReviewText(task);
    $("artifactDialogStatus").textContent = resolved.available
      ? "✓ " + resolved.reason
      : "النص الكامل غير محفوظ في بطاقة المهمة. " + resolved.reason;
    $("artifactDialogStatus").classList.toggle("is-missing", !resolved.available);
    $("artifactDialogContent").textContent = resolved.available
      ? resolved.text
      : "النص الكامل غير محفوظ في بطاقة المهمة.\n\n" +
        "ملخص النتيجة المحفوظ فقط (مش الملف):\n" +
        (task.resultSummary || "لا ملخص محفوظ.");
    $("artifactDialogFullMeta").textContent = mod.metadataText(task);
    $("artifactCopyBtn").textContent = resolved.available ? "نسخ النص" : "نسخ المرجع والبصمة";
    $("artifactReattachBtn").hidden = !!resolved.available;
    $("artifactDialogHint").textContent = resolved.available
      ? "النص المعروض من داخل المقر؛ المرجع والبصمة الكاملة في التفاصيل تحت."
      : "زر إعادة الإرفاق يجهز طلبًا كاملًا في صندوق الكتابة ولا يرسله؛ راجعه ثم ابعته بنفسك.";
    if (typeof dialog.showModal === "function" && !dialog.open) dialog.showModal();
    else if (!dialog.open) dialog.setAttribute("open", "");
    $("artifactDialogClose").focus({ preventScroll: true });
  }
  function openRegistryArtifactViewer(entry, opener) {
    var mod = artifactModule();
    var dialog = $("artifactDialog");
    if (!mod || !dialog || !entry || !entry.versionId) return;
    var task = entry.task;
    var loading = {
      available: false, source: "registry-loading", text: "",
      reason: "بفتح الأصل الكامل من سجل الغرفة لنسخة واحدة…"
    };
    artifactViewerState = {
      task: task, resolved: loading, registryEntry: entry,
      attachmentRef: "", attachmentName: ""
    };
    var viewerToken = artifactViewerState;
    artifactViewerOpener = opener || document.activeElement;
    $("artifactDialogTitle").textContent = entry.name || task.title ||
      task.artifactRef || "ملف من سجل الغرفة";
    $("artifactDialogMeta").textContent =
      "المسلّم: " + seatName(task.artifactSubmittedBySeatId) +
      " · النسخة: " + (task.artifactVersion || "غير مذكورة") +
      " · البصمة: " + shortDigest(task.artifactDigest) +
      (task.artifactSubmittedAt
        ? " · سُلّم " + fmtDate(task.artifactSubmittedAt) : "") +
      " · المراجعة: " + artifactReviewText(task) +
      " · الحالة: " + entry.statusLabel;
    $("artifactDialogStatus").textContent = loading.reason;
    $("artifactDialogStatus").classList.remove("is-missing");
    $("artifactDialogContent").textContent = "جارٍ فتح الأصل من السجل…";
    $("artifactDialogFullMeta").textContent = mod.metadataText(task);
    $("artifactCopyBtn").textContent = "نسخ المرجع والبصمة";
    $("artifactReattachBtn").hidden = true;
    $("artifactDialogHint").textContent =
      "المحتوى يخرج لنسخة واحدة عبر RPC المالك الوحيد؛ لا رابط عام ولا محتوى في قائمة الملفات.";
    if (typeof dialog.showModal === "function" && !dialog.open) dialog.showModal();
    else if (!dialog.open) dialog.setAttribute("open", "");
    $("artifactDialogClose").focus({ preventScroll: true });
    if (!entry.available) {
      artifactViewerState.resolved = {
        available: false, source: "registry-summary", text: "",
        reason: "السجل يحمل ملخصًا فقط لهذه النسخة؛ لا أصل كامل قابل للفتح، ولا يدخل المعتمد المطبق."
      };
      $("artifactDialogStatus").textContent =
        artifactViewerState.resolved.reason;
      $("artifactDialogStatus").classList.add("is-missing");
      $("artifactDialogContent").textContent =
        "الأصل الكامل غير محفوظ في سجل الغرفة.\n\n" +
        "ملخص النتيجة المحفوظ فقط (مش الملف):\n" +
        (task.resultSummary || "لا ملخص محفوظ.");
      $("artifactReattachBtn").hidden = false;
      return;
    }
    store.getArtifactRegistryContent(entry.versionId)
      .then(function (content) {
        if (artifactViewerState !== viewerToken) return;
        if (!content) {
          throw new Error("artifact_registry_content_not_found");
        }
        var expected = String(task.artifactDigest || "").toLowerCase();
        var contentDigest = String(content.content_sha256 || "").toLowerCase();
        var attachmentDigest =
          String(content.attachment_sha256 || "").toLowerCase();
        if (content.content_text != null) {
          if (!expected || contentDigest !== expected) {
            throw new Error("artifact_registry_content_digest_mismatch");
          }
          artifactViewerState.resolved = {
            available: true, source: "registry", text: content.content_text,
            reason: "النص الكامل من سجل الغرفة، وبصمته مطابقة للمرجع والنسخة."
          };
          $("artifactDialogStatus").textContent =
            "✓ " + artifactViewerState.resolved.reason;
          $("artifactDialogContent").textContent = content.content_text;
          $("artifactCopyBtn").textContent = "نسخ النص";
          return;
        }
        if (content.private_attachment_ref) {
          if (!expected || attachmentDigest !== expected) {
            throw new Error("artifact_registry_attachment_digest_mismatch");
          }
          artifactViewerState.attachmentRef = content.private_attachment_ref;
          artifactViewerState.attachmentName =
            content.attachment_name || "artifact-file";
          artifactViewerState.resolved = {
            available: true, source: "registry-attachment",
            text: "مرفق خاص في سجل الغرفة: " +
              artifactViewerState.attachmentName + "\n" +
              "النوع: " + (content.attachment_mime || "غير مذكور") + "\n" +
              "الحجم: " + (content.attachment_size == null
                ? "غير مذكور" : content.attachment_size + " بايت") + "\n" +
              "البصمة مطابقة للنسخة المسجلة. زر التنزيل يولّد رابطًا موقعًا قصيرًا بجلسة Ali فقط، ولا يوجد رابط عام.",
            reason: "المرفق الخاص محفوظ في سجل الغرفة وبصمته مطابقة؛ التنزيل برابط موقع قصير فقط."
          };
          $("artifactDialogStatus").textContent =
            "✓ " + artifactViewerState.resolved.reason;
          $("artifactDialogContent").textContent =
            artifactViewerState.resolved.text;
          $("artifactCopyBtn").textContent = "نسخ المرجع والبصمة";
          return;
        }
        throw new Error("artifact_registry_original_missing");
      })
      .catch(function (err) {
        if (artifactViewerState !== viewerToken) return;
        var raw = String((err && err.message) || err || "");
        artifactViewerState.resolved = {
          available: false, source: "registry-error", text: "",
          reason: /does not exist|schema cache|42P01|PGRST|permission denied/i.test(raw)
            ? "سجل ملفات الغرفة غير مفعّل بعد أو جلسة المالك الوحيد غير متاحة؛ لم يُعرض ملخص على أنه الأصل."
            : "تعذر فتح الأصل من سجل الغرفة أو لم تطابق بصمته؛ لم يُعرض ملخص على أنه الأصل."
        };
        $("artifactDialogStatus").textContent =
          artifactViewerState.resolved.reason;
        $("artifactDialogStatus").classList.add("is-missing");
        $("artifactDialogContent").textContent =
          artifactViewerState.resolved.reason + "\n\n" +
          "ملخص النتيجة المحفوظ فقط (مش الملف):\n" +
          (task.resultSummary || "لا ملخص محفوظ.");
        $("artifactReattachBtn").hidden = false;
      });
  }
  function closeArtifactViewer() {
    var dialog = $("artifactDialog");
    if (dialog && dialog.open) {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    }
    if (artifactViewerOpener && artifactViewerOpener.focus) {
      artifactViewerOpener.focus({ preventScroll: true });
    }
  }
  function downloadArtifactViewer() {
    var mod = artifactModule();
    if (!mod || !artifactViewerState) return;
    if (artifactViewerState.attachmentRef) {
      $("artifactDialogHint").textContent =
        "بجهز رابط تنزيل موقعًا قصيرًا للمرفق الخاص…";
      store.getAttachmentSignedUrl(artifactViewerState.attachmentRef)
        .then(function (signed) {
          var link = document.createElement("a");
          link.href = signed.url;
          link.download = artifactViewerState.attachmentName || "artifact-file";
          link.rel = "noopener";
          document.body.appendChild(link);
          link.click();
          link.remove();
          $("artifactDialogHint").textContent =
            "فتحت تنزيل المرفق الخاص برابط موقع قصير بجلسة Ali؛ لا رابط عام محفوظ.";
        })
        .catch(function () {
          $("artifactDialogHint").textContent =
            "تعذر توليد رابط التنزيل القصير للمرفق الخاص؛ الأصل لم يُستبدل بملخص.";
        });
      return;
    }
    var task = artifactViewerState.task;
    var blob = new Blob([mod.downloadText(task, artifactViewerState.resolved)],
      { type: "text/markdown;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var link = document.createElement("a");
    link.href = url;
    link.download = mod.safeFilename(task);
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    $("artifactDialogHint").textContent = artifactViewerState.resolved.available
      ? "نزل ملف .md بالنص الكامل وبيانات المرجع والنسخة والبصمة."
      : "نزل ملف .md يوضح أن النص الكامل غير محفوظ، مع الملخص والمرجع والبصمة فقط.";
  }
  function prepareArtifactReattach() {
    var mod = artifactModule();
    if (!mod || !artifactViewerState) return;
    var task = artifactViewerState.task;
    var seat = seatById(task.artifactSubmittedBySeatId || task.assignee);
    var mention = seat && seat.handle ? "@" + seat.handle : "@Muse";
    var request = mod.reattachRequest(task, mention);
    var composer = $("composerText");
    closeArtifactViewer();
    composer.value = composer.value.trim()
      ? composer.value.replace(/\s+$/, "") + "\n\n" + request
      : request;
    composer.dispatchEvent(new Event("input", { bubbles: true }));
    composer.focus({ preventScroll: true });
    composer.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  // ---------- حزمة بصرية: Muse افتراضيًا، Ali fallback ----------
  function visualModule() { return window.HQVisualEvidence || null; }
  function setVisualStatus(message, isError) {
    var el = $("visualUploadStatus");
    if (!el) return;
    el.textContent = message || "";
    el.classList.toggle("is-error", !!isError);
    el.classList.toggle("is-success", !!message && !isError);
  }
  function parseVisualAttempts() {
    var raw = ($("visualAttempts") && $("visualAttempts").value) || "";
    return raw.split(/\n+/).map(function (line) { return line.trim(); })
      .filter(Boolean).map(function (line) {
        var parts = line.split("|").map(function (part) { return part.trim(); });
        return {
          attempted_at: parts[0] || "",
          method: parts[1] || "",
          source: "historical_upload",
          outcome: "failure",
          reason: parts.slice(2).join(" | ")
        };
      });
  }
  function visualField(card, name) {
    var el = card && card.querySelector('[data-visual-field="' + name + '"]');
    if (!el) return "";
    return el.type === "checkbox" ? el.checked : el.value;
  }
  function captureVisualMetadataFromDom() {
    document.querySelectorAll("[data-visual-card]").forEach(function (card) {
      var index = Number(card.getAttribute("data-visual-card"));
      var item = visualSelections[index];
      if (!item) return;
      item.metadata = {
        screen_state: visualField(card, "screen_state"),
        route_state: visualField(card, "screen_state"),
        viewport: {
          width: Number(visualField(card, "viewport_width")),
          height: Number(visualField(card, "viewport_height"))
        },
        device_profile: visualField(card, "device_profile"),
        device_pixel_ratio: Number(visualField(card, "device_pixel_ratio")),
        zoom_percent: Number(visualField(card, "zoom_percent")),
        focus_point: {
          x: Number(visualField(card, "focus_x")),
          y: Number(visualField(card, "focus_y"))
        },
        focus_notes: visualField(card, "focus_notes"),
        comparison_role: visualField(card, "comparison_role"),
        pair_id: visualField(card, "pair_id"),
        pixel_acceptance: visualField(card, "pixel_acceptance"),
        task_version: visualField(card, "task_version"),
        image_version: visualField(card, "image_version"),
        captured_at: item.capturedAt,
        cropped_to_scope: !!visualField(card, "cropped_to_scope"),
        secrets_hidden: !!visualField(card, "secrets_hidden"),
        contains_out_of_scope: !visualField(card, "final_clean"),
        contains_secret_or_private: !visualField(card, "final_clean"),
        out_of_scope: visualField(card, "out_of_scope"),
        do_not_touch: visualField(card, "do_not_touch"),
        frame_visible: !!visualField(card, "frame_visible"),
        edge_detail: visualField(card, "edge_detail"),
        inside_scope_detail: visualField(card, "inside_scope_detail")
      };
    });
  }
  function visualInput(label, name, value, attrs) {
    return '<label>' + esc(label) + '<input data-visual-field="' + esc(name) +
      '" value="' + esc(value == null ? "" : value) + '" ' + (attrs || "") + '></label>';
  }
  function renderVisualSelections() {
    var box = $("visualFileList");
    if (!box) return;
    if (!visualSelections.length) {
      box.innerHTML = '<p class="hint">لا صور fallback مختارة. Muse يرفع افتراضيًا؛ لا تختار هنا إلا بعد 3 فشل موثقة وطلب محدد منه.</p>';
      return;
    }
    box.innerHTML = visualSelections.map(function (item, index) {
      var m = item.metadata;
      return '<article class="visual-file-card" data-visual-card="' + index + '">' +
        '<div class="visual-file-head"><img class="visual-preview" src="' +
          esc(item.previewUrl) + '" alt="معاينة ' + esc(item.filename) + '">' +
        '<div><b dir="ltr">' + esc(item.filename) + '</b>' +
        '<p>' + item.width + '×' + item.height + 'px · ' +
          (item.sizeBytes / 1024).toFixed(1) + 'KB · أصل بلا تصغير</p>' +
        '<p class="visual-digest" dir="ltr" title="' + esc(item.sha256) + '">' +
          esc(item.sha256) + '</p></div>' +
        '<button type="button" class="btn btn-ghost-light btn-small" data-visual-remove="' +
          index + '">إزالة</button></div>' +
        '<div class="visual-meta-grid">' +
        visualInput("الشاشة / الحالة / route", "screen_state", m.screen_state,
          'placeholder="مثال: المقر / المجلس العام / شريط الأعضاء"') +
        visualInput("viewport width", "viewport_width", m.viewport.width,
          'type="number" min="100" max="10000" step="1"') +
        visualInput("viewport height", "viewport_height", m.viewport.height,
          'type="number" min="100" max="10000" step="1"') +
        '<label>الجهاز<select data-visual-field="device_profile">' +
          ["desktop", "phone-320", "phone-390", "custom"].map(function (profile) {
            return '<option value="' + profile + '"' +
              (m.device_profile === profile ? " selected" : "") + '>' +
              profile + '</option>';
          }).join("") + '</select></label>' +
        visualInput("DPR", "device_pixel_ratio", m.device_pixel_ratio,
          'type="number" min="1" max="4" step="0.25"') +
        visualInput("zoom %", "zoom_percent", m.zoom_percent,
          'type="number" min="25" max="500" step="1"') +
        visualInput("نقطة التركيز x (0..1)", "focus_x", m.focus_point.x,
          'type="number" min="0" max="1" step="0.01"') +
        visualInput("نقطة التركيز y (0..1)", "focus_y", m.focus_point.y,
          'type="number" min="0" max="1" step="0.01"') +
        '<label>قبل / بعد<select data-visual-field="comparison_role">' +
          [["single", "صورة واحدة"], ["before", "قبل"], ["after", "بعد"]]
            .map(function (pair) {
              return '<option value="' + pair[0] + '"' +
                (m.comparison_role === pair[0] ? " selected" : "") + '>' +
                pair[1] + '</option>';
            }).join("") + '</select></label>' +
        visualInput("pair_id إن قبل/بعد", "pair_id", m.pair_id) +
        visualInput("نسخة المهمة", "task_version", m.task_version) +
        visualInput("نسخة الصورة", "image_version", m.image_version) +
        '</div>' +
        '<label>ملاحظات التركيز / أسهم نصية<textarea data-visual-field="focus_notes" rows="2" placeholder="ركز على… عند x/y…">' +
          esc(m.focus_notes) + '</textarea></label>' +
        '<label>معيار قبول مربوط بالبكسل<textarea data-visual-field="pixel_acceptance" rows="2" placeholder="مثال: عند viewport 390px لا يزيد عرض الشريط عن 390px ولا يُقص آخر عضو عند x=…">' +
          esc(m.pixel_acceptance) + '</textarea></label>' +
        '<div class="visual-meta-grid">' +
        visualInput("ما خارج النطاق", "out_of_scope", m.out_of_scope) +
        visualInput("الممنوع لمسه", "do_not_touch", m.do_not_touch) +
        visualInput("تفصيلة محددة داخل النطاق للفحص", "inside_scope_detail",
          m.inside_scope_detail || "",
          'placeholder="مثال: زر «إرسال» الأزرق أسفل يمين البطاقة"') +
        visualInput("تفصيلة الحافة/الإطار إن ادُّعي", "edge_detail",
          m.edge_detail || "",
          'placeholder="لازمة فقط لحكم حواف/قص؛ بلا إطار ظاهر لا GO حواف"') +
        '</div>' +
        '<label class="visual-check"><input type="checkbox" data-visual-field="frame_visible"' +
          (m.frame_visible ? " checked" : "") +
          '> الإطار/الحواف المدعاة ظاهرة كاملة داخل الصورة</label>' +
        '<label class="visual-check"><input type="checkbox" data-visual-field="cropped_to_scope"' +
          (m.cropped_to_scope ? " checked" : "") +
          '> قصصت/أخفيت ما خارج نطاق المهمة</label>' +
        '<label class="visual-check"><input type="checkbox" data-visual-field="secrets_hidden"' +
          (m.secrets_hidden ? " checked" : "") +
          '> أخفيت أي سر أو نافذة خاصة</label>' +
        '<label class="visual-check"><input type="checkbox" data-visual-field="final_clean"' +
          (!m.contains_out_of_scope && !m.contains_secret_or_private ? " checked" : "") +
          '> الصورة النهائية لا يظهر فيها خارج نطاق ولا سر/خاص</label>' +
        '</article>';
    }).join("");
  }
  function inspectVisualFile(file) {
    return file.arrayBuffer().then(function (buffer) {
      var mod = visualModule();
      var bytes = new Uint8Array(buffer);
      var sniffed = mod ? mod.sniffImageType(bytes) : "";
      var checked = mod ? mod.validateFileSelection([{
        name: file.name, type: file.type, size: file.size, bytes: bytes
      }]) : { ok: false, errors: [{ detail: "وحدة الحزمة البصرية غير محملة." }] };
      if (!checked.ok) throw new Error(checked.errors.map(function (e) {
        return e.detail;
      }).join(" "));
      return crypto.subtle.digest("SHA-256", buffer).then(function (digest) {
        var hex = Array.from(new Uint8Array(digest)).map(function (b) {
          return b.toString(16).padStart(2, "0");
        }).join("");
        var previewUrl = URL.createObjectURL(file);
        function dimensions(width, height) {
          return {
            file: file, previewUrl: previewUrl, filename: file.name,
            mimeType: sniffed || file.type, sizeBytes: file.size,
            width: width, height: height, sha256: "sha256:" + hex,
            capturedAt: new Date(file.lastModified || Date.now()).toISOString(),
            metadata: {
              screen_state: "", route_state: "",
              viewport: { width: width, height: height },
              device_profile: width === 320 ? "phone-320"
                : width === 390 ? "phone-390" : "desktop",
              device_pixel_ratio: 1, zoom_percent: 100,
              focus_point: { x: 0.5, y: 0.5 }, focus_notes: "",
              comparison_role: "single", pair_id: "",
              pixel_acceptance: "", task_version: "message-v1",
              image_version: "v1",
              captured_at: new Date(file.lastModified || Date.now()).toISOString(),
              cropped_to_scope: false, secrets_hidden: false,
              contains_out_of_scope: true, contains_secret_or_private: true,
              out_of_scope: "لا شيء خارج نطاق المهمة ظاهر بعد القص",
              do_not_touch: "لا تلمس ما خارج النطاق المذكور في الرسالة",
              frame_visible: false, edge_detail: "",
              inside_scope_detail: ""
            }
          };
        }
        if (window.createImageBitmap) {
          return createImageBitmap(file).then(function (bitmap) {
            var item = dimensions(bitmap.width, bitmap.height);
            if (bitmap.close) bitmap.close();
            return item;
          });
        }
        return new Promise(function (resolve, reject) {
          var img = new Image();
          img.onload = function () {
            resolve(dimensions(img.naturalWidth, img.naturalHeight));
          };
          img.onerror = function () {
            URL.revokeObjectURL(previewUrl);
            reject(new Error(file.name + ": تعذر قراءة أبعاد الصورة."));
          };
          img.src = previewUrl;
        });
      });
    });
  }

  function chatAttachModule() { return window.HQChatAttachments || null; }
  // حالة مرفقات عابرة خارج tray: نجاح/إضافة يختفي وحده بعد
  // ثوانٍ فلا يبقى سطر أخضر دائم، والخطأ يبقى حتى يتصرف Ali.
  // أثناء الإرسال الحالة ثابتة لأنها مؤشر التقدم الوحيد.
  var chatAttachSending = false;
  var composerSendInFlight = false;
  var chatAttachStatusTimer = null;
  function setChatAttachStatus(message, isError) {
    var el = $("chatAttachStatus");
    if (!el) return;
    if (chatAttachStatusTimer) {
      clearTimeout(chatAttachStatusTimer);
      chatAttachStatusTimer = null;
    }
    el.textContent = message || "";
    el.hidden = !message;
    el.classList.toggle("is-error", !!isError);
    el.classList.toggle("is-success", !!message && !isError);
    el.classList.toggle("is-sending", !!message && chatAttachSending);
    if (message && !isError && !chatAttachSending) {
      chatAttachStatusTimer = setTimeout(function () {
        chatAttachStatusTimer = null;
        if (!chatAttachSending) setChatAttachStatus("");
      }, 2800);
    }
  }
  function setChatAttachSending(active, sendButton) {
    chatAttachSending = !!active;
    var tray = $("chatAttachTray");
    if (tray) {
      tray.classList.toggle("is-sending", chatAttachSending);
      tray.setAttribute("aria-busy", chatAttachSending ? "true" : "false");
    }
    if (sendButton) sendButton.disabled = chatAttachSending;
    var attachButton = $("chatAttachBtn");
    if (attachButton) attachButton.disabled = chatAttachSending;
    var fileInput = $("chatAttachFiles");
    if (fileInput) fileInput.disabled = chatAttachSending;
    document.querySelectorAll("[data-chat-attach-remove]").forEach(
      function (btn) { btn.disabled = chatAttachSending; });
  }
  function inspectChatFile(file, sourceKind) {
    return file.arrayBuffer().then(function (buffer) {
      var mod = chatAttachModule();
      if (!mod) throw new Error("وحدة مرفقات الشات غير محملة؛ لم يُضف شيء.");
      var bytes = new Uint8Array(buffer);
      var checked = mod.validateAttachmentSelection([{
        name: file.name, type: file.type, size: file.size, bytes: bytes
      }]);
      if (!checked.ok) throw new Error(checked.errors.map(function (e) {
        return e.detail;
      }).join(" "));
      var info = checked.checked[0];
      return crypto.subtle.digest("SHA-256", buffer).then(function (digest) {
        var hex = Array.from(new Uint8Array(digest)).map(function (b) {
          return b.toString(16).padStart(2, "0");
        }).join("");
        var item = {
          file: file, previewUrl: URL.createObjectURL(file),
          filename: file.name, kind: info.kind, mimeType: info.mime,
          ext: info.ext, sizeBytes: file.size, sha256: "sha256:" + hex,
          width: null, height: null, durationSeconds: null,
          // مصدر الإضافة يحدد تأكيد الغرفة قبل الإرسال: صورة
          // ملصوقة Ctrl+V وحدها تستوجبه، لا اختيار ملف عادي
          // ولا سحب وإفلات ولا رسالة نصية.
          sourceKind: sourceKind || "picker",
          pastedScreenshot: sourceKind === "paste" && info.kind === "image",
          capturedAt: new Date(file.lastModified || Date.now()).toISOString()
        };
        if (info.kind === "image") {
          var dims = window.createImageBitmap
            ? createImageBitmap(file).then(function (bitmap) {
                var out = { width: bitmap.width, height: bitmap.height };
                if (bitmap.close) bitmap.close();
                return out;
              })
            : new Promise(function (resolve, reject) {
                var img = new Image();
                img.onload = function () {
                  resolve({ width: img.naturalWidth, height: img.naturalHeight });
                };
                img.onerror = function () {
                  reject(new Error(file.name + ": تعذر قراءة أبعاد الصورة."));
                };
                img.src = item.previewUrl;
              });
          return dims.then(function (d) {
            item.width = d.width; item.height = d.height;
            return item;
          }).catch(function (err) {
            URL.revokeObjectURL(item.previewUrl);
            throw err;
          });
        }
        if (info.kind === "video") {
          // مدة/أبعاد إن أتاحها المتصفح؛ غيابها لا يمنع الإرفاق
          // ولا يُخترع رقم، والمعاينة بمشغل controls كما هي.
          return new Promise(function (resolve) {
            var video = document.createElement("video");
            var done = false;
            function finish() {
              if (done) return;
              done = true;
              video.removeAttribute("src");
              resolve(item);
            }
            video.preload = "metadata";
            video.onloadedmetadata = function () {
              item.width = video.videoWidth || null;
              item.height = video.videoHeight || null;
              item.durationSeconds = Number.isFinite(video.duration)
                ? Math.round(video.duration * 10) / 10 : null;
              finish();
            };
            video.onerror = finish;
            setTimeout(finish, 3000);
            video.src = item.previewUrl;
          });
        }
        return item;
      });
    });
  }
  function renderChatSelections() {
    var tray = $("chatAttachTray");
    var box = $("chatAttachList");
    if (!tray || !box) return;
    tray.hidden = !chatSelections.length;
    var mod = chatAttachModule();
    var summary = $("chatAttachSummary");
    if (summary) {
      var total = chatSelections.reduce(function (sum, item) {
        return sum + item.sizeBytes;
      }, 0);
      summary.textContent = chatSelections.length
        ? chatSelections.length + "/3 · " +
          (mod ? mod.humanSize(total) : total + "B")
        : "";
    }
    box.innerHTML = chatSelections.map(function (item, index) {
      var preview = item.kind === "image"
        ? '<img class="chat-attach-thumb" src="' + esc(item.previewUrl) +
          '" alt="معاينة ' + esc(item.filename) + '">'
        : item.kind === "video"
          ? '<span class="chat-attach-videowrap"><video class="chat-attach-thumb" src="' +
            esc(item.previewUrl) +
            '" controls preload="metadata" aria-label="معاينة فيديو ' +
            esc(item.filename) + '"></video></span>'
          : '<div class="chat-attach-fileicon" aria-hidden="true">.' +
            esc(item.ext.toUpperCase()) + '</div>';
      var dims = item.width && item.height
        ? item.width + "×" + item.height : "";
      var duration = item.durationSeconds != null
        ? item.durationSeconds + " ث" : "";
      var kindLabel = item.kind === "image" ? "صورة"
        : item.kind === "video" ? "فيديو" : "ملف";
      var meta = [kindLabel,
        mod ? mod.humanSize(item.sizeBytes) : item.sizeBytes + "B",
        dims, duration].filter(Boolean).join(" · ");
      // البصمة الكاملة في title فقط؛ المعاينة اليومية نظيفة.
      return '<article class="chat-attach-card" title="' +
        esc(item.filename + " · " + item.mimeType + " · " + item.sha256) +
        '">' + preview +
        '<div class="chat-attach-meta"><b dir="ltr" title="' +
        esc(item.filename) + '">' + esc(item.filename) + '</b>' +
        '<p>' + esc(meta) +
        (item.pastedScreenshot
          ? ' <span class="chat-attach-source">لصق Ctrl+V</span>' : "") +
        '</p></div>' +
        '<button type="button" class="chat-attach-remove" ' +
        'data-chat-attach-remove="' + index + '" aria-label="حذف المرفق ' +
        esc(item.filename) + '" title="حذف المرفق"' +
        (chatAttachSending ? " disabled" : "") + '>✕</button></article>';
    }).join("");
  }
  function clearChatSelections() {
    chatSelections.forEach(function (item) {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    });
    chatSelections = [];
    if ($("chatAttachFiles")) $("chatAttachFiles").value = "";
    renderChatSelections();
    setChatAttachStatus("");
  }
  // مسح لحظة تسجيل الرسالة نفسها، لا بعد خطوات المتابعة
  // (توجيه/سجل/refresh/Gemini) التي قد تبطئ أو تفشل فيبقى
  // السكرين في composer قابلًا لإعادة إرسال بالخطأ رغم أن
  // الرسالة اتسجلت. يمسح عناصر اللقطة المرسلة وحدها بهويتها،
  // ويحرر object URLs، ولا يمس نصًا جديدًا كتبه Ali أثناء
  // الرفع إن اختلف عن النص المرسل.
  function clearSentChatSelections(sentItems, sentText, localOnly) {
    var sent = sentItems || [];
    sent.forEach(function (item) {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    });
    chatSelections = chatSelections.filter(function (item) {
      return sent.indexOf(item) === -1;
    });
    if ($("chatAttachFiles")) $("chatAttachFiles").value = "";
    renderChatSelections();
    var composer = $("composerText");
    if (composer && composer.value.trim() === String(sentText || "").trim()) {
      composer.value = "";
      closeMentionMenu();
      renderRecipientsPreview();
    }
    setChatAttachStatus(localOnly
      ? "اتسجلت الرسالة محليًا بmanifest فقط واتشالت من المسودة؛ الوضع المحلي لا bucket خاص فيه ولا توصيل مرفق مثبت لعضو."
      : "اترسلت الرسالة والمرفقات ✓", !!localOnly);
    if (composer) composer.focus({ preventScroll: true });
  }
  function buildChatManifest(refs, text, room, items) {
    var mod = chatAttachModule();
    if (!mod) return { manifest: null, errors: [{
      code: "chat_attachments_module_missing",
      detail: "وحدة مرفقات الشات غير محملة؛ لم يُرسل شيء."
    }] };
    var manifest = mod.buildChatManifest({
      roomName: room ? room.name : state.roomId,
      text: text,
      items: (items || chatSelections).map(function (item, index) {
        return {
          ref: refs && refs[index] ? refs[index]
            : "hq-visual:messages/pending/" + item.sha256.slice(7) + "." + item.ext,
          filename: item.filename, kind: item.kind,
          mimeType: item.mimeType, sizeBytes: item.sizeBytes,
          sha256: item.sha256, width: item.width, height: item.height,
          durationSeconds: item.durationSeconds,
          capturedAt: item.capturedAt
        };
      })
    });
    return { manifest: manifest, errors: mod.attachmentManifestErrors(manifest) };
  }
  function buildAliFallbackManifest(refs) {
    captureVisualMetadataFromDom();
    var mod = visualModule();
    if (!mod) return { manifest: null, errors: [{
      code: "visual_evidence_module_missing",
      detail: "وحدة الحزمة البصرية غير محملة؛ لم يُرسل شيء."
    }] };
    var manifest = mod.normalizeManifest({
      source: "ali_fallback",
      capture_method: "manual_fallback",
      upload_attempts: parseVisualAttempts(),
      ali_fallback_requested: true,
      images: visualSelections.map(function (item, index) {
        return Object.assign({}, item.metadata, {
          screenshot_ref: refs && refs[index]
            ? refs[index] : "hq-visual:pending/" + item.sha256.slice(7),
          filename: item.filename,
          mime_type: item.mimeType,
          size_bytes: item.sizeBytes,
          width: item.width,
          height: item.height,
          sha256: item.sha256,
          captured_at: item.capturedAt
        });
      })
    });
    return { manifest: manifest, errors: mod.visualEvidenceErrors(manifest) };
  }
  function clearVisualSelections() {
    visualSelections.forEach(function (item) {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    });
    visualSelections = [];
    if ($("visualFiles")) $("visualFiles").value = "";
    if ($("visualAttempts")) $("visualAttempts").value = "";
    renderVisualSelections();
  }
  function visualBodyParts(body) {
    var raw = String(body || "");
    var marker = raw.indexOf("\n[حزمة بصرية]");
    var attachMarker = raw.indexOf("\n[مرفقات شات]");
    if (attachMarker !== -1 && (marker === -1 || attachMarker < marker)) {
      marker = attachMarker;
    }
    var mod = visualModule();
    var manifest = mod ? mod.parseManifestFromBody(raw) : null;
    var display = marker === -1
      ? raw.replace(/^visual_manifest_json:.*$/m, "").trim()
      : raw.slice(0, marker).trim();
    display = display.replace(/^attachment_manifest_json:.*$/m, "").trim();
    return { display: display, manifest: manifest };
  }

  function manifestForMessage(m) {
    if (m && m.attachments && Array.isArray(m.attachments.attachments)) {
      return m.attachments;
    }
    var parts = visualBodyParts(m && m.body);
    if (parts.manifest && parts.manifest.images &&
        parts.manifest.images.length) {
      var legacy = Object.assign({}, parts.manifest);
      legacy.attachments = parts.manifest.images.map(function (image) {
        return Object.assign({ kind: "image", ref: image.screenshot_ref }, image);
      });
      return legacy;
    }
    return null;
  }
  function messageAttachmentsHtml(m) {
    var manifest = manifestForMessage(m);
    if (!manifest || !manifest.attachments || !manifest.attachments.length) {
      return "";
    }
    var mod = chatAttachModule();
    var figures = manifest.attachments.map(function (a) {
      var dims = a.width && a.height ? a.width + "×" + a.height + "px" : "";
      var duration = a.duration_seconds != null
        ? "مدة " + a.duration_seconds + " ثانية" : "";
      var meta = '<figcaption><b dir="ltr">' + esc(a.filename || "مرفق") +
        '</b> · ' + esc(a.mime_type || a.kind || "") + " · " +
        esc(mod ? mod.humanSize(a.size_bytes) : (a.size_bytes || "?") + "B") +
        (dims ? " · " + dims : "") + (duration ? " · " + duration : "") +
        '<br><code dir="ltr" title="' + esc(a.sha256 || "") + '">' +
        esc(mod ? mod.shortDigest(a.sha256) : (a.sha256 || "")) +
        '</code></figcaption>';
      var media = a.kind === "image"
        ? '<img class="chat-msg-image" data-attach-media alt="الصورة المرفقة ' +
          esc(a.filename || "") + '" tabindex="0" role="button" ' +
          'aria-label="تكبير الصورة ' + esc(a.filename || "") + '" hidden>'
        : a.kind === "video"
          ? '<video data-attach-media controls preload="metadata" ' +
            'aria-label="فيديو مرفق ' + esc(a.filename || "") + '" hidden></video>'
          : '<a class="attach-open" data-attach-media target="_blank" ' +
            'rel="noopener" download="' + esc(a.filename || "attachment") +
            '" aria-label="تنزيل الملف ' + esc(a.filename || "") +
            '" hidden>تنزيل الملف ⬇</a>';
      return '<figure class="message-attachment" data-attach-ref="' +
        esc(a.ref || a.screenshot_ref || "") + '" data-attach-kind="' +
        esc(a.kind || "") + '" data-attach-filename="' +
        esc(a.filename || "") + '" data-attach-digest="' +
        esc(a.sha256 || "") + '" data-attach-dims="' + esc(dims) + '">' +
        media +
        '<span class="attach-state" data-attach-state role="status">' +
        'بجهز رابط عرض خاص قصير من bucket المقر…</span>' +
        '<button type="button" class="btn btn-ghost-light btn-small" ' +
        'data-attach-retry hidden>إعادة محاولة تحميل المرفق</button>' +
        meta + '</figure>';
    }).join("");
    return '<div class="message-attachments" aria-label="مرفقات الرسالة">' +
      figures + '</div>';
  }
  function setAttachmentMedia(figure, url) {
    var media = figure.querySelector("[data-attach-media]");
    var stateEl = figure.querySelector("[data-attach-state]");
    var retry = figure.querySelector("[data-attach-retry]");
    if (!media) return;
    function failed() {
      media.hidden = true;
      if (stateEl) {
        stateEl.hidden = false;
        stateEl.classList.add("is-error");
        stateEl.textContent = "تعذر تحميل المرفق من التخزين الخاص؛ " +
          "الرابط القصير قد انتهى أو الملف غير متاح. لم نعرض بديلًا وهميًا.";
      }
      if (retry) retry.hidden = false;
      delete attachmentSignedCache[figure.getAttribute("data-attach-ref")];
    }
    media.onerror = failed;
    if (media.tagName === "A") media.href = url;
    else media.src = url;
    media.hidden = false;
    if (stateEl) stateEl.hidden = true;
    if (retry) retry.hidden = true;
    figure.setAttribute("data-attach-loaded", "1");
  }
  function hydrateMessageAttachments(root) {
    if (!root) return;
    root.querySelectorAll("[data-attach-ref]").forEach(function (figure) {
      if (figure.getAttribute("data-attach-loaded") === "1" ||
          figure.getAttribute("data-attach-loading") === "1") return;
      var ref = figure.getAttribute("data-attach-ref");
      var cached = attachmentSignedCache[ref];
      if (cached && cached.expiresAt > Date.now() + 30000) {
        setAttachmentMedia(figure, cached.url);
        return;
      }
      figure.setAttribute("data-attach-loading", "1");
      store.getAttachmentSignedUrl(ref).then(function (result) {
        attachmentSignedCache[ref] = {
          url: result.url,
          expiresAt: Date.now() + (result.expiresInSeconds || 900) * 1000
        };
        if (figure.isConnected) setAttachmentMedia(figure, result.url);
      }).catch(function (err) {
        if (!figure.isConnected) return;
        var stateEl = figure.querySelector("[data-attach-state]");
        var retry = figure.querySelector("[data-attach-retry]");
        if (stateEl) {
          stateEl.hidden = false;
          stateEl.classList.add("is-error");
          stateEl.textContent = "المرفق مسجل في الرسالة لكن تعذر جلب رابط عرضه الخاص: " +
            String((err && err.message) || err);
        }
        if (retry) retry.hidden = false;
      }).then(function () {
        figure.removeAttribute("data-attach-loading");
      });
    });
  }
  function openChatImage(figure) {
    var dialog = $("chatImageDialog");
    var img = figure && figure.querySelector("img.chat-msg-image");
    if (!dialog || !img || !img.src) return;
    $("chatImageTitle").textContent =
      figure.getAttribute("data-attach-filename") || "صورة مرفقة";
    $("chatImageFull").src = img.src;
    $("chatImageFull").alt = img.alt || "الصورة المرفقة مكبرة";
    var mod = chatAttachModule();
    $("chatImageMeta").textContent =
      (figure.getAttribute("data-attach-dims") || "") + " · " +
      (mod ? mod.shortDigest(figure.getAttribute("data-attach-digest")) : "");
    if (typeof dialog.showModal === "function" && !dialog.open) {
      dialog.showModal();
    }
  }
  function messageVisualHtml(body) {
    var parts = visualBodyParts(body);
    var manifest = parts.manifest;
    if (!manifest || !manifest.images || !manifest.images.length) return "";
    var mod = visualModule();
    var state = mod ? mod.uploadState(manifest) : null;
    var source = state ? state.sourceLabel : (manifest.source || "مصدر غير مذكور");
    var attempts = manifest.upload_attempts || [];
    var images = manifest.images.map(function (image, index) {
      return '<li><b dir="ltr">' + esc(image.filename || ("صورة " + (index + 1))) +
        '</b> · ' + esc(image.width || "?") + '×' + esc(image.height || "?") +
        'px · viewport ' + esc(image.viewport ? image.viewport.width + "x" +
          image.viewport.height : "غير مذكور") + ' · ' +
        esc(image.route_state || image.screen_state || "حالة غير مذكورة") +
        '<br><code dir="ltr">' + esc(image.sha256 || "") + '</code>' +
        (image.pixel_acceptance
          ? '<br>معيار البكسل: ' + esc(image.pixel_acceptance) : "") +
        (image.out_of_scope
          ? '<br>ما خارج النطاق: ' + esc(image.out_of_scope) : "") +
        (image.do_not_touch
          ? '<br>الممنوع لمسه: ' + esc(image.do_not_touch) : "") +
        '</li>';
    }).join("");
    var attemptText = attempts.length
      ? '<p>محاولات الرفع: ' + attempts.map(function (attempt) {
          return esc(attempt.attempted_at + " " + attempt.method + " " +
            attempt.outcome + (attempt.reason ? " — " + attempt.reason : ""));
        }).join(" | ") + '</p>'
      : '<p>لا محاولات رفع موثقة في الحزمة؛ مصدر Muse الافتراضي لا يحتاج طلب Ali.</p>';
    return '<details class="message-visual"><summary><span class="visual-chip">بصري</span> ' +
      esc(source) + ' · ' + manifest.images.length + ' صورة</summary>' +
      '<ul>' + images + '</ul>' + attemptText +
      '<p class="hint">المؤشر لا يعني أن عضوًا رأى الصورة؛ الرؤية بمرفق/مدخل فعلي وتصريح وترديد بصمة كل صورة.</p></details>';
  }

  function enhanceMarkdown(root) {
    if (window.HQMarkdown) window.HQMarkdown.enhance(root);
  }
  // شرائح حالة التسليم تحت رسالة Ali: الدليل الوحيد على التنبيه والرد
  // هو صف message_deliveries، لا مجرد ذكر الاسم في المنشن. عضو غير
  // موصول يظهر صراحة «غير موصول بعد — لم يصله تنبيه».
  var DELIVERY_LABELS = {
    pending: "في الانتظار",
    notified: "تم التنبيه",
    processing: "بيرد دلوقتي…",
    replied: "رد ✓",
    failed: "فشل",
    skipped: "اتخطّى",
    unconnected: "غير موصول بعد — لم يصله تنبيه"
  };
  function deliveryChipsHtml(m) {
    if (m.senderType !== "ali" || !(m.recipients || []).length) return "";
    var rows = state.deliveries.filter(function (d) { return d.messageId === m.id; });
    var chips;
    if (rows.length) {
      var seatOrder = {};
      state.seats.forEach(function (seat, i) { seatOrder[seat.id] = i; });
      chips = rows.slice().sort(function (a, b) {
        return (seatOrder[a.seatId] == null ? 99 : seatOrder[a.seatId]) -
          (seatOrder[b.seatId] == null ? 99 : seatOrder[b.seatId]);
      }).map(function (d) {
        var seat = seatById(d.seatId);
        var label = DELIVERY_LABELS[d.status] || d.status;
        var title = seatLabel(seat) + " — " + label +
          (d.adapter && d.adapter !== "none" ? " · الطريق: " + d.adapter : "") +
          (d.status === "failed" && d.lastError ? " · " + d.lastError : "") +
          (d.attempts ? " · محاولات: " + d.attempts : "");
        return '<span class="delivery-chip is-' + esc(d.status) + '" title="' + esc(title) + '">' +
          '<span class="delivery-dot" style="background:' + esc(seat ? seat.color : "#888") + '"></span>' +
          esc(seat ? seat.name : d.seatId) + ": " + esc(label) + "</span>";
      });
    } else if (auth.mode === "local") {
      // الوضع المحلي بلا طابور خادم: نعرض الحالة الصادقة فقط،
      // ولا ندّعي صفوف تسليم غير موجودة.
      chips = (m.recipients || []).map(function (id) {
        var seat = seatById(id);
        var label = id === "muse" ? "هيشوفها Muse في المحادثة" : DELIVERY_LABELS.unconnected;
        var cls = id === "muse" ? "pending" : "unconnected";
        return '<span class="delivery-chip is-' + cls + '">' +
          '<span class="delivery-dot" style="background:' + esc(seat ? seat.color : "#888") + '"></span>' +
          esc(seat ? seat.name : id) + ": " + esc(label) + "</span>";
      });
    } else {
      return "";
    }
    return '<div class="delivery-chips" aria-label="حالة تسليم الرسالة لكل مستلم">' +
      chips.join("") + "</div>";
  }
  // سطر الاستلام النظامي: سطر مختصر واحد لكل مرفق يلخص حالة
  // تسليمه عند كل مستقبل، والتفاصيل (وقت الحدث النظامي وسببه
  // الآمن ومن سجله) مطوية. المصدر أحداث خادم/hook مسجلة في
  // صف التسليم، لا نص العضو؛ والحالة قناة تسليم فقط ولا تعني
  // أن العضو شاهد أو قرأ — الإثبات رده بتفصيلة محتوى. رسالة
  // قديمة بلا سجل تظهر «لا سجل استلام نظامي — قبل تفعيل
  // السطر» ولا يُخترع لها نجاح، ورسالة بلا مستقبلين لا سطر لها.
  function attachmentReceiptsHtml(m) {
    var manifest = manifestForMessage(m);
    if (!manifest || !manifest.attachments ||
        !manifest.attachments.length) return "";
    var recipientIds = (m.recipients || []).filter(function (id) {
      return id && id !== m.senderId;
    });
    if (!recipientIds.length) return "";
    var mod = chatAttachModule();
    if (!mod || !mod.summarizeReceipts) return "";
    var recipients = recipientIds.map(function (id) {
      var seat = seatById(id);
      return { id: id, name: seat ? seat.name : id };
    });
    var rows = state.deliveries.filter(function (d) {
      return d.messageId === m.id;
    });
    var summaries = mod.summarizeReceipts(
      manifest.attachments, recipients, rows);
    return summaries.map(function (summary) {
      var a = summary.attachment;
      var details = summary.members.map(function (member) {
        var entry = member.entry;
        var when = entry && entry.recorded_at
          ? " · " + fmtDate(entry.recorded_at) : "";
        var detail = entry && entry.detail
          ? " · " + esc(entry.detail) : "";
        var by = entry && entry.recorded_by
          ? " · سجّله النظام (" + esc(entry.recorded_by) + ")" : "";
        var duplicate = entry && Number(entry.duplicate_count) > 0
          ? " · duplicate/redelivery ×" + Number(entry.duplicate_count) +
            " — أول إيصال محفوظ" +
            (entry.last_duplicate_at
              ? " · آخر إعادة " + fmtDate(entry.last_duplicate_at) : "")
          : "";
        return '<li><b>' + esc(member.name) + "</b>: " +
          esc(member.label) + when + detail + by + duplicate + "</li>";
      }).join("");
      return '<details class="attach-receipt">' +
        '<summary><span class="attach-receipt-tag">استلام نظامي</span> ' +
        '<b dir="ltr">' + esc(a.filename || "مرفق") + "</b> · " +
        esc(mod.humanSize(a.size_bytes)) + ' · <code dir="ltr" title="' +
        esc(a.sha256 || "") + '">' + esc(mod.shortDigest(a.sha256)) +
        "</code> — " + esc(summary.line) + "</summary>" +
        "<ul>" + details + "</ul>" +
        '<p class="hint">سطر مولّد من النظام لكل مرفق وعضو، وحالة ' +
        "التسليم وحدها لا تعني أن العضو شاهد أو قرأ؛ الإثبات رده " +
        "بتفصيلة من المحتوى مع اسم الملف.</p></details>";
    }).join("");
  }
  function renderMessages(scrollBottom) {
    var box = $("messages");
    var prevTop = box.scrollTop;
    var msgs = state.messages.filter(function (m) {
      if (m.roomId !== state.roomId) return false;
      // إخفاء رسائل حالة التوجيه القديمة الطويلة من العرض: شرائح
      // التسليم تحت كل رسالة هي الدليل، ولا حاجة لفقاعة نظام بعد
      // كل إرسال. الصفوف باقية في قاعدة البيانات كما هي.
      if (m.senderType === "system" && m.routingStatus === "حالة التوجيه" &&
          /^(اتسجلت رسالتك|رسالتك اتسجلت)/.test(m.body || "")) return false;
      // إخفاء رسالة طلب ملخص الجلسة الداخلية: دي تعليمة تشغيل
      // للمنسق مش رسالة للعرض، والملخص نفسه بيظهر كرسالة عادية.
      if (m.senderType === "system" &&
          (m.routingStatus === "طلب ملخص جلسة" ||
           /^\[طلب ملخص جلسة أعضاء\]/.test(m.body || ""))) return false;
      return true;
    });
    if (!msgs.length) {
      box.innerHTML = '<div class="msg msg-system"><div class="msg-body">الغرفة دي فاضية لسه. اكتب أول رسالة تحت واختار مين يرد.</div></div>';
      return;
    }
    var roomMsgIds = {};
    msgs.forEach(function (m) { roomMsgIds[m.id] = true; });
    var workingSeats = [];
    state.deliveries.forEach(function (d) {
      if (!roomMsgIds[d.messageId]) return;
      if (d.status !== "processing" && d.status !== "pending" && d.status !== "notified") return;
      if (workingSeats.indexOf(d.seatId) === -1) workingSeats.push(d.seatId);
    });
    var typingHtml = workingSeats.length
      ? '<div class="typing-indicator" aria-live="polite">' +
        workingSeats.map(function (id) {
          var seat = seatById(id);
          return '<span class="typing-who"><span class="delivery-dot" style="background:' +
            esc(seat ? seat.color : "#888") + '"></span>' +
            esc(seat ? seat.name : id) + ' بيشتغل دلوقتي</span>';
        }).join("") +
        '<span class="typing-dots"><i></i><i></i><i></i></span></div>'
      : "";
    box.innerHTML = msgs.map(function (m) {
      var seat = m.senderType === "agent" ? seatById(m.senderId) : null;
      var color = m.senderType === "ali" ? "#93c5fd"
        : seat ? seat.color : "var(--muted)";
      var cls = m.senderType === "ali" ? "msg msg-ali"
        : m.senderType === "system" ? "msg msg-system" : "msg msg-agent";
      var style = m.senderType === "agent" && seat
        ? ' style="border-inline-start:4px solid ' + esc(seat.color) + '"' : "";
      var recipients = (m.recipients || []).map(function (id) {
        var s = seatById(id);
        return s ? s.name : id;
      });
      var wakeHtml = suggestionWakeCardHtml(m);
      if (wakeHtml) cls += " msg-suggestion-wake";
      return '<article class="' + cls +
        (m.id === searchHighlightId ? " is-search-hit" : "") +
        '" data-message-id="' + esc(m.id) + '"' + style + ">" +
        '<div class="msg-name"><span style="color:' + esc(color) + '">' + esc(m.senderName) + "</span>" +
        (recipients.length ? '<span class="hint">إلى: ' + esc(recipients.join("، ")) + "</span>" : "") +
        "</div>" +
        (wakeHtml || (m.senderType === "agent"
          ? agentBodyHtml(visualBodyParts(artifactDisplayBody(m)).display)
          : plainBodyHtml(visualBodyParts(artifactDisplayBody(m)).display))) +
        artifactMessageCardHtml(m) +
        messageAttachmentsHtml(m) +
        messageVisualHtml(m.body) +
        deliveryChipsHtml(m) +
        attachmentReceiptsHtml(m) +
        '<div class="msg-meta"><time>' + esc(fmtDate(m.createdAt)) + "</time>" +
        (m.routingStatus ? '<span class="routing-chip">' + esc(m.routingStatus) + "</span>" : "") +
        (m.senderType === "ali"
          ? '<button type="button" class="packet-link" data-packet-msg="' + esc(m.id) + '">حزمة تسليم</button>'
          : "") +
        "</div></article>";
    }).join("") + typingHtml;
    enhanceMarkdown(box);
    hydrateMessageAttachments(box);
    box.scrollTop = scrollBottom ? box.scrollHeight : prevTop;
  }

  // رسالة نظام واحدة صادقة بعد رسالة Ali: لا ادعاء تنبيه أو وصول
  // لأي عضو؛ الدليل هو شرائح حالة التسليم تحت الرسالة نفسها، وهي
  // تتحدث لحظيًا من صفوف message_deliveries على الخادم.
  function routingNotices(recipients) {
    // لا فقاعة نظام بعد كل رسالة: شرائح التسليم تحت الرسالة نفسها
    // تقول الحالة بصدق (في الانتظار/بيرد/رد/فشل/غير موصول). تنبيه
    // واحد قصير فقط لو الرسالة بلا مستلمين أصلًا.
    if (!recipients.length) {
      return ["من غير مستلمين — اختار عضو أو اعمل منشن لو عايز رد."];
    }
    return [];
  }

  // ---------- حزم التسليم العامة ----------
  function packetMemoryContext(room, seat) {
    var selector = window.HQRoomMemoryContext;
    if (!selector || !selector.selectRoomMemoryContext) {
      return "ذاكرة الغرفة المعتمدة: وحدة حد السياق غير محملة في هذه الحزمة؛ لا تفترض أي ذاكرة غير مذكورة هنا.";
    }
    var channel = seat && (seat.id === "instinct" || seat.id === "instinct-2")
      ? "instinct"
      : seat && seat.id === "antigravity" ? "antigravity"
      : seat && seat.id === "gemini" ? "gemini"
      : seat && seat.id === "muse" ? "muse" : "packet";
    var items = (state.roomMemory || []).filter(function (m) {
      return room && m.roomId === room.id;
    });
    /* المحدد نفسه يرفض proposed/rejected؛ الفلتر هنا للنطاق فقط.
     * لا ملخص تلقائي: اختيار/تكرار/قص معلّم داخل حد القناة فقط. */
    return selector.selectRoomMemoryContext(items, {
      channel: channel,
      includeEmptyNotice: true
    }).text;
  }

  function buildPacket(room, seat, title, body, criteria, task) {
    return [
      "حزمة من مقر فريق AI — غرفة «" + (room ? room.name : "المجلس العام") + "»",
      "إلى: " + seatLabel(seat) + " (" + seat.role + ")",
      "هوية المستلم: هذا الحساب بعينه، لا أي حساب آخر بنفس الخدمة. ابدأ ردك بتعريف نفسك بهذا الاسم والمنشن حتى يُسجَّل الرد لصاحبه الصحيح.",
      "من: Muse، الرئيس والمنسق، نيابة عن Ali صاحب المقر",
      "",
      "سياق المشروع:",
      room ? room.description : "",
      room && room.goal ? "الهدف: " + room.goal : "",
      room && room.rules ? "قواعد الغرفة: " + room.rules : "",
      "",
      packetMemoryContext(room, seat),
      "",
      "المطلوب: " + title,
      body || "(لا تفاصيل إضافية)",
      "",
      "معايير القبول:",
      criteria || "(لم تُحدد بعد — اقترح معايير قابلة للتحقق في ردك)",
      "",
      task ? "نطاق المهمة وبوابة الاعتماد:" : "",
      task ? "- النوع: " + (task.scopeKind === "execution" ? "تنفيذ" : "داخلية آمنة داخل المقر") +
        " · نسخة النطاق: " + (task.scopeVersion || 1) +
        " · حالة الاعتماد: " + approvalStatusLabel(task) : "",
      task ? "- الفولدر الدقيق: " + (task.workspacePath || "لا فولدر") +
        " · الوصول: " + workspaceAccessLabel(task.workspaceAccess) : "",
      task ? "- الملفات/النطاق: " + (task.scopeFiles || "غير مذكورة") : "",
      task ? "- فعل خارجي معتمد في البطاقة: " + (task.externalActions || "لا إرسال ولا نشر ولا دفع ولا تغيير حساب") : "",
      task ? "- النتيجة المتوقعة: " + (task.expectedResult || "غير مذكورة") : "",
      task ? "- المراجع المستقل: " + seatName(task.reviewerSeatId) +
        " · حالة المراجعة: " + reviewStatusLabel(task) : "",
      task ? "- أي فولدر جديد أو نطاق أوسع أو خطوة خارجية إضافية يوقف التنفيذ فورًا ويحتاج بطاقة اعتماد جديدة من Ali؛ لا allow-always." : "",
      task ? "- الاستلام بقفل lease عبر الجسر، وتسليم النتيجة بمرجع artifact ونسخة/بصمة دقيقة، وGO المراجع المستقل على نفس النسخة فقط." : "",
      "",
      "قواعد ملزمة في أي مشروع:",
      "1. مخرجاتك مقترح يراجعه Muse ويعتمده Ali قبل أي نشر أو إرسال أو تنفيذ خارجي. لا تنفذ شيئًا حيًا بنفسك.",
      "2. لا تطلب ولا تستخدم أي أسرار أو مفاتيح أو كلمات مرور، ولا تقترح أي خدمة مدفوعة أو تتطلب بطاقة دفع.",
      "3. ميّز بوضوح بين ما تحققت منه فعلًا وما هو افتراض أو اقتراح، ولا تختلق معلومة غير موثقة.",
      "4. إن نقصتك معلومة لازمة، اسأل عنها صراحة بدل تخمينها.",
      "",
      "صيغة الرد المطلوبة (سيظهر ردك في شات الغرفة باسمك):",
      "- الخلاصة في سطرين.",
      "- ما تقترحه أو نفذته بالتفصيل، خطوة خطوة.",
      "- كيف تحققت أن معايير القبول متحققة، أو ما الذي لم تستطع التحقق منه.",
      "- المخاطر أو البدائل التي يجب أن يعرفها Ali قبل الاعتماد.",
      "- سؤال واحد إن وجد ما يوقفك."
    ].filter(function (line) { return line !== ""; }).join("\n");
  }

  function showMessagePacket(text, seat) {
    var room = currentRoom();
    var hint = $("messagePacketHint");
    $("messagePacketText").value = buildPacket(room, seat, "رسالة Ali في الشات", text, "");
    hint.classList.remove("is-success", "is-error");
    hint.textContent = "حزمة جاهزة للتسليم إلى " + seat.name + " بطريقته: " + methodLabel(seat) + ".";
    $("messagePacketBox").hidden = false;
    $("cancelMessagePacketBtn").focus({ preventScroll: true });
  }

  // إلغاء الحزمة يخفي الدرج ويمسح نص الحزمة فقط: لا نسخ، لا إرسال،
  // ولا مساس بمسودة Ali في الكومبوزر؛ التركيز يرجع لها كما كانت.
  function closeMessagePacket() {
    var box = $("messagePacketBox");
    if (!box || box.hidden) return false;
    box.hidden = true;
    $("messagePacketText").value = "";
    var hint = $("messagePacketHint");
    hint.textContent = "";
    hint.classList.remove("is-success", "is-error");
    $("composerText").focus({ preventScroll: true });
    return true;
  }

  // ---------- المهام ----------
  function seatOptions(selected, includeEmpty) {
    var html = includeEmpty ? '<option value="">— بلا إسناد —</option>' : "";
    if (selected && !isActiveSeatId(selected)) {
      html += '<option value="" selected>اختر عضوًا نشطًا — الإسناد التاريخي لم يعد متاحًا</option>';
    }
    return html + selectableSeats().map(function (s) {
      return '<option value="' + esc(s.id) + '"' + (s.id === selected ? " selected" : "") + ">" + esc(seatLabel(s)) + "</option>";
    }).join("");
  }
  function roomOptions(selected, includeAll) {
    var html = includeAll ? '<option value="الكل"' + (selected === "الكل" ? " selected" : "") + ">كل الغرف</option>" : "";
    return html + state.projects.map(function (p) {
      return '<option value="' + esc(p.id) + '"' + (p.id === selected ? " selected" : "") + ">" + esc(p.name) + "</option>";
    }).join("");
  }
  function taskOptions(selected) {
    return state.tasks.map(function (t) {
      var room = roomById(t.roomId);
      return '<option value="' + esc(t.id) + '"' + (t.id === selected ? " selected" : "") + ">" +
        esc(t.title) + (room ? " — " + esc(room.name) : "") + "</option>";
    }).join("");
  }
  function statusChip(status) {
    var cls = status === "منجزة" ? "status-chip status-done"
      : status === "بانتظار الاعتماد" ? "status-chip status-approval" : "status-chip";
    return '<span class="' + cls + '">' + esc(status) + "</span>";
  }
  function renderTaskFilters() {
    var all = ["الكل"].concat(TASK_STATUSES);
    $("taskFilters").innerHTML = all.map(function (f) {
      return '<button type="button" class="filter-btn' + (state.taskStatusFilter === f ? " is-active" : "") +
        '" data-filter="' + esc(f) + '">' + esc(f) + "</button>";
    }).join("");
  }
  function seatName(seatId) {
    var seat = seatById(seatId);
    return seat ? seatLabel(seat) : (seatId || "غير محدد");
  }
  function workspaceAccessLabel(access) {
    return access === "read" ? "قراءة فقط"
      : access === "edit" ? "قراءة وتعديل" : "لا وصول ملفات";
  }
  function approvalStatusLabel(task) {
    if (!task || task.scopeKind !== "execution" && !task.workspacePath &&
        (!task.workspaceAccess || task.workspaceAccess === "none") && !task.externalActions) {
      return "لا اعتماد لازم: داخلية آمنة";
    }
    var map = {
      pending: "بانتظار اعتماد Ali",
      approved: "معتمدة مرة واحدة لنسخة النطاق " + (task.scopeVersion || 1),
      changes_requested: "طلب Ali تعديل النطاق",
      rejected: "رفض Ali هذا النطاق",
      not_required: "لا اعتماد لازم"
    };
    return map[task.approvalStatus] || task.approvalStatus || "غير معروفة";
  }
  function reviewStatusLabel(task) {
    var map = {
      not_started: "لم تبدأ",
      pending: "بانتظار مراجع مستقل",
      go: "GO على النسخة الحالية",
      no_go: "NO-GO على النسخة الحالية"
    };
    return map[task && task.reviewStatus] || "لم تبدأ";
  }
  // عرض مختصر افتراضيًا بطلب Ali: سطر صغير بالحالة والمنفذ
  // والمراجع والنسخة وأول ١٢ حرفًا من البصمة وGO/NO-GO، وكل
  // التفاصيل والأدلة الخام والبصمة الكاملة داخل «التفاصيل» مطوية.
  function compactSeatName(seatId) {
    var seat = seatById(seatId);
    return seat ? seat.name : (seatId || "غير محدد");
  }
  function shortDigest(value) {
    var digest = String(value || "");
    if (/^sha256:[0-9a-f]{64}$/.test(digest)) return digest.slice(7, 19) + "…";
    return digest ? digest.slice(0, 12) + "…" : "بلا بصمة";
  }
  function digestChip(value, label) {
    return '<span class="compact-item">' + esc(label || "بصمة") +
      ' <code class="digest-short" dir="ltr" title="' + esc(value || "") + '">' +
      esc(shortDigest(value)) + "</code></span>";
  }
  function compactLineHtml(items) {
    return '<p class="compact-line">' + items.filter(Boolean).join(
      '<span class="compact-sep" aria-hidden="true">·</span>') + "</p>";
  }
  function compactDetailsHtml(innerHtml, label) {
    return '<details class="compact-details"><summary>' +
      esc(label || "التفاصيل") + "</summary>" + innerHtml + "</details>";
  }
  // مؤشر بصري صغير في السطر المختصر؛ manifest كامل في التفاصيل.
  // «بصري» تعني سكرين إلزاميًا مع النص، لا أن العضو رآه فعلًا:
  // الرؤية تصريح المراجع وترديد بصمة الصورة عند GO.
  function visualChip(item) {
    if (!item || !item.visualRequired) return "";
    var v = item.visualEvidence || {};
    var images = Array.isArray(v.images) && v.images.length ? v.images : [v];
    var mod = visualModule();
    var source = mod && v.images ? mod.uploadState(v).sourceLabel
      : "Muse يرفع افتراضيًا";
    var title = "حزمة بصرية · " + source + " · " + images.length + " صورة" +
      images.map(function (image) {
        return " · " + (image.filename || "سكرين") + " " +
          (image.width || "?") + "x" + (image.height || "?") + " " +
          (image.sha256 || "");
      }).join("");
    return '<span class="compact-item visual-chip" title="' + esc(title) +
      '">بصري</span>';
  }
  function visualManifestText(item) {
    if (!item || !item.visualRequired) return "لا حزمة بصرية؛ مهمة نصية";
    var v = item.visualEvidence;
    if (!v) return "بصرية مطلوبة لكن manifest غير مقروء؛ لا GO بصري من نص وحده";
    var mod = visualModule();
    var manifest = mod ? mod.normalizeManifest(v) : v;
    var state = mod ? mod.uploadState(manifest) : null;
    var attempts = manifest.upload_attempts || [];
    var lines = [
      "المصدر: " + (state ? state.sourceLabel : manifest.source || "غير مذكور") +
        " · طريقة الالتقاط: " + (manifest.capture_method || "غير مذكورة") +
        " · محاولات موثقة: " + attempts.length +
        (state ? " (فشل مميز " + state.distinctFailureCount + ")" : ""),
      attempts.length
        ? "أسباب المحاولات: " + attempts.map(function (attempt) {
            return attempt.attempted_at + " " + attempt.method + " " +
              attempt.outcome + (attempt.reason ? " — " + attempt.reason : "");
          }).join(" | ")
        : "لا محاولات فشل موثقة؛ نجاح Muse الأول لا يطلب Ali."
    ];
    (manifest.images || []).forEach(function (image, index) {
      lines.push(
        "صورة " + (index + 1) + ": " + (image.filename || "بلا اسم") +
        " · " + (image.width || "?") + "x" + (image.height || "?") + "px" +
        " · " + (image.size_bytes || "?") + " bytes" +
        " · مرجع خاص " + (image.screenshot_ref || "غير مذكور") +
        " · بصمة كاملة " + (image.sha256 || "غير مذكورة") +
        " · viewport " + (image.viewport
          ? image.viewport.width + "x" + image.viewport.height : "غير مذكور") +
        " · جهاز " + (image.device_profile || "غير مذكور") +
        " · DPR " + (image.device_pixel_ratio || "?") +
        " · zoom " + (image.zoom_percent || "?") + "%" +
        " · شاشة/حالة " + (image.screen_state || image.route_state || "غير مذكورة") +
        " · تركيز " + (image.focus_point
          ? image.focus_point.x + "," + image.focus_point.y : "غير مذكور") +
        " — " + (image.focus_notes || "غير مذكور") +
        " · قبل/بعد " + (image.comparison_role || "single") +
        (image.pair_id ? " pair " + image.pair_id : "") +
        " · معيار بكسل: " + (image.pixel_acceptance || "غير مذكور") +
        " · نسخة مهمة/صورة: " + (image.task_version || "?") + "/" +
          (image.image_version || "?") +
        " · التقطت " + (image.captured_at || "غير مذكور") +
        " · ما خارج النطاق: " + (image.out_of_scope || "غير مذكور") +
        " · الممنوع لمسه: " + (image.do_not_touch || "غير مذكور")
      );
    });
    lines.push(item.visualSeenSha256
      ? "صرح المراجع برؤيتها وردد " + item.visualSeenSha256
      : "لم يصرح مراجع برؤيتها بعد؛ لا GO بصري من النص وحده");
    return lines.join("\n");
  }
  function reviewDecisionChip(task) {
    if (task.reviewStatus === "go") {
      return '<span class="compact-item review-go">GO ✓</span>';
    }
    if (task.reviewStatus === "no_go") {
      return '<span class="compact-item review-no-go">NO-GO ✕</span>';
    }
    if (task.reviewStatus === "pending") {
      return '<span class="compact-item">بانتظار مراجعة</span>';
    }
    return "";
  }
  function taskCompactLineHtml(task) {
    return compactLineHtml([
      '<span class="compact-item">المنفذ: ' +
        esc(compactSeatName(task.artifactSubmittedBySeatId || task.claimedBySeatId || task.assignee)) + "</span>",
      '<span class="compact-item">المراجع: ' + esc(compactSeatName(task.reviewerSeatId)) + "</span>",
      task.artifactVersion
        ? '<span class="compact-item">نسخة <code dir="ltr">' +
          esc(task.artifactVersion) + "</code></span>" : "",
      visualChip(task),
      task.artifactRef ? digestChip(task.artifactDigest, "بصمة المحتوى") : "",
      task.reviewPackageId
        ? '<span class="compact-item">حزمة مسجلة <code class="digest-short" dir="ltr" title="' +
          esc(task.reviewPackageDigest || "") + '">' +
          esc(shortDigest(task.reviewPackageDigest)) + "</code></span>"
        : (task.artifactRef
          ? '<span class="compact-item">حزمة غير مسجلة بعد</span>' : ""),
      reviewDecisionChip(task)
    ]);
  }
  function taskScopeHtml(task) {
    var claim = task.claimedBySeatId
      ? seatName(task.claimedBySeatId) + " · نسخة قفل " + (task.claimVersion || 0) +
        " · lease حتى " + fmtDate(task.claimExpiresAt) +
        (Date.parse(task.claimExpiresAt || "") > Date.now() ? " (سارٍ)" : " (منتهٍ، يمكن استلام جديد)")
      : "غير مستلمة بقفل الآن";
    var artifact = task.artifactRef
      ? task.artifactRef + " · نسخة " + (task.artifactVersion || "غير مذكورة") +
        " · بصمة محتوى كاملة " + (task.artifactDigest ||
          "غير مسلمة — نسخة قديمة بلا بصمة؛ إعادة التسليم بالبصمة قبل أي مراجعة جديدة") +
        " · سلّمها " + seatName(task.artifactSubmittedBySeatId) +
        (task.artifactSubmittedAt ? " في " + fmtDate(task.artifactSubmittedAt) : "")
      : "لا نتيجة مسلمة بعد";
    var distributor = task.distributedBySeatId
      ? seatName(task.distributedBySeatId) +
        (task.distributedBySeatId === "muse" ? " الرئيس" : "") +
        (task.distributionKind === "president_internal"
          ? " · توزيع داخلي مباشر"
          : task.distributionKind === "proposal"
            ? " · اقتراح اعتمده Ali وحُوّل لبطاقة" : "")
      : "Ali";
    var rows = [
      ["أنشأها / وزّعها", distributor +
        (task.createdBySeatId && task.createdBySeatId !== task.distributedBySeatId
          ? " · المنشئ " + seatName(task.createdBySeatId) : "")],
      ["نوع المهمة", task.scopeKind === "execution"
        ? "تنفيذ يحتاج اعتماد Ali مرة واحدة" : "داخلية آمنة: نقاش/بحث/اقتراح داخل المقر"],
      ["نسخة النطاق", String(task.scopeVersion || 1)],
      ["حالة الاعتماد", approvalStatusLabel(task) +
        (task.approvalNote ? " · ملاحظة Ali: " + task.approvalNote : "")],
      ["الفولدر الدقيق", task.workspacePath || "لا فولدر"],
      ["قراءة أم تعديل", workspaceAccessLabel(task.workspaceAccess)],
      ["الملفات / النطاق", task.scopeFiles || "غير مذكورة"],
      ["إرسال/نشر/دفع/حساب خارجي", task.externalActions ||
        "لا إرسال ولا نشر ولا دفع ولا تغيير حساب"],
      ["النتيجة المتوقعة", task.expectedResult || "غير مذكورة"],
      ["المنفذ المسند", seatName(task.assignee)],
      ["الاستلام والقفل", claim],
      ["النتيجة المسلمة", artifact],
      ["ملخص النتيجة", task.resultSummary || "لا ملخص بعد"],
      ["المراجع المستقل", seatName(task.reviewerSeatId)],
      ["الموعد المقترح", task.dueAt ? fmtDate(task.dueAt) : "غير محدد"],
      ["lease مقترح", task.suggestedLeaseSeconds
        ? task.suggestedLeaseSeconds + " ثانية عند الاستلام" : "غير محدد"],
      ["شروط الإيقاف", task.stopConditions || "غير مذكورة"],
      ["الأدلة المطلوبة", task.evidenceRequired || "غير مذكورة"],
      ["الحزمة البصرية", visualManifestText(task)],
      ["الإلغاء", task.cancelledAt
        ? "ملغاة في " + fmtDate(task.cancelledAt) +
          (task.cancellationReason ? " · " + task.cancellationReason : "")
        : "غير ملغاة"],
      ["حزمة المراجعة المسجلة", task.reviewPackageId
        ? task.reviewPackageId + " · بصمة حزمة كاملة " +
          (task.reviewPackageDigest || "غير مذكورة")
        : "لا حزمة مسجلة بعد؛ المراجعة عبر الجسر مرفوضة حتى توليدها وتسجيلها"],
      ["حالة المراجعة", reviewStatusLabel(task) +
        (task.reviewedBySeatId ? " · راجعها " + seatName(task.reviewedBySeatId) : "") +
        (task.reviewedArtifactVersion
          ? " · نسخة مراجعة " + task.reviewedArtifactVersion : "") +
        (task.reviewedArtifactDigest
          ? " · بصمة محتوى مرددة كاملة " + task.reviewedArtifactDigest : "") +
        (task.reviewedPackageId
          ? " · حزمة الحكم " + task.reviewedPackageId +
            " بصمتها " + (task.reviewedPackageDigest || "") : "") +
        (task.reviewNote ? " · ملاحظة: " + task.reviewNote : "")]
    ];
    return '<dl class="task-scope-grid">' + rows.map(function (row) {
      return "<div><dt>" + esc(row[0]) + "</dt><dd>" + esc(row[1]) + "</dd></div>";
    }).join("") + "</dl>";
  }
  function seatNamesById() {
    var out = {};
    activeSeats().forEach(function (seat) { out[seat.id] = seat.name; });
    return out;
  }

  function taskEvidenceHtml(task) {
    if (!state.taskEvidenceAvailable) {
      return '<section class="task-evidence task-evidence-unavailable" aria-label="سجل الأدلة الخام">' +
        '<h4>سجل الأدلة الخام</h4>' +
        '<p>سجل الأدلة الخام غير مفعّل بعد في قاعدة البيانات. طبّق ' +
        '<code>supabase/task-evidence.sql</code> في مشروع ai-team-hq أولًا؛ ' +
        'حتى ذلك لا تُولَّد حزمة مراجعة تدّعي أنها خام، وأي سرد سابق يبقى سردًا لا دليلًا خامًا.</p>' +
        (state.taskEvidenceError
          ? '<p class="hint">سبب القراءة الحالي: ' + esc(state.taskEvidenceError) + '</p>' : '') +
        '</section>';
    }
    var events = window.HQTaskEvidence
      ? window.HQTaskEvidence.eventsForTask(state.taskEvidence, task.id)
      : state.taskEvidence.filter(function (event) {
          return event.taskId === task.id || event.attemptedTaskId === task.id;
        });
    var names = seatNamesById();
    var items = events.map(function (event) {
      var line = window.HQTaskEvidence
        ? window.HQTaskEvidence.formatEvidenceEvent(event, names)
        : [event.occurredAt, event.actorSeatId, event.action, event.outcome, event.errorCode]
            .filter(Boolean).join(" · ");
      return '<li class="task-evidence-event evidence-' + esc(event.outcome || "unknown") + '">' +
        '<span class="evidence-outcome">' +
        esc(event.outcome === "rejected" ? "رفض" : event.outcome === "success" ? "نجاح" : event.outcome || "") +
        '</span><span>' + esc(line) + '</span></li>';
    }).join("");
    var latest = events.length ? events[events.length - 1] : null;
    return '<details class="task-evidence">' +
      '<summary>الأدلة الخام (' + events.length + ' حدث)' +
      (latest ? ' · آخرها ' + esc(latest.action || "") + " " +
        esc(latest.outcome === "rejected" ? "رفض" : "نجاح") : "") +
      ' — التفاصيل والتواقيت داخل</summary>' +
      (events.length
        ? '<ol class="task-evidence-list">' + items + '</ol>'
        : '<p class="hint">لا أحداث أدلة مسجلة لهذه المهمة بعد. غياب الحدث ليس دليل نجاح أو رفض.</p>') +
      '<p class="hint">سجل نظام داخلي append-only، لا توقيع تشفيري مستقل. ' +
      'هوية Instinct ما زالت بسر عائلة جسر مشترك حتى فصل الأسرار.</p>' +
      '</details>';
  }

  function generateEvidencePacket(task) {
    var textEl = $("packetText");
    var hint = $("copyHint");
    if (!task) {
      if (hint) hint.textContent = "اختر مهمة أولًا لتوليد طلب مراجعة بالأدلة الخام.";
      return;
    }
    if (!state.taskEvidenceAvailable || !window.HQTaskEvidence) {
      if (textEl) textEl.value =
        "سجل الأدلة الخام غير مفعّل بعد. طبّق supabase/task-evidence.sql في مشروع ai-team-hq أولًا. " +
        "لم تُولَّد حزمة مراجعة خام، وأي نص آخر عن المحاولات يبقى سردًا لا دليلًا خامًا.";
      if (hint) hint.textContent = "الأدلة الخام غير مفعّلة؛ لا حزمة خام قبل تطبيق الترحيل.";
      return;
    }
    try {
      var room = state.projects.filter(function (project) {
        return project.id === task.roomId;
      })[0] || { id: task.roomId, name: task.roomId };
      var packet = window.HQTaskEvidence.buildReviewEvidencePacket({
        evidenceAvailable: true,
        task: task,
        room: room,
        events: state.taskEvidence,
        seatNames: seatNamesById()
      });
      if ($("packetTask")) $("packetTask").value = task.id;
      if (task.reviewerSeatId && $("packetSeat")) $("packetSeat").value = task.reviewerSeatId;
      if (textEl) textEl.value = packet;
      if (hint) hint.textContent =
        "اتولد نص حزمة الأدلة الخام (غير مسجلة بعد). قبل إرسالها للمراجع يسجلها Muse عبر الجسر بحدث review_package_generated ويرجع package_id وبصمة الحزمة؛ المراجعة بلا تسجيل أو بنص معدل بعد التوليد مرفوضة. الوقائع منفصلة عن ملخص المنفذ.";
    } catch (err) {
      if (textEl) textEl.value = String((err && err.message) || err || "تعذر توليد حزمة الأدلة.");
      if (hint) hint.textContent = "لم تُولَّد حزمة خام.";
    }
  }

  function approvalCardHtml(task) {
    var room = roomById(task.roomId);
    var scopeEssence = (task.workspacePath
      ? workspaceAccessLabel(task.workspaceAccess) + " · " + task.workspacePath
      : "لا فولدر") + " · " + (task.externalActions
        ? "فعل خارجي: " + task.externalActions
        : "لا فعل خارجي");
    return '<article class="approval-card compact-card" data-approval-task="' + esc(task.id) + '">' +
      '<div class="task-top"><h4>' + esc(task.title) + "</h4><span>" +
      (room ? '<span class="room-tag">' + esc(room.name) + "</span> " : "") +
      '<span class="status-chip status-approval">نسخة نطاق ' + esc(task.scopeVersion || 1) +
      "</span></span></div>" +
      compactLineHtml([
        '<span class="compact-item">' + esc(approvalStatusLabel(task)) + "</span>",
        '<span class="compact-item">المنفذ: ' + esc(compactSeatName(task.assignee)) + "</span>",
        '<span class="compact-item">المراجع: ' + esc(compactSeatName(task.reviewerSeatId)) + "</span>",
        '<span class="compact-item compact-scope">' + esc(scopeEssence) + "</span>"
      ]) +
      compactDetailsHtml(
        (task.description ? "<p>" + esc(task.description) + "</p>" : "") +
        (task.criteria ? '<p class="criteria"><b>معايير القبول:</b> ' + esc(task.criteria) + "</p>" : "") +
        taskScopeHtml(task) +
        taskEvidenceHtml(task),
        "التفاصيل: النطاق الكامل والأدلة") +
      '<label>ملاحظة قرارك (اختيارية)' +
      '<input data-approval-note maxlength="2000" placeholder="سبب الاعتماد أو التعديل المطلوب أو الرفض"></label>' +
      '<div class="approval-actions">' +
      '<button type="button" class="btn btn-ok btn-small" data-approval-act="approve_once">اعتمد مرة</button>' +
      '<button type="button" class="btn btn-ghost-light btn-small" data-approval-act="edit">عدّل</button>' +
      '<button type="button" class="btn btn-bad btn-small" data-approval-act="reject">ارفض</button>' +
      "</div>" +
      '<p class="hint">«اعتمد مرة» يغطي النطاق المكتوب في التفاصيل ونسخته فقط. أي فولدر جديد أو نطاق أوسع أو خطوة خارجية إضافية يوقف التنفيذ ويحتاج اعتمادًا جديدًا.</p>' +
      "</article>";
  }

  // لوحة المهام أكورديون 3 أقسام: إنشاء المهمة هو الأساس والمفتوح
  // افتراضيًا، وفتح قسم يقفل السابق تلقائيًا فلا زحمة ولا نزول طويل.
  // العدّادات من بيانات المهام/المقترحات الحالية نفسها، بلا أرقام مخترعة.
  var TASKS_ACC_SECTIONS = ["create", "work", "proposals"];
  function tasksAccordionCounts(tasks, proposals, suggestions) {
    var allTasks = Array.isArray(tasks) ? tasks : [];
    var allProposals = Array.isArray(proposals) ? proposals : [];
    var allSuggestions = Array.isArray(suggestions) ? suggestions : [];
    var runningStatuses = ["جديدة", "مسندة", "قيد التنفيذ", "بانتظار الرد"];
    return {
      pendingApproval: allTasks.filter(function (t) {
        return t.approvalStatus === "pending";
      }).length,
      running: allTasks.filter(function (t) {
        return runningStatuses.indexOf(t.status) !== -1 &&
          t.approvalStatus !== "pending";
      }).length,
      awaitingAli: allProposals.filter(function (p) {
        return p.status === "awaiting_ali";
      }).length + allSuggestions.filter(function (r) {
        return r.status === "awaiting_ali";
      }).length,
      awaitingPresident: allProposals.filter(function (p) {
        return p.status === "awaiting_president";
      }).length + allSuggestions.filter(function (r) {
        return r.status === "awaiting_president";
      }).length
    };
  }
  function updateTasksAccordionCounts() {
    var counts = tasksAccordionCounts(state.tasks, state.taskProposals, state.suggestionRequests);
    var work = $("tasksAccWorkCount");
    if (work) work.textContent = "مستني اعتمادك: " + counts.pendingApproval +
      " · جارية: " + counts.running;
    var proposals = $("tasksAccProposalsCount");
    if (proposals) proposals.textContent = counts.awaitingAli
      ? "مستني قرارك: " + counts.awaitingAli +
        " · عند الرئيس: " + counts.awaitingPresident
      : "منتظرة: " + counts.awaitingPresident;
    return counts;
  }
  function openTasksSection(name) {
    if (TASKS_ACC_SECTIONS.indexOf(name) === -1) name = "create";
    TASKS_ACC_SECTIONS.forEach(function (key) {
      var btn = document.querySelector('[data-tasks-acc="' + key + '"]');
      var body = btn && document.getElementById(btn.getAttribute("aria-controls"));
      var item = btn && btn.closest("[data-tasks-section]");
      var open = key === name;
      if (btn) btn.setAttribute("aria-expanded", open ? "true" : "false");
      if (body) body.hidden = !open;
      if (item) item.classList.toggle("is-open", open);
    });
    return name;
  }
  function renderApprovalInbox() {
    updateTasksAccordionCounts();
    var pending = state.tasks.filter(function (t) { return t.approvalStatus === "pending"; });
    updateTaskDecisionBadge();
    var count = $("approvalInboxCount");
    if (count) count.textContent = pending.length
      ? pending.length + " بطاقة بانتظار قرارك" : "لا بطاقات منتظرة";
    var note = $("taskMigrationNote");
    if (note) {
      var unavailable = auth.mode === "supabase" && state.taskApprovalsAvailable === false;
      note.hidden = !unavailable;
      note.textContent = unavailable
        ? "ترحيل اعتماد المهام غير مطبق بعد على Supabase: الشات والبحث والذاكرة والمهام الداخلية الآمنة تعمل، لكن إنشاء مهمة تنفيذ أو تعديل نطاقها أو تسجيل اعتماد/قفل/مراجعة لن يعمل حتى تطبيق supabase/task-approvals.sql. لن تُنشأ مهمة تنفيذ بلا بوابة."
        : "";
    }
    var list = $("approvalInboxList");
    if (!list) return;
    list.innerHTML = pending.length
      ? pending.map(approvalCardHtml).join("")
      : '<p class="empty">لا مهمة تنفيذ بانتظار اعتمادك دلوقتي. النقاش والاقتراح داخل المقر يمشي عادي، وأي فولدر أو فعل خارجي هيظهر هنا كبطاقة قبل الاستلام.</p>';
  }
  function proposalById(id) {
    return (state.taskProposals || []).filter(function (p) { return p.id === id; })[0] || null;
  }
  function proposalStatusLabel(status) {
    var map = {
      awaiting_president: "عند الرئيس / النائب",
      president_changes_requested: "الرئيس طلب تعديلًا",
      president_rejected: "الرئيس رفضه",
      awaiting_ali: "مستني مراجعة Ali",
      ali_changes_requested: "Ali طلب تعديلًا",
      ali_rejected: "Ali رفضه",
      approved_task_created: "اعتمد وحُوّل لمهمة"
    };
    return map[status] || status || "حالة غير معروفة";
  }
  function updateTaskDecisionBadge() {
    var pendingTasks = state.tasks.filter(function (t) {
      return t.approvalStatus === "pending";
    }).length;
    var pendingProposals = (state.taskProposals || []).filter(function (p) {
      return p.status === "awaiting_ali";
    }).length;
    var pendingSuggestions = (state.suggestionRequests || []).filter(function (r) {
      return r.status === "awaiting_ali";
    }).length;
    var total = pendingTasks + pendingProposals + pendingSuggestions;
    var badge = $("taskApprovalBadge");
    if (badge) {
      badge.hidden = total === 0;
      badge.textContent = total;
      badge.title = pendingTasks + " بطاقة اعتماد مهمة و" + pendingProposals +
        " اقتراح مهمة و" + pendingSuggestions +
        " اقتراح تعديل مستنية قرارك";
    }
  }
  function proposalCheckStatusLabel(status) {
    if (status === "pass") return "ناجح صيغيًا";
    if (status === "fail") return "فاشل";
    if (status === "needs_president") return "الصيغة سليمة — الحكم للرئيس";
    return status || "غير مذكور";
  }
  function proposalVerdictLabel(verdict) {
    if (verdict === "pass") return "ناجح";
    if (verdict === "fail") return "فاشل";
    if (verdict === "na") return "لا ينطبق — بمبرر";
    return verdict || "غير مذكور";
  }
  function proposalCriteriaLabel(key, fallback) {
    var criteria = window.HQTaskProposals && window.HQTaskProposals.CRITERIA;
    var found = criteria && criteria.filter(function (item) {
      return item.key === key;
    })[0];
    return found ? found.label : (fallback || key);
  }
  function proposalEvidenceHtml(proposal) {
    if (!state.taskProposalEvidenceAvailable) {
      return '<section class="proposal-evidence proposal-evidence-unavailable">' +
        '<h4>سجل أدلة الاقتراح الخام</h4><p>سجل أدلة الاقتراحات غير متاح للقراءة الآن؛ ' +
        'لا يُدّعى أن أي سرد هنا دليل خام.' +
        (state.taskProposalEvidenceError
          ? ' سبب القراءة: ' + esc(state.taskProposalEvidenceError) : '') +
        '</p></section>';
    }
    var actionLabels = {
      create: "إنشاء", edit: "تعديل", automated_validation: "تحقق آلي",
      president_review: "مراجعة الرئيس/النائب", ali_decision: "قرار Ali",
      convert: "تحويل لمهمة"
    };
    var events = (state.taskProposalEvidence || []).filter(function (event) {
      return event.proposalId === proposal.id ||
        event.attemptedProposalId === proposal.id;
    }).slice().sort(function (a, b) {
      return String(a.occurredAt).localeCompare(String(b.occurredAt)) ||
        String(a.id).localeCompare(String(b.id));
    });
    var items = events.map(function (event) {
      var actor = event.actorLabel || seatName(event.actorSeatId);
      var line = [
        fmtDate(event.occurredAt) + " القاهرة",
        event.occurredAt ? event.occurredAt + " UTC" : "",
        actor,
        actionLabels[event.action] || event.action,
        event.outcome === "rejected" ? "رفض" : "نجاح",
        event.errorCode ? "كود " + event.errorCode : "",
        event.decision ? "قرار " + event.decision : "",
        event.proposalVersion ? "نسخة " + event.proposalVersion : "",
        event.contentHash ? "بصمة " + event.contentHash.slice(0, 12) + "…" : "",
        event.convertedTaskId ? "مهمة " + event.convertedTaskId : "",
        event.summary || "",
        "حدث " + event.id
      ].filter(Boolean).join(" · ");
      return '<li class="task-evidence-event evidence-' + esc(event.outcome || "unknown") + '">' +
        '<span class="evidence-outcome">' +
        esc(event.outcome === "rejected" ? "رفض" : "نجاح") + '</span><span>' +
        esc(line) + '</span></li>';
    }).join("");
    return '<details class="proposal-evidence">' +
      '<summary>سجل أدلة الاقتراح الخام (' + events.length +
      ' حدث) — تواقيت القاهرة وUTC</summary>' +
      (events.length
        ? '<ol class="task-evidence-list">' + items + '</ol>'
        : '<p class="hint">لا أحداث أدلة مقروءة لهذا الاقتراح بعد؛ غياب الحدث ليس دليل نجاح.</p>') +
      '<p class="hint">سجل نظام داخلي append-only، لا توقيع تشفيري مستقل. ' +
      'داخل عائلة Muse/Instinct ما زال سر الجسر مشتركًا حتى فصل الأسرار، ' +
      'فاستقلال النائب هناك استقلال كرسي وسير عمل لا إثبات حساب كامل.</p></details>';
  }
  function proposalCardHtml(proposal, mode) {
    var room = roomById(proposal.roomId);
    var automated = (proposal.automatedChecks || []).map(function (check) {
      return '<li class="proposal-check check-' + esc(check.status || "unknown") + '">' +
        '<b>' + esc(proposalCriteriaLabel(check.key, check.label)) + '</b>' +
        '<span>' + esc(proposalCheckStatusLabel(check.status)) + '</span>' +
        '<small>' + esc(check.detail || "") + '</small></li>';
    }).join("");
    var presidentChecklist = (proposal.presidentChecklist || []).map(function (item) {
      return '<li class="proposal-check verdict-' + esc(item.verdict || "unknown") + '">' +
        '<b>' + esc(proposalCriteriaLabel(item.key, item.label)) + '</b>' +
        '<span>' + esc(proposalVerdictLabel(item.verdict)) + '</span>' +
        '<small>' + esc(item.note || "") + '</small></li>';
    }).join("");
    var gateExplanation = proposal.proposerSeatId === "muse"
      ? "المقترح هو الرئيس Muse نفسه، فلا يمرر اقتراحه؛ مراجع البوابة نائب مستقل بالكرسي."
      : proposal.gateReviewerSeatId !== "muse"
        ? "مراجع البوابة نائب مستقل لأن الرئيس متعارض مع التنفيذ أو مراجعة النتيجة في هذا الاقتراح."
        : "مراجع البوابة هو الرئيس Muse.";
    var rows = [
      ["المقترح", seatName(proposal.proposerSeatId)],
      ["مراجع البوابة", seatName(proposal.gateReviewerSeatId) + " — " + gateExplanation],
      ["المنفذ المقترح", seatName(proposal.executorSeatId)],
      ["مراجع النتيجة المستقل", seatName(proposal.reviewerSeatId)],
      ["نسخة الاقتراح", String(proposal.proposalVersion || 1)],
      ["بصمة المحتوى", proposal.contentHash || "غير مذكورة"],
      ["نوع النطاق", proposal.scopeKind === "execution"
        ? "تنفيذ يحتاج اعتماد Ali كتاسك" : "داخلي آمن داخل المقر"],
      ["الفولدر الدقيق", proposal.workspacePath || "لا فولدر"],
      ["قراءة أم تعديل", workspaceAccessLabel(proposal.workspaceAccess)],
      ["الملفات / النطاق", proposal.scopeFiles || "غير مذكورة"],
      ["فعل خارجي", proposal.externalActionMode === "declared"
        ? proposal.externalActions
        : "منفي صراحة: لا إرسال ولا نشر ولا دفع ولا تغيير حساب"],
      ["النتيجة المتوقعة", proposal.expectedResult || "غير مذكورة"],
      ["خطة artifact", proposal.artifactPlan || "غير مذكورة"],
      ["المخاطر", proposal.risks || "غير مذكورة"],
      ["الصلاحيات المطلوبة", proposal.permissionsNeeded || "غير مذكورة"],
      ["التكلفة / الوقت", (proposal.costEstimate || "؟") + " / " +
        (proposal.timeEstimate || "؟")],
      ["الاعتماديات", proposal.dependencies || "غير مذكورة"],
      ["الأدلة / المصادر", proposal.evidenceSources || "غير مذكورة"],
      ["الحزمة البصرية", visualManifestText(proposal)],
      ["ما لم يُثبت بعد", proposal.unknowns || "غير مذكور"],
      ["شروط الإيقاف", proposal.stopConditions || "غير مذكورة"],
      ["allow-always", proposal.noAllowAlwaysAck
        ? "لا — اعتماد هذه المهمة ونطاقها ونسختها فقط" : "غير مقر صراحة"],
      ["المهمة المحوّلة", proposal.convertedTaskId || "لا مهمة بعد؛ الاقتراح غير قابل للاستلام"]
    ];
    var presidentHtml = proposal.presidentDecision
      ? '<section class="proposal-president-decision"><h4>حكم الرئيس / النائب: ' +
        esc(proposal.presidentDecision === "pass" ? "تمرر لAli" :
          proposal.presidentDecision === "changes" ? "طلب تعديل" : "رفض") +
        '</h4><p>' + esc(proposal.presidentNote || "بلا ملاحظة") + '</p>' +
        '<p class="hint">على نسخة ' + esc(proposal.presidentReviewedVersion || "؟") +
        ' وبصمة ' + esc(proposal.presidentReviewedHash || "غير مذكورة") +
        (proposal.presidentReviewedAt
          ? ' في ' + esc(fmtDate(proposal.presidentReviewedAt)) : '') +
        '. التمرير ليس اعتماد تنفيذ؛ قرار Ali وحده يحوّل الاقتراح لمهمة.</p>' +
        (presidentChecklist
          ? '<ol class="proposal-checklist">' + presidentChecklist + '</ol>'
          : '<p class="hint">قائمة معايير الرئيس غير مقروءة في هذه النسخة.</p>') +
        '</section>'
      : '<section class="proposal-president-decision"><h4>حكم الرئيس / النائب</h4>' +
        '<p>لسه عند ' + esc(seatName(proposal.gateReviewerSeatId)) +
        '. لم يصل الاقتراح لقرار Ali، ولا يظهر في «مستني اعتمادك» قبل التمرير.</p></section>';
    var aliHtml = proposal.aliDecision
      ? '<section class="proposal-ali-decision"><h4>قرار Ali: ' +
        esc(proposal.aliDecision === "approve" ? "اعتماد كتاسك" :
          proposal.aliDecision === "changes" ? "طلب تعديل" : "رفض") +
        '</h4><p>' + esc(proposal.aliNote || "بلا ملاحظة") + '</p>' +
        '<p class="hint">على نسخة ' + esc(proposal.aliReviewedVersion || "؟") +
        ' وبصمة ' + esc(proposal.aliReviewedHash || "غير مذكورة") +
        (proposal.aliDecidedAt ? ' في ' + esc(fmtDate(proposal.aliDecidedAt)) : '') +
        '.</p></section>'
      : "";
    var actions = mode === "ali" && proposal.status === "awaiting_ali"
      ? '<label>ملاحظة قرارك (إلزامية لطلب التعديل أو الرفض)' +
        '<input data-proposal-note maxlength="4000" ' +
        'placeholder="سبب الاعتماد أو التعديل المطلوب أو الرفض بالضبط"></label>' +
        '<div class="approval-actions proposal-actions">' +
        '<button type="button" class="btn btn-ok btn-small" data-proposal-act="approve">اعتماد كتاسك</button>' +
        '<button type="button" class="btn btn-ghost-light btn-small" data-proposal-act="changes">طلب تعديل</button>' +
        '<button type="button" class="btn btn-bad btn-small" data-proposal-act="reject">رفض</button>' +
        '</div><p class="hint">«اعتماد كتاسك» ينشئ بطاقة مهمة واحدة بنفس النطاق والنسخة، ' +
        'وهو اعتماد المهمة الواحدة نفسه إن كان تنفيذيًا. الضغط المتكرر يرجع نفس البطاقة ولا ينشئ ثانية. ' +
        'طلب التعديل يعيد أي نسخة معدلة لمراجعة الرئيس من جديد.</p>'
      : mode === "president"
        ? '<p class="hint">إشراف فقط: قرار التمرير/التعديل/الرفض يتم من كرسي الرئيس أو النائب عبر الجسر، لا من حساب Ali.</p>'
        : "";
    return '<article class="proposal-card compact-card" data-proposal="' + esc(proposal.id) + '">' +
      '<div class="task-top"><h4>' + esc(proposal.title) + '</h4><span>' +
      (room ? '<span class="room-tag">' + esc(room.name) + '</span> ' : '') +
      '<span class="status-chip status-proposal">' +
      esc(proposalStatusLabel(proposal.status)) + ' · نسخة ' +
      esc(proposal.proposalVersion || 1) + '</span></span></div>' +
      compactLineHtml([
        '<span class="compact-item">' + esc(compactSeatName(proposal.proposerSeatId)) +
          ' ← المنفذ: ' + esc(compactSeatName(proposal.executorSeatId)) + '</span>',
        '<span class="compact-item">المراجع: ' + esc(compactSeatName(proposal.reviewerSeatId)) + '</span>',
        '<span class="compact-item">البوابة: ' + esc(compactSeatName(proposal.gateReviewerSeatId)) + '</span>',
        visualChip(proposal),
        digestChip(proposal.contentHash, "بصمة المحتوى"),
        '<span class="compact-item compact-scope">' +
          esc(proposal.scopeKind === "execution"
            ? "تنفيذ" + (proposal.workspacePath ? " · " + proposal.workspacePath : "") +
              (proposal.externalActionMode === "declared" ? " · فعل خارجي مصرح" : " · لا فعل خارجي")
            : "داخلي آمن · لا فعل خارجي") + '</span>'
      ]) +
      compactDetailsHtml(
        '<p><b>الهدف:</b> ' + esc(proposal.goal) + '</p>' +
        '<p><b>لماذا الآن:</b> ' + esc(proposal.whyNow) + '</p>' +
        '<p>' + esc(proposal.description) + '</p>' +
        '<p class="criteria"><b>معايير القبول القابلة للقياس:</b> ' +
        esc(proposal.acceptanceCriteria) + '</p>' +
        '<dl class="task-scope-grid proposal-scope-grid">' + rows.map(function (row) {
          return '<div><dt>' + esc(row[0]) + '</dt><dd>' + esc(row[1]) + '</dd></div>';
        }).join("") + '</dl>' +
        '<details class="proposal-automated"><summary>التحقق الآلي — صيغ وتعارضات فقط، لا حكم جودة</summary>' +
        (automated
          ? '<ol class="proposal-checklist">' + automated + '</ol>'
          : '<p class="hint">نتيجة التحقق الآلي غير مقروءة؛ لا يُدّعى نجاحها.</p>') +
        '</details>' + presidentHtml + aliHtml + proposalEvidenceHtml(proposal),
        "التفاصيل: الهدف والنطاق والبوابة والأدلة") +
      actions + '</article>';
  }
  function renderProposalInboxes() {
    updateTasksAccordionCounts();
    var proposals = state.taskProposals || [];
    var ali = proposals.filter(function (p) { return p.status === "awaiting_ali"; });
    var president = proposals.filter(function (p) {
      return p.status === "awaiting_president";
    });
    var history = proposals.filter(function (p) {
      return p.status !== "awaiting_ali" && p.status !== "awaiting_president";
    });
    var note = $("proposalMigrationNote");
    if (note) {
      var unavailable = auth.mode === "supabase" &&
        state.taskProposalsAvailable === false;
      note.hidden = !unavailable;
      note.textContent = unavailable
        ? "ترحيل اقتراحات المهام غير مطبق أو غير مقروء بعد: لن تظهر اقتراحات ولن تُنشأ مهمة من اقتراح حتى تطبيق supabase/task-proposals.sql في مشروع ai-team-hq ونشر الجسر. الشات والمهام وبطاقات الاعتماد الحالية لا تتأثر." +
          (state.taskProposalsError ? " سبب القراءة: " + state.taskProposalsError : "")
        : "";
    }
    var aliCount = $("proposalAliInboxCount");
    if (aliCount) aliCount.textContent = ali.length
      ? ali.length + " اقتراح مرّره الرئيس ومستني قرارك" : "لا اقتراحات مستنية قرارك";
    var presidentCount = $("proposalPresidentInboxCount");
    if (presidentCount) presidentCount.textContent = president.length
      ? president.length + " عند الرئيس/النائب — لا قرار لك عليها الآن"
      : "لا اقتراحات عند الرئيس الآن";
    var historyCount = $("proposalHistoryCount");
    if (historyCount) historyCount.textContent = history.length
      ? history.length + " في السجل" : "السجل فارغ";
    var aliList = $("proposalAliInboxList");
    if (aliList) aliList.innerHTML = ali.length
      ? ali.map(function (p) { return proposalCardHtml(p, "ali"); }).join("")
      : '<p class="empty">لا اقتراح عدّى بوابة الرئيس ومستني مراجعتك دلوقتي. أي اقتراح جديد يروح للرئيس/النائب الأول، ولا يظهر هنا قبل تمريره.</p>';
    var presidentList = $("proposalPresidentInboxList");
    if (presidentList) presidentList.innerHTML = president.length
      ? president.map(function (p) { return proposalCardHtml(p, "president"); }).join("")
      : '<p class="empty">لا اقتراحات بانتظار مراجعة الرئيس/النائب دلوقتي.</p>';
    var historyList = $("proposalHistoryList");
    if (historyList) historyList.innerHTML = history.length
      ? history.map(function (p) { return proposalCardHtml(p, "history"); }).join("")
      : '<p class="empty">لا طلبات تعديل أو رفض أو اقتراحات محوّلة بعد.</p>';
    updateTaskDecisionBadge();
  }

  function taskEditFormHtml(task) {
    function selected(value, current) { return value === current ? " selected" : ""; }
    return '<details class="task-edit"><summary>عدّل تعريف المهمة ونطاق الاعتماد</summary>' +
      '<form data-task-scope-form>' +
      '<label>عنوان المهمة<input name="title" required maxlength="140" value="' + esc(task.title) + '"></label>' +
      '<label>المطلوب بالتفصيل<textarea name="description" rows="3">' + esc(task.description || "") + "</textarea></label>" +
      '<label>معايير القبول<textarea name="criteria" rows="2">' + esc(task.criteria || "") + "</textarea></label>" +
      '<div class="form-row">' +
      '<label>الغرفة / المشروع<select name="room">' + roomOptions(task.roomId, false) + "</select></label>" +
      '<label>المنفذ المسند<select name="assignee">' + seatOptions(task.assignee, true) + "</select></label>" +
      '<label>المراجع المستقل<select name="reviewer">' +
      '<option value="">— يحدد عند المراجعة، بشرط غير المنفذ —</option>' +
      seatOptions(task.reviewerSeatId, false) + "</select></label></div>" +
      '<div class="form-row">' +
      '<label>نوع المهمة<select name="scopeKind">' +
      '<option value="internal"' + selected("internal", task.scopeKind) + '>داخلية آمنة داخل المقر</option>' +
      '<option value="execution"' + selected("execution", task.scopeKind) + '>تنفيذ: فولدر أو ملفات أو فعل خارجي</option>' +
      "</select></label>" +
      '<label>الفولدر الدقيق إن وجد<input name="workspacePath" maxlength="500" value="' +
      esc(task.workspacePath || "") + '"></label>' +
      '<label>الوصول للفولدر<select name="workspaceAccess">' +
      '<option value="none"' + selected("none", task.workspaceAccess || "none") + '>لا وصول ملفات</option>' +
      '<option value="read"' + selected("read", task.workspaceAccess) + '>قراءة فقط</option>' +
      '<option value="edit"' + selected("edit", task.workspaceAccess) + '>قراءة وتعديل</option>' +
      "</select></label></div>" +
      '<label>الملفات / النطاق بالضبط<textarea name="scopeFiles" rows="2" maxlength="2000" placeholder="لـAntigravity: مسار نسبي دقيق في كل سطر مثل index.html أو src/** — بلا نص حر أو أسرار">' +
      esc(task.scopeFiles || "") + "</textarea></label>" +
      '<label>أي إرسال / نشر / دفع / تغيير حساب خارجي<textarea name="externalActions" rows="2" maxlength="2000" placeholder="فارغ يعني: لا فعل خارجي">' +
      esc(task.externalActions || "") + "</textarea></label>" +
      '<label>النتيجة المتوقعة<textarea name="expectedResult" rows="2" maxlength="2000">' +
      esc(task.expectedResult || "") + "</textarea></label>" +
      '<p class="hint">حفظ التعديل يرفع نسخة النطاق، ويبطل اعتماد وGO السابقين، ويوقف أي استلام جارٍ. مهمة التنفيذ ترجع «مستني اعتمادك» ولا ترث الاعتماد القديم.</p>' +
      '<button class="btn btn-accent btn-small" type="submit">حفظ النطاق الجديد</button>' +
      "</form></details>";
  }
  function renderTasks() {
    updateTasksAccordionCounts();
    var filtered = state.tasks.filter(function (t) {
      return (state.taskStatusFilter === "الكل" || t.status === state.taskStatusFilter) &&
        (state.taskRoomFilter === "الكل" || t.roomId === state.taskRoomFilter) &&
        (state.taskSeatFilter === "الكل" || t.assignee === state.taskSeatFilter);
    });
    var list = artifactModule()
      ? artifactModule().sortTasksByLastActivity(filtered)
      : filtered;
    if (!list.length) {
      $("tasksList").innerHTML = '<p class="empty">لا مهام مطابقة للفلاتر دي. جرّب «كل الغرف» أو غيّر الحالة.</p>';
      return;
    }
    $("tasksList").innerHTML = list.map(function (t) {
      var room = roomById(t.roomId);
      var awaitingApproval = t.approvalStatus === "pending" ||
        t.approvalStatus === "changes_requested";
      var statusOpts = TASK_STATUSES.filter(function (s) { return s !== "مرفوضة"; })
        .map(function (s) {
          var disabled = (awaitingApproval && s !== "بانتظار الاعتماد") ||
            t.status === "مرفوضة";
          return '<option value="' + esc(s) + '"' + (s === t.status ? " selected" : "") +
            (disabled ? " disabled" : "") + ">" + esc(s) + "</option>";
        }).join("");
      return '<article class="task compact-card" data-task="' + esc(t.id) + '">' +
        '<div class="task-top"><h3>' + esc(t.title) + "</h3>" +
        '<span>' + (room ? '<span class="room-tag">' + esc(room.name) + "</span> " : "") + statusChip(t.status) + "</span></div>" +
        taskCompactLineHtml(t) +
        taskLastActivityHtml(t) +
        (t.artifactRef && artifactModule()
          ? '<div class="artifact-task-file artifact-task-file-top"><small>الملف:</small>' +
            artifactNameButtonHtml(t, artifactModule().taskMarker(t)) + "</div>" : "") +
        compactDetailsHtml(
          (t.description ? "<p>" + esc(t.description) + "</p>" : "") +
          (t.criteria ? '<p class="criteria"><b>معايير القبول:</b> ' + esc(t.criteria) + "</p>" : "") +
          taskScopeHtml(t) +
          taskEvidenceHtml(t) +
          taskEditFormHtml(t),
          "التفاصيل: النطاق والبصمة الكاملة والأدلة") +
        '<div class="task-controls">' +
        '<label>مسندة إلى<select data-act="assignee">' + seatOptions(t.assignee, true) + "</select></label>" +
        '<label>الحالة<select data-act="status">' + statusOpts + "</select></label>" +
        '<button type="button" class="btn btn-ghost-light btn-small" data-act="packet">حزمة مهمة</button>' +
        '<button type="button" class="btn btn-ghost-light btn-small" data-act="evidence-packet">حزمة مراجعة بالأدلة</button>' +
        "</div></article>";
    }).join("");
  }

  // ---------- الردود والسجل ----------
  function respChip(status) {
    var map = { "جديد": "resp-new", "قيد المراجعة": "resp-review", "معتمد": "resp-approved", "مرفوض": "resp-rejected" };
    return '<span class="chip ' + (map[status] || "resp-review") + '">' + esc(status) + "</span>";
  }
  function renderResponses() {
    var list = state.responses.filter(function (r) {
      return state.responseRoomFilter === "الكل" || r.roomId === state.responseRoomFilter;
    });
    if (!list.length) {
      $("responsesList").innerHTML = '<p class="empty">لا ردود خارجية تاريخية محفوظة هنا. إدخال رد خارجي جديد مقفول؛ الفريق النشط خمسة وردودهم تأتي من قنوات المقر. السجل القديم يبقى للقراءة والاعتماد التاريخي فقط.</p>';
      return;
    }
    $("responsesList").innerHTML = list.map(function (r) {
      var task = taskById(r.taskId);
      var seat = seatById(r.seatId);
      var room = roomById(r.roomId);
      var decided = r.status === "معتمد" || r.status === "مرفوض";
      return '<article class="response" data-response="' + esc(r.id) + '">' +
        '<div class="response-head"><b>' + (seat ? seatLabelHtml(seat) : esc(r.seatId)) + " ← " +
        esc(task ? task.title : "مهمة محذوفة") + "</b>" +
        "<span>" + (room ? '<span class="room-tag">' + esc(room.name) + "</span> " : "") + respChip(r.status) + "</span></div>" +
        '<p class="meta">وصل في ' + esc(fmtDate(r.createdAt)) +
        (r.mergedToChat ? " · ظهر في شات الغرفة" : " · لسه ما ظهرش في الشات، اضغط «فحص الردود»") + "</p>" +
        '<div class="body">' + esc(r.body) + "</div>" +
        (decided ? '<p class="meta">قرار Ali مسجل في سجل القرارات. أي تنفيذ أو نشر خارجي خطوة منفصلة باعتماد صريح.</p>'
          : '<div class="response-actions">' +
            '<button type="button" class="btn btn-ok btn-small" data-act="approve">اعتماد Ali</button>' +
            '<button type="button" class="btn btn-ghost-light btn-small" data-act="review">قيد المراجعة</button>' +
            '<button type="button" class="btn btn-bad btn-small" data-act="reject">رفض</button>' +
            "</div>") +
        "</article>";
    }).join("");
  }
  function renderLog() {
    var list = state.activity.filter(function (a) {
      return state.logRoomFilter === "الكل" || (a.roomId || "general") === state.logRoomFilter;
    });
    if (!list.length) {
      $("logList").innerHTML = "<li>لا نشاط مسجل في الفلتر ده.</li>";
      return;
    }
    $("logList").innerHTML = list.map(function (a) {
      var room = roomById(a.roomId || "general");
      return "<li><b>" + esc(a.actor) + " — " + esc(a.action) + ":</b> " + esc(a.details) +
        (room ? ' <span class="room-tag">' + esc(room.name) + "</span>" : "") +
        "<time>" + esc(fmtDate(a.createdAt)) + "</time></li>";
    }).join("");
  }

  // ---------- ذاكرة الغرفة الموثقة ----------
  // بوابة Muse الرئيس: اقتراح الفريق pending_president لمراجعة
  // المصدر والتكرار والتعارض والصياغة والاستحقاق، ولا يصل Ali كطلب
  // قرار إلا pending_ali بعد تمرير Muse بملحوظة وتوصية. اقتراح
  // Muse نفسه pending_ali مباشرة موسومًا بلا مراجعة رئيس، فلا
  // مراجعة ذاتية. رفض Muse president_rejected بسجل شفاف، ورفض
  // Ali ali_rejected. approved وحده يدخل سياق الأعضاء، والسؤال
  // المفتوح المعتمد يبقى غير محسوم. قرار Ali الصريح يسجل مباشرة
  // approved بمصدر موثق، فلا نموذج إضافة في اللوحة أصلًا.
  var MEMORY_KINDS = {
    decision: { label: "قرار", group: "قرارات معتمدة" },
    fact: { label: "حقيقة", group: "حقائق معتمدة" },
    open_question: { label: "سؤال مفتوح — غير محسوم", group: "أسئلة مفتوحة" }
  };
  var MEMORY_ACC_SECTIONS = ["pending", "approved", "president"];
  var memorySection = "approved";
  var memorySectionTouched = false;
  var memoryAwaitingInitialLoad = false;
  var memoryRenderedRoomId = null;
  var memoryKindFilter = "all";
  var memoryExpandedIds = {};
  var memoryDeleteConfirmId = "";
  var memoryDeleteBusyId = "";
  var memoryDeleteError = null;

  // توافق عرضي قبل ترحيل SQL: proposed القديم من الفريق لم يمر على
  // الرئيس فيُعرض عند Muse لا كطلب قرار Ali، ومن Muse يصل Ali بلا
  // ادعاء مراجعة. rejected القديم كان رفض Ali من الواجهة وحدها.
  function memoryEffectiveStatus(m) {
    if (!m) return "";
    if (m.status === "proposed") {
      return m.proposedBy === "muse" ? "pending_ali" : "pending_president";
    }
    if (m.status === "rejected") return "ali_rejected";
    return m.status || "";
  }
  function memoryAccordionCounts(items) {
    var all = Array.isArray(items) ? items : [];
    function countStatus(status) {
      return all.filter(function (m) {
        return memoryEffectiveStatus(m) === status;
      }).length;
    }
    var approved = all.filter(function (m) {
      return memoryEffectiveStatus(m) === "approved";
    });
    var presidentRejected = countStatus("president_rejected");
    var aliRejected = countStatus("ali_rejected");
    return {
      pendingAli: countStatus("pending_ali"),
      pendingPresident: countStatus("pending_president"),
      presidentRejected: presidentRejected,
      aliRejected: aliRejected,
      rejected: presidentRejected + aliRejected,
      approved: approved.length,
      decision: approved.filter(function (m) { return m.kind === "decision"; }).length,
      fact: approved.filter(function (m) { return m.kind === "fact"; }).length,
      open_question: approved.filter(function (m) {
        return m.kind === "open_question";
      }).length
    };
  }
  function memoryDefaultSection(counts) {
    return counts && counts.pendingAli > 0 ? "pending" : "approved";
  }
  function openMemorySection(name, touched) {
    if (MEMORY_ACC_SECTIONS.indexOf(name) === -1) name = "approved";
    memorySection = name;
    if (touched) memorySectionTouched = true;
    MEMORY_ACC_SECTIONS.forEach(function (key) {
      var btn = document.querySelector('[data-memory-acc="' + key + '"]');
      var body = btn && document.getElementById(btn.getAttribute("aria-controls"));
      var item = btn && btn.closest("[data-memory-section]");
      var open = key === name;
      if (btn) btn.setAttribute("aria-expanded", open ? "true" : "false");
      if (body) body.hidden = !open;
      if (item) item.classList.toggle("is-open", open);
    });
    return name;
  }
  function resetMemoryPanelForRoom() {
    memorySectionTouched = false;
    memoryKindFilter = "all";
    memoryExpandedIds = {};
    memoryDeleteConfirmId = "";
    memoryDeleteBusyId = "";
    memoryDeleteError = null;
    var items = (state.roomMemory || []).filter(function (m) {
      return m.roomId === state.roomId;
    });
    openMemorySection(memoryDefaultSection(memoryAccordionCounts(items)), false);
  }
  function memoryBodyIsLong(body) {
    var text = String(body || "");
    return text.length > 220 || text.split(/\r?\n/).length > 3;
  }
  function memoryStatusBadgeHtml(m) {
    var status = memoryEffectiveStatus(m);
    if (status === "pending_ali" && m.proposedBy === "muse" &&
        !m.presidentReviewedAt) {
      return '<span class="chip resp-new">من Muse — بلا مراجعة رئيس</span>';
    }
    if (status === "pending_ali") {
      return '<span class="chip resp-new">مرّره Muse — مستني قرارك</span>';
    }
    if (status === "pending_president") {
      return '<span class="chip memory-chip-president">عند Muse للمراجعة</span>';
    }
    if (status === "president_rejected") {
      return '<span class="chip memory-chip-rejected">رفضه Muse الرئيس</span>';
    }
    if (status === "ali_rejected") {
      return '<span class="chip memory-chip-rejected">رفضته انت</span>';
    }
    if (status === "approved" && m.proposedBy === "ali") {
      return '<span class="chip chip-ok">قرار Ali — سُجل مباشرة</span>';
    }
    return "";
  }
  function memoryPresidentReviewHtml(m) {
    if (!m.presidentReviewNote) return "";
    var passed = m.presidentRecommendation === "pass";
    var rejected = m.presidentRecommendation === "reject";
    if (!passed && !rejected) return "";
    return '<div class="memory-president-review' +
      (rejected ? " is-rejected" : "") + '">' +
      "<b>" + (passed
        ? "مراجعة Muse الرئيس — مرّره لك"
        : "رفض Muse الرئيس — السبب المسجل") + "</b>" +
      "<p>" + esc(m.presidentReviewNote) + "</p>" +
      (m.presidentReviewedAt
        ? '<span class="memory-meta">' + esc(fmtDate(m.presidentReviewedAt)) + "</span>"
        : "") +
      "</div>";
  }
  function memoryItemHtml(m, actions) {
    var kind = MEMORY_KINDS[m.kind] || { label: m.kind };
    var status = memoryEffectiveStatus(m);
    var proposer = m.proposedBy === "ali" ? "Ali"
      : (seatById(m.proposedBy) ? seatById(m.proposedBy).name : (m.proposedBy || ""));
    var longBody = memoryBodyIsLong(m.body);
    var expanded = !!memoryExpandedIds[m.id];
    var meta = [];
    if (proposer) {
      meta.push((status === "pending_president" || status === "pending_ali"
        ? "اقترحه " : "المصدر: ") + proposer);
    }
    if (m.createdAt) meta.push(fmtDate(m.createdAt));
    if (m.origin === "ali_room_message") {
      meta.push("من رسالة Ali في الغرفة");
    } else if (m.origin === "ali_main_chat") {
      meta.push("من نقاش Ali مع Muse في الشات الرئيسي");
    } else if (m.origin === "ali_manual") {
      meta.push("إضافة يدوية قديمة من Ali");
    } else if (m.sourceMessageId) {
      meta.push("من رسالة في الغرفة");
    }
    if (m.recordedBy) {
      meta.push("سجّله " + (m.recordedBy === "muse" ? "Muse" :
        m.recordedBy === "ali" ? "Ali" : m.recordedBy) +
        (m.recordedAt ? " · " + fmtDate(m.recordedAt) : ""));
    }
    if (status === "approved" && m.decidedAt) {
      meta.push("اعتُمد " + fmtDate(m.decidedAt));
    }
    return '<article class="memory-item' +
      (status === "pending_ali" ? " is-proposed" : "") +
      (status === "pending_president" ? " is-president" : "") +
      (status === "president_rejected" || status === "ali_rejected"
        ? " is-rejected" : "") +
      '" data-memory="' + esc(m.id) + '">' +
      '<div class="memory-head"><span class="chip mem-' + esc(m.kind) + '">' +
      esc(kind.label) + "</span>" + memoryStatusBadgeHtml(m) + "</div>" +
      '<p class="memory-body' + (longBody && !expanded ? " is-clamped" : "") + '">' +
      esc(m.body) + "</p>" +
      (longBody
        ? '<button type="button" class="memory-expand" data-memory-toggle="' + esc(m.id) +
          '" aria-expanded="' + (expanded ? "true" : "false") + '">' +
          (expanded ? "طي" : "عرض الكل") + "</button>"
        : "") +
      memoryPresidentReviewHtml(m) +
      (m.sourceQuote && (m.origin === "ali_room_message" ||
          m.origin === "ali_main_chat")
        ? '<blockquote class="memory-source-quote"><b>نص Ali المصدر:</b> ' +
          esc(m.sourceQuote) + "</blockquote>"
        : "") +
      '<p class="memory-meta">' + esc(meta.join(" · ")) + "</p>" +
      actions + "</article>";
  }
  function updateMemoryFilterButtons(counts) {
    var labels = {
      all: "الكل", decision: "قرارات", fact: "حقائق",
      open_question: "أسئلة مفتوحة"
    };
    document.querySelectorAll("[data-memory-filter]").forEach(function (btn) {
      var filter = btn.getAttribute("data-memory-filter");
      var count = filter === "all" ? counts.approved : (counts[filter] || 0);
      var selected = filter === memoryKindFilter;
      btn.textContent = labels[filter] + " (" + count + ")";
      btn.classList.toggle("is-selected", selected);
      btn.setAttribute("aria-pressed", selected ? "true" : "false");
    });
  }
  function renderMemory() {
    var room = currentRoom();
    var nameEl = $("memoryRoomName");
    if (nameEl) nameEl.textContent = room ? "«" + room.name + "»" : "«الغرفة الحالية»";
    var items = (state.roomMemory || []).filter(function (m) { return m.roomId === state.roomId; });
    var pendingAli = items.filter(function (m) {
      return memoryEffectiveStatus(m) === "pending_ali";
    });
    var pendingPresident = items.filter(function (m) {
      return memoryEffectiveStatus(m) === "pending_president";
    });
    var rejected = items.filter(function (m) {
      var status = memoryEffectiveStatus(m);
      return status === "president_rejected" || status === "ali_rejected";
    });
    var approved = items.filter(function (m) {
      return memoryEffectiveStatus(m) === "approved";
    });
    var counts = memoryAccordionCounts(items);

    // تبديل الغرفة يعيد الافتراضي المنطقي ولا يترك الإضافة المباشرة
    // أو قسم المراجعة مفتوحًا بالخطأ. وفتح اللوحة قبل وصول البيانات
    // لا يمنع الانتقال لما مرّره Muse عند وصولها ما دام Ali لم يختر
    // قسمًا بنفسه؛ بعد أول تحميل لا قفزة تحت يده عند آخر قرار.
    if (memoryRenderedRoomId !== state.roomId) {
      memoryRenderedRoomId = state.roomId;
      memorySectionTouched = false;
      memoryAwaitingInitialLoad = false;
      memoryKindFilter = "all";
      memoryExpandedIds = {};
      memoryDeleteConfirmId = "";
      memoryDeleteError = null;
      openMemorySection(memoryDefaultSection(counts), false);
    } else if (state.tab === "memory" && !memorySectionTouched &&
        memoryAwaitingInitialLoad) {
      openMemorySection(memoryDefaultSection(counts), false);
    } else {
      openMemorySection(memorySection, false);
    }

    // عدّاد زر اللوحة لما يطلب قرار Ali وحده، لا لطابور Muse.
    var badge = $("memoryBadge");
    if (badge) {
      badge.hidden = counts.pendingAli === 0;
      badge.textContent = counts.pendingAli;
    }
    var pendingCount = $("memoryAccPendingCount");
    if (pendingCount) {
      pendingCount.textContent = counts.pendingAli
        ? "بعد مراجعة Muse: " + counts.pendingAli
        : "لا شيء مستني قرارك";
    }
    var approvedCount = $("memoryAccApprovedCount");
    if (approvedCount) {
      approvedCount.textContent = "المعتمدة: " + counts.approved +
        " · قرارات " + counts.decision + " · حقائق " + counts.fact +
        " · أسئلة " + counts.open_question;
      approvedCount.title = approvedCount.textContent;
    }
    var presidentCount = $("memoryAccPresidentCount");
    if (presidentCount) {
      presidentCount.textContent = "عند Muse: " + counts.pendingPresident +
        " · سجل الرفض: " + counts.rejected;
      presidentCount.title = presidentCount.textContent;
    }
    updateMemoryFilterButtons(counts);

    var pendingBox = $("memoryPendingList");
    if (pendingBox) {
      pendingBox.innerHTML = pendingAli.length
        ? pendingAli.map(function (m) {
            return memoryItemHtml(m,
              '<div class="memory-actions">' +
              '<button type="button" class="btn btn-ok btn-small" data-mem-act="approve">تمام — اعتماد</button>' +
              '<button type="button" class="btn btn-bad btn-small" data-mem-act="reject">لا — رفض</button>' +
              "</div>");
          }).join("")
        : '<div class="empty memory-empty"><p>لا اقتراحات مرّرها Muse مستنية قرارك في الغرفة دي. اللي لسه عند Muse في قسم «عند Muse للمراجعة والسجل».</p>' +
          '<button type="button" class="btn btn-ghost-light btn-small" ' +
          'data-memory-open-section="approved">شوف المعتمدة</button></div>';
    }

    var approvedBox = $("memoryApprovedList");
    if (approvedBox) {
      var visible = memoryKindFilter === "all"
        ? approved
        : approved.filter(function (m) { return m.kind === memoryKindFilter; });
      approvedBox.innerHTML = visible.length
        ? visible.map(function (m) {
            var confirming = memoryDeleteConfirmId === m.id;
            var busy = memoryDeleteBusyId === m.id;
            var anyBusy = !!memoryDeleteBusyId;
            var deleteError = memoryDeleteError &&
              memoryDeleteError.id === m.id ? memoryDeleteError.message : "";
            var actions = confirming
              ? '<div class="memory-delete-confirm" role="alertdialog" ' +
                'aria-label="تأكيد حذف عنصر ذاكرة الغرفة">' +
                '<p><b>حذف العنصر ده نهائيًا من ذاكرة الغرفة؟</b> ' +
                'الأعضاء مش هيشوفوه في صحوتهم الجاية، ومفيش تراجع بعد الحذف.</p>' +
                (deleteError
                  ? '<p class="memory-delete-error" role="alert">' +
                    esc(deleteError) + "</p>" : "") +
                '<div class="memory-actions">' +
                '<button type="button" class="btn btn-bad btn-small" ' +
                'data-mem-act="delete-confirm"' + (busy ? " disabled" : "") + ">" +
                (busy ? "بيتحذف…" : "أيوه، احذف نهائيًا") + "</button>" +
                '<button type="button" class="btn btn-ghost-light btn-small" ' +
                'data-mem-act="delete-cancel"' + (busy ? " disabled" : "") +
                ">إلغاء</button></div></div>"
              : '<details class="memory-more"><summary>إجراءات</summary>' +
                '<div class="memory-actions">' +
                '<button type="button" class="btn btn-ghost-light btn-small" data-mem-act="delete"' +
                (anyBusy ? " disabled" : "") + ">" +
                (m.proposedBy === "ali" ? "حذف/تراجع عن التسجيل" : "حذف من الذاكرة") +
                "</button></div></details>";
            return memoryItemHtml(m, actions);
          }).join("")
        : '<p class="empty memory-empty">' + (approved.length
            ? "لا عناصر معتمدة من النوع ده في الغرفة دي."
            : "لا ذاكرة معتمدة في الغرفة دي بعد. المعتمد منك وحده هو اللي هيوصل للأعضاء.") +
          "</p>";
    }

    var presidentBox = $("memoryPresidentList");
    if (presidentBox) {
      presidentBox.innerHTML = pendingPresident.length
        ? pendingPresident.map(function (m) {
            return memoryItemHtml(m, "");
          }).join("")
        : '<p class="empty memory-empty">لا اقتراحات عند Muse للمراجعة في الغرفة دي دلوقتي.</p>';
    }
    var rejectedBox = $("memoryRejectedList");
    if (rejectedBox) {
      rejectedBox.innerHTML = rejected.length
        ? rejected.map(function (m) {
            return memoryItemHtml(m, "");
          }).join("")
        : '<p class="empty memory-empty">سجل الرفض فارغ في الغرفة دي.</p>';
    }
  }

  function updateResponseConnectedHint() {
    var hint = $("responseConnectedHint");
    var select = $("responseSeat");
    if (!hint || !select) return;
    var seat = seatById(select.value);
    hint.hidden = !(seat && seat.connection === "connected");
  }

  // اختيار إدخال رد جديد فقط: غير المتصلين افتراضيًا، والمتصلون لا
  // يظهرون إلا بخيار استثنائي صريح لرد وصل خارج المقر. الردود
  // المحفوظة تاريخيًا لا تمر بهذه الفلترة أصلًا.
  function manualResponseSeatSelection(seats, selectedId, showConnected) {
    // لا عضو خارجي مشروع بعد قرار الفريق الخماسي: لا قيم افتراضية
    // ولا اختيار جديد، والسجل التاريخي وحده قابل للقراءة.
    return { seats: [], selectedId: "", allConnected: true,
      historicalOnly: true };
  }

  function renderResponseSeatOptions() {
    var select = $("responseSeat");
    if (!select) return;
    var showConnected = !!($("responseShowConnected") && $("responseShowConnected").checked);
    var selection = manualResponseSeatSelection(state.seats, select.value, showConnected);
    select.innerHTML = '<option value="">— سجل تاريخي فقط، لا إدخال جديد —</option>';
    select.value = selection.selectedId;
    select.disabled = !selection.selectedId;

    var allConnectedHint = $("responseAllConnectedHint");
    if (allConnectedHint) {
      allConnectedHint.hidden = !(selection.allConnected && !showConnected);
    }
    var submit = $("addResponseSubmitBtn");
    if (submit) submit.disabled = !selection.selectedId;
    updateResponseConnectedHint();
  }


  // ---------- طلب اقتراح تعديل يدوي ----------
  // Ali يطلب وقت ما يحب من عضو بعينه؛ لا دورية ولا إرسال من نفسه.
  // رد العضو عند Muse للفحص أولًا، واللي يعدي بس يظهر هنا
  // «مستنية قرارك» برأي Muse. اعتماد Ali يحوّل حسب النوع ولا
  // ينفذ تنفيذًا خارجيًا تلقائيًا.
  var suggestionModule = window.HQSuggestionRequests || null;
  function suggestionById(id) {
    return (state.suggestionRequests || []).filter(function (r) {
      return r.id === id;
    })[0] || null;
  }
  function suggestionStatusLabel(status) {
    return suggestionModule && suggestionModule.STATUS_LABELS[status]
      ? suggestionModule.STATUS_LABELS[status] : status || "حالة غير معروفة";
  }
  function suggestionRecommendationLabel(request) {
    if (request.memberSeatId === "muse") {
      return "من Muse — بلا فحص رئيس";
    }
    if (request.presidentRecommendation === "approve") return "Muse: أوصي بالاعتماد";
    if (request.presidentRecommendation === "changes") return "Muse: أوصي بتعديل محسّن";
    if (request.presidentRecommendation === "reject") return "Muse: أوصي بالرفض";
    return "";
  }
  function suggestionReplyHtml(request) {
    if (!request.replyVersion) return "";
    var reply = request.reply || {};
    var fields = [
      ["المشكلة", reply.problem],
      ["التعديل المقترح", reply.change],
      ["الفائدة", reply.benefit],
      ["التكلفة/المخاطرة", reply.costRisk],
      ["الدليل/المثال", reply.evidence],
      ["ما يحتاجه للتنفيذ", reply.needs]
    ];
    return '<div class="suggestion-reply">' + fields.map(function (field) {
      return "<p><b>" + esc(field[0]) + ":</b> " + esc(field[1] || "—") + "</p>";
    }).join("") + "</div>";
  }
  function suggestionPresidentHtml(request) {
    if (request.memberSeatId === "muse" && request.status === "awaiting_ali") {
      return '<p class="suggestion-president is-self"><b>من Muse — بلا فحص رئيس:</b> ' +
        "Muse لا يفحص اقتراحه بنفسه، فقرارك هنا على الاقتراح كما هو.</p>";
    }
    if (!request.presidentNote) return "";
    var checks = request.presidentChecks || {};
    var checkLine = suggestionModule ? suggestionModule.REVIEW_CHECKS.map(function (check) {
      return check.label + ": " + (checks[check.key] === "pass" ? "تمام"
        : checks[check.key] === "fail" ? "مش تمام" : "غير مسجل");
    }).join(" · ") : "";
    return '<div class="suggestion-president"><p><b>' +
      esc(suggestionRecommendationLabel(request)) + ".</b> " +
      esc(request.presidentNote) + "</p>" +
      (request.improvedText
        ? "<p><b>النسخة المحسنة:</b> " + esc(request.improvedText) + "</p>" : "") +
      (checkLine ? '<p class="hint">فحص Muse: ' + esc(checkLine) + "</p>" : "") +
      "</div>";
  }
  function suggestionCardHtml(request) {
    var seat = seatById(request.memberSeatId);
    var room = roomById(request.roomId);
    var kindLabel = suggestionModule && suggestionModule.KIND_LABELS[request.kind]
      ? suggestionModule.KIND_LABELS[request.kind] : request.kind;
    var code = suggestionModule && suggestionModule.shortCode
      ? suggestionModule.shortCode(request.id) : "";
    var html = '<article class="suggestion-card" data-suggestion="' + esc(request.id) + '">' +
      '<div class="suggestion-card-head"><h5>' +
      esc(seat ? seatLabel(seat) : request.memberSeatId) + " — " +
      esc(room ? room.name : request.roomId) +
      (code ? ' <span class="suggestion-code" dir="ltr" ' +
        'title="رقم الطلب الكامل داخلي للربط: ' + esc(request.id) + '">' +
        esc(code) + "</span>" : "") + "</h5>" +
      '<span class="status-chip">' + esc(suggestionStatusLabel(request.status)) +
      "</span></div>" +
      "<p><b>الموضوع:</b> " + esc(request.topic) + "</p>" +
      '<p class="hint">لو اعتمدته: ' + esc(kindLabel) +
      (request.manual ? " · عضو غير متصل: الطلب يدوي للنسخ، لم يُرسل تلقائيًا" : "") +
      (request.dueAt ? " · موعد رد مقترح: " + esc(fmtDate(request.dueAt)) : "") +
      " · " + esc(fmtDate(request.createdAt)) + "</p>" +
      (request.reason ? "<p><b>سبب الطلب:</b> " + esc(request.reason) + "</p>" : "") +
      (request.constraints
        ? "<p><b>قيود:</b> " + esc(request.constraints) + "</p>" : "") +
      suggestionReplyHtml(request) +
      suggestionPresidentHtml(request);
    if (request.aliNote) {
      html += "<p><b>ملاحظتك:</b> " + esc(request.aliNote) + "</p>";
    }
    if (request.status === "approved") {
      html += request.convertedAt
        ? '<p class="hint">اتحوّل بعد اعتمادك إلى ' +
          (request.convertedMemoryId ? "قرار ذاكرة غرفة معتمد" : "مهمة داخلية") +
          ". أي تنفيذ خارجي لسه محتاج نطاقًا دقيقًا وبوابة الاعتماد القائمة.</p>"
        : '<p class="suggestion-convert-pending">اعتمدته واتسجل القرار، لكن التحويل لسه ما كملش. ' +
          '<button type="button" class="btn btn-ghost-light btn-small" data-suggestion-act="convert">كمّل التحويل</button></p>';
    }
    if (request.manual && request.status === "awaiting_member") {
      html += '<div class="suggestion-actions">' +
        '<button type="button" class="btn btn-ghost-light btn-small" data-suggestion-act="copy">انسخ نص الطلب للإرسال اليدوي</button>' +
        '<span class="hint" data-suggestion-copy-hint role="status"></span></div>';
    }
    if (!request.manual &&
        ["awaiting_member", "president_changes_requested", "ali_changes_requested"]
          .indexOf(request.status) !== -1 &&
        (request.status !== "awaiting_member" || !request.requestMessageId)) {
      html += '<div class="suggestion-actions">' +
        '<button type="button" class="btn btn-ghost-light btn-small" data-suggestion-act="wake">' +
        (request.status === "awaiting_member"
          ? "ابعت رسالة الإيقاظ للعضو" : "أعد إيقاظ العضو بطلب التعديل") +
        "</button></div>";
    }
    if (request.status === "awaiting_ali") {
      html += '<label>ملاحظة قرارك' +
        '<input data-suggestion-note maxlength="2000" placeholder="طلب التعديل يحتاج ملحوظة محددة؛ سبب الرفض اختياري"></label>' +
        '<div class="suggestion-actions">' +
        '<button type="button" class="btn btn-ok btn-small" data-suggestion-act="approve">تمام — اعتماد</button>' +
        '<button type="button" class="btn btn-ghost-light btn-small" data-suggestion-act="changes">اطلب تعديل</button>' +
        '<button type="button" class="btn btn-bad btn-small" data-suggestion-act="reject">لا — رفض</button>' +
        "</div>" +
        '<p class="hint">الاعتماد يحوّل الاقتراح حسب نوعه بس؛ لا تنفيذ خارجي ولا فولدر ولا نشر يبدأ من مجرد الاعتماد.</p>';
    }
    return html + "</article>";
  }
  function renderSuggestionRequests() {
    var requests = state.suggestionRequests || [];
    var counts = suggestionModule
      ? suggestionModule.counts(requests)
      : { awaitingAli: 0, awaitingMember: 0, awaitingPresident: 0, history: 0 };
    var memoryPending = (state.roomMemory || []).filter(function (item) {
      return item.status === "pending_ali";
    }).length;
    var line = $("suggestionCountsLine");
    if (line) {
      // كل عدّاد شريحة واحدة لا تنكسر، فلا يقف رقم وحيد في سطر
      // عند ضيق الدرج أو الهاتف؛ الالتفاف بين الشرائح بس.
      line.innerHTML = [
        ["مستنية قرارك", counts.awaitingAli],
        ["عند العضو", counts.awaitingMember],
        ["عند Muse للفحص", counts.awaitingPresident],
        ["السجل", counts.history]
      ].map(function (item) {
        return '<span class="suggestion-count">' + esc(item[0]) +
          ": <b>" + item[1] + "</b></span>";
      }).join("");
    }
    var tab = $("suggestionDecisionTab");
    if (tab) tab.textContent = "اقتراحات تعديل مستنية قرارك: " + counts.awaitingAli;
    var memoryBtn = $("suggestionMemoryCountBtn");
    if (memoryBtn) {
      memoryBtn.textContent = "ذاكرة الغرفة مستنية قرارك: " + memoryPending;
    }
    var note = $("suggestionMigrationNote");
    if (note) {
      var unavailable = auth.mode === "supabase" &&
        state.suggestionRequestsAvailable === false;
      note.hidden = !unavailable;
      note.textContent = unavailable
        ? "ترحيل طلبات الاقتراح غير مطبق بعد على Supabase؛ طبّق supabase/suggestion-requests.sql في مشروع ai-team-hq أولًا. لحد ما يطبق، إنشاء طلب هنا هيفشل صراحة ولن يُدعى أنه اتبعت."
        : "";
    }
    function fill(id, list, empty) {
      var el = $(id);
      if (el) el.innerHTML = list.length ? list.map(suggestionCardHtml).join("")
        : '<p class="empty">' + esc(empty) + "</p>";
    }
    fill("suggestionAliInboxList",
      requests.filter(function (r) { return r.status === "awaiting_ali"; }),
      "لا اقتراح تعديل مستني قرارك دلوقتي. اطلب واحدًا يدويًا وقت ما تحب، ورد العضو هيعدي على Muse الأول.");
    fill("suggestionProgressList",
      requests.filter(function (r) {
        return ["awaiting_member", "awaiting_president",
          "president_changes_requested", "ali_changes_requested"]
          .indexOf(r.status) !== -1;
      }),
      "لا طلبات عند عضو أو عند Muse دلوقتي.");
    fill("suggestionHistoryList",
      requests.filter(function (r) {
        return ["president_rejected", "ali_rejected", "approved"]
          .indexOf(r.status) !== -1;
      }),
      "لا سجل بعد: المعتمد والمرفوض ورفض Muse بأسبابه هيظهروا هنا.");
    var aliCount = $("suggestionAliCount");
    if (aliCount) aliCount.textContent = counts.awaitingAli
      ? counts.awaitingAli + " مستنية قرارك" : "لا شيء منتظر";
    var progressCount = $("suggestionProgressCount");
    if (progressCount) {
      progressCount.textContent = "عند العضو: " + counts.awaitingMember +
        " · عند Muse: " + counts.awaitingPresident;
    }
    var historyCount = $("suggestionHistoryCount");
    if (historyCount) historyCount.textContent = counts.history
      ? "(" + counts.history + ")" : "";
    updateTasksAccordionCounts();
    updateTaskDecisionBadge();
  }
  function populateSuggestionSelects() {
    var member = $("suggestionMember");
    if (member) {
      var selected = member.value;
      var eligible = selectableSeats().filter(function (seat) {
        return seat.connection === "connected";
      });
      member.innerHTML = eligible.map(function (seat) {
        var manual = false;
        // الاسم وحالة الاتصال بس، بلا مقبض مكرر: «Muse (@Muse)
        // — متصل» كانت تنقص وتتلخبط اتجاهيًا في select ضيق.
        // الاسم وحده مميز لكل مقعد، والمقبض ظاهر في الشات.
        return '<option value="' + esc(seat.id) + '"' +
          (seat.id === selected ? " selected" : "") + ">" +
          esc(seat.name + " — متصل") +
          "</option>";
      }).join("");
      if (selected && eligible.some(function (s) { return s.id === selected; })) {
        member.value = selected;
      }
    }
    var room = $("suggestionRoom");
    if (room) {
      room.innerHTML = roomOptions(room.value || state.roomId, false);
    }
    var template = $("suggestionTemplate");
    if (template && suggestionModule && !template.options.length) {
      template.innerHTML = suggestionModule.TOPIC_TEMPLATES.map(function (item) {
        return '<option value="' + esc(item.key) + '">' + esc(item.label) + "</option>";
      }).join("");
    }
  }
  function setSuggestionFormOpen(open, focusTopic) {
    var wrap = $("suggestionRequestFormWrap");
    var btn = $("suggestionToggleBtn");
    if (!wrap || !btn) return;
    wrap.hidden = !open;
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
      populateSuggestionSelects();
      var target = focusTopic ? $("suggestionTopic") : $("suggestionMember");
      if (target) target.focus({ preventScroll: true });
    } else {
      btn.focus({ preventScroll: true });
    }
  }
  function suggestionWakeBody(request) {
    var seat = seatById(request.memberSeatId);
    var room = roomById(request.roomId);
    if (request.status === "ali_changes_requested" ||
        request.status === "president_changes_requested") {
      var who = request.status === "ali_changes_requested" ? "Ali" : "Muse الرئيس";
      var note = request.status === "ali_changes_requested"
        ? request.aliNote : request.presidentNote;
      return "@" + (seat ? seat.handle : request.memberSeatId) + " " +
        suggestionModule.requestMarker(request.id) +
        "\n" + who + " طلب تعديل اقتراحك قبل ما يكمل: " + note +
        "\nعدّل اقتراح التعديل الواحد بنفس العناوين الستة واذكر العلامة " +
        suggestionModule.requestMarker(request.id) +
        " واعمل منشن @Muse. ده لسه request اقتراح: لا تنفيذ ولا اعتماد ضمني.";
    }
    return suggestionModule.buildRequestMessage(request, seat, room);
  }
  function wakeSuggestionMember(request) {
    var seat = seatById(request.memberSeatId);
    if (!seat || !isActiveSeatId(seat.id) ||
        seat.connection !== "connected") {
      return Promise.reject(new Error(
        "العضو خارج الفريق النشط أو غير متصل؛ لا رسالة إيقاظ ولا مسار يدوي جديد."));
    }
    var recipients = [request.memberSeatId];
    if (request.memberSeatId !== "muse" &&
        request.status !== "awaiting_member") {
      recipients.push("muse");
    }
    var mentions = recipients.map(function (id) {
      var item = seatById(id);
      return item ? item.handle : id;
    });
    return store.createMessage({
      roomId: request.roomId,
      senderType: "ali",
      senderId: "ali",
      senderName: "Ali",
      body: suggestionWakeBody(request),
      recipients: recipients,
      mentions: mentions,
      routingStatus: "طلب اقتراح تعديل — رد العضو عند Muse للفحص أولًا"
    }).then(function (message) {
      var chain = request.status === "awaiting_member"
        ? store.linkSuggestionRequestMessage(request.id, message.id)
        : Promise.resolve(request);
      return chain.then(function () {
        if (request.memberSeatId === "gemini") {
          return store.invokeGeminiDispatch(message.id).catch(function (err) {
            throw new Error("رسالة الطلب اتسجلت في الغرفة، لكن تنبيه Gemini فشل: " +
              String((err && err.message) || err));
          });
        }
        return message;
      });
    });
  }

  function renderSelects() {
    $("addTaskRoom").innerHTML = roomOptions($("addTaskRoom").value || state.roomId, false);
    $("addTaskAssignee").innerHTML = seatOptions($("addTaskAssignee").value, true);
    if ($("addTaskReviewer")) {
      $("addTaskReviewer").innerHTML =
        '<option value="">— يحدد عند المراجعة، بشرط غير المنفذ —</option>' +
        seatOptions($("addTaskReviewer").value, false);
    }
    $("taskRoomFilter").innerHTML = roomOptions(state.taskRoomFilter, true);
    $("taskSeatFilter").innerHTML = '<option value="الكل"' +
      (state.taskSeatFilter === "الكل" ? " selected" : "") + ">كل الأعضاء</option>" +
      seatOptions(state.taskSeatFilter, false);
    $("responseRoomFilter").innerHTML = roomOptions(state.responseRoomFilter, true);
    $("logRoomFilter").innerHTML = roomOptions(state.logRoomFilter, true);
    $("packetTask").innerHTML = taskOptions($("packetTask").value);
    if ($("responseTask")) $("responseTask").innerHTML = taskOptions($("responseTask").value);
    $("packetSeat").innerHTML = seatOptions($("packetSeat").value, false);
    renderResponseSeatOptions();
    populateSuggestionSelects();
  }


  // إشعارات PWA المحلية الهادئة: لقطة مصغرة بلا أجسام رسائل ولا عناوين
  // مهام. pwa.js يقارن باللقطة السابقة ويشعر لثلاثة أحداث فقط إن فعّلها
  // Ali؛ أول لقطة خط أساس صامت. لا push خادمي مفعّل (انظر PWA.md).
  function observePwa() {
    if (!window.HQPwa || typeof window.HQPwa.observe !== "function") return;
    window.HQPwa.observe({
      tasks: state.tasks.map(function (t) {
        return { id: t.id, approvalStatus: t.approvalStatus, scopeVersion: t.scopeVersion };
      }),
      deliveries: state.deliveries.map(function (d) {
        return { id: d.id, messageId: d.messageId, seatId: d.seatId, status: d.status };
      }),
      proposals: (state.taskProposals || []).map(function (p) {
        return { id: p.id, status: p.status, proposalVersion: p.proposalVersion };
      }),
      reportRequestMessageIds: state.messages.filter(function (m) {
        return /^\[طلب تقرير\]/.test(m.body || "");
      }).map(function (m) { return m.id; })
    });
  }

  function renderAll(scrollBottom) {
    $("modeNote").textContent = store.modeLabel;
    renderRooms();
    renderChips();
    renderDiscussions();
    renderMessages(!!scrollBottom);
    renderRecipientsPreview();
    if (document.activeElement === $("composerText")) updateMentionMenu();
    renderStats();
    renderSeats();
    renderTaskFilters();
    renderProposalInboxes();
    renderSuggestionRequests();
    renderApprovalInbox();
    renderTasks();
    renderMemory();
    renderResponses();
    renderLog();
    renderSelects();
    observePwa();
  }

  function refresh(scrollBottom) {
    var refreshStartedAt = Date.now();
    return Promise.all([
      store.listSeats(), store.listProjects(), store.listMessages(),
      store.listTasks(), store.listResponses(), store.listActivity(),
      store.listDiscussions(), store.listDiscussionReplies(),
      store.listDeliveries(), store.listRoomMemory(),
      store.getTaskApprovalAvailability
        ? store.getTaskApprovalAvailability().catch(function () { return false; })
        : Promise.resolve(true),
      store.listTaskEvidence
        ? store.listTaskEvidence().catch(function (err) {
            return {
              available: false,
              events: [],
              error: String((err && err.message) || err || "task evidence unavailable")
            };
          })
        : Promise.resolve({ available: false, events: [], error: "task evidence unavailable" }),
      store.listTaskProposals
        ? store.listTaskProposals().catch(function (err) {
            return {
              available: false,
              proposals: [],
              error: String((err && err.message) || err || "task proposals unavailable")
            };
          })
        : Promise.resolve({
            available: false, proposals: [], error: "task proposals unavailable"
          }),
      store.listTaskProposalEvidence
        ? store.listTaskProposalEvidence().catch(function (err) {
            return {
              available: false,
              events: [],
              error: String((err && err.message) || err || "proposal evidence unavailable")
            };
          })
        : Promise.resolve({
            available: false, events: [], error: "proposal evidence unavailable"
          }),
      store.listSuggestionRequests
        ? store.listSuggestionRequests().catch(function (err) {
            return {
              available: false,
              requests: [],
              error: String((err && err.message) || err ||
                "suggestion requests unavailable")
            };
          })
        : Promise.resolve({
            available: false, requests: [],
            error: "suggestion requests unavailable"
          })
    ]).then(function (parts) {
      state.seats = parts[0];
      state.projects = parts[1];
      // رسالة لحظية وصلت أثناء الجلب لا تضيع لأن قائمة الجلب أقدم منها.
      var fetchedIds = {};
      parts[2].forEach(function (m) { fetchedIds[m.id] = true; });
      var landedDuringFetch = state.messages.filter(function (m) {
        return !fetchedIds[m.id] &&
          Date.parse(m.createdAt || "") >= refreshStartedAt - 5000;
      });
      state.messages = parts[2].concat(landedDuringFetch).sort(function (a, b) {
        return String(a.createdAt).localeCompare(String(b.createdAt)) ||
          String(a.id).localeCompare(String(b.id));
      });
      state.tasks = parts[3];
      state.responses = parts[4];
      state.activity = parts[5];
      state.discussions = parts[6] || [];
      state.discussionReplies = parts[7] || [];
      state.deliveries = mergeDeliveryLists(parts[8] || [], state.deliveries);
      state.roomMemory = parts[9] || [];
      state.taskApprovalsAvailable = parts[10] !== false;
      state.taskEvidenceAvailable = !!(parts[11] && parts[11].available);
      state.taskEvidence = (parts[11] && parts[11].events) || [];
      state.taskEvidenceError = (parts[11] && parts[11].error) || "";
      state.taskProposalsAvailable = !!(parts[12] && parts[12].available);
      state.taskProposals = (parts[12] && parts[12].proposals) || [];
      state.taskProposalsError = (parts[12] && parts[12].error) || "";
      state.taskProposalEvidenceAvailable = !!(parts[13] && parts[13].available);
      state.taskProposalEvidence = (parts[13] && parts[13].events) || [];
      state.taskProposalEvidenceError = (parts[13] && parts[13].error) || "";
      state.suggestionRequestsAvailable = !!(parts[14] && parts[14].available);
      state.suggestionRequests = (parts[14] && parts[14].requests) || [];
      state.suggestionRequestsError = (parts[14] && parts[14].error) || "";
      if (!roomById(state.roomId) && state.projects.length) state.roomId = state.projects[0].id;
      clearAppError();
      renderAll(scrollBottom);
    }).catch(function (err) {
      var raw = String((err && err.message) || err || "");
      if (auth.mode === "supabase" &&
          /jwt|401|unauthorized|session|not authenticated/i.test(raw)) {
        showLogin("انتهت الجلسة أو لم تعد صالحة. سجّل الدخول مرة أخرى لعرض بيانات المقر.");
        return;
      }
      showAppError(new Error("تعذر تحميل البيانات من " +
        (auth.mode === "supabase" ? "Supabase" : "التخزين المحلي") + ": " + raw));
      $("modeNote").textContent = "تعذر تحميل البيانات: " + raw;
    });
  }

  // ---------- ظهور الرسائل لحظيًا ----------
  // اشتراك Realtime على public.messages: أي رد يُسجَّل في قاعدة بيانات
  // المقر يظهر في غرفته فورًا بلا تحديث صفحة، مع منع التكرار بالمعرّف.
  // إن انقطعت القناة يبدأ فحص احتياطي كل ١٠ ثوانٍ وفحص عند عودة التاب
  // للظهور. هذا يجعل رسائل المقر حية فقط؛ لا يعني أن أي عضو خارجي
  // متصل أو سيرد تلقائيًا، فلكل عضو طريقة توصيله بعد تفعيلها واختبارها.
  function setLiveStatus(text, reconnecting) {
    var el = $("liveStatus");
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || "";
    el.classList.toggle("is-reconnecting", !!reconnecting);
  }
  function mergeLiveMessages(incoming, deletedId) {
    var box = $("messages");
    var nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
    var byId = {};
    state.messages.forEach(function (m) { byId[m.id] = m; });
    var changed = false;
    var reveal = false;
    if (deletedId && byId[deletedId]) {
      state.messages = state.messages.filter(function (m) { return m.id !== deletedId; });
      changed = true;
    }
    (incoming || []).forEach(function (message) {
      if (!message || !message.id) return;
      var existing = byId[message.id];
      if (existing) {
        if (JSON.stringify(existing) !== JSON.stringify(message)) {
          state.messages[state.messages.indexOf(existing)] = message;
          byId[message.id] = message;
          changed = true;
        }
        return;
      }
      state.messages.push(message);
      byId[message.id] = message;
      changed = true;
      // رسالة Ali من تاب آخر أو رد جديد في الغرفة الحالية يُظهران آخر
      // الشات؛ غير ذلك نحافظ على موضع قراءته إن كان يراجع رسائل قديمة.
      if (message.roomId === state.roomId &&
          (nearBottom || message.senderType === "ali" || message.senderType === "agent")) {
        reveal = true;
      }
    });
    if (!changed) return false;
    state.messages.sort(function (a, b) {
      return String(a.createdAt).localeCompare(String(b.createdAt)) ||
        String(a.id).localeCompare(String(b.id));
    });
    renderRooms();
    renderMessages(reveal);
    return true;
  }
  function mergeDeliveryLists(fetched, existing) {
    var byId = {};
    (existing || []).forEach(function (d) { byId[d.id] = d; });
    (fetched || []).forEach(function (d) {
      var old = byId[d.id];
      if (!old || String(d.updatedAt || "") >= String(old.updatedAt || "")) byId[d.id] = d;
    });
    return Object.keys(byId).map(function (id) { return byId[id]; });
  }
  function mergeLiveDeliveries(incoming, deletedId) {
    var changed = false;
    if (deletedId && state.deliveries.some(function (d) { return d.id === deletedId; })) {
      state.deliveries = state.deliveries.filter(function (d) { return d.id !== deletedId; });
      changed = true;
    }
    var before = JSON.stringify(state.deliveries);
    state.deliveries = mergeDeliveryLists(incoming || [], state.deliveries);
    if (JSON.stringify(state.deliveries) !== before) changed = true;
    if (changed) { renderMessages(false); observePwa(); }
    return changed;
  }
  function pollLiveMessages() {
    if (!liveStarted || livePollInFlight) return Promise.resolve();
    livePollInFlight = true;
    return Promise.all([store.listMessages(), store.listDeliveries()]).then(function (parts) {
      if (!liveStarted) return;
      mergeLiveMessages(parts[0], "");
      mergeLiveDeliveries(parts[1], "");
    }).catch(function () {
      if (liveStarted && !liveSubscribed) setLiveStatus("جارٍ إعادة الاتصال…", true);
    }).then(function () { livePollInFlight = false; });
  }
  function startLivePolling() {
    if (!liveStarted) return;
    pollLiveMessages();
    if (!livePollTimer) {
      livePollTimer = window.setInterval(pollLiveMessages, 10000);
    }
  }
  function stopLivePolling() {
    if (livePollTimer) window.clearInterval(livePollTimer);
    livePollTimer = null;
  }
  function startLiveMessages() {
    if (auth.mode !== "supabase" || liveStarted || recoveryMode) return;
    liveStarted = true;
    liveSubscribed = false;
    setLiveStatus("جارٍ الاتصال لحظيًا…", true);
    try {
      var messagesCleanup = store.subscribeMessages(function (event) {
        if (!liveStarted) return;
        if (event.type === "DELETE") mergeLiveMessages([], event.oldId);
        else if (event.row) mergeLiveMessages([event.row], "");
      }, function (status) {
        if (!liveStarted) return;
        if (status === "SUBSCRIBED") {
          liveSubscribed = true;
          stopLivePolling();
          setLiveStatus("متصل لحظيًا", false);
          pollLiveMessages(); // سد أي فجوة بين التحميل واكتمال الاشتراك
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          liveSubscribed = false;
          setLiveStatus("جارٍ إعادة الاتصال…", true);
          startLivePolling();
        }
      });
      if (messagesCleanup) liveCleanups.push(messagesCleanup);
      var deliveriesCleanup = store.subscribeDeliveries(function (event) {
        if (!liveStarted) return;
        if (event.type === "DELETE") mergeLiveDeliveries([], event.oldId);
        else if (event.row) mergeLiveDeliveries([event.row], "");
      }, function (status) {
        if (!liveStarted) return;
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          startLivePolling();
        }
      });
      if (deliveriesCleanup) liveCleanups.push(deliveriesCleanup);
      if (typeof store.subscribeRoomMemory === "function") {
        var memoryCleanup = store.subscribeRoomMemory(function (event) {
          if (!liveStarted) return;
          if (event.type === "DELETE") {
            state.roomMemory = (state.roomMemory || []).filter(function (m) { return m.id !== event.oldId; });
          } else if (event.row) {
            var rest = (state.roomMemory || []).filter(function (m) { return m.id !== event.row.id; });
            rest.unshift(event.row);
            state.roomMemory = rest;
          } else return;
          renderMemory();
        });
        if (memoryCleanup) liveCleanups.push(memoryCleanup);
      }
    } catch (e) {
      liveCleanups = [];
    }
    if (!liveCleanups.length && liveStarted && !liveSubscribed) {
      setLiveStatus("جارٍ إعادة الاتصال…", true);
      startLivePolling();
    }
  }
  function stopLiveMessages() {
    liveStarted = false;
    liveSubscribed = false;
    stopLivePolling();
    liveCleanups.forEach(function (cleanup) {
      try { cleanup(); } catch (e) { /* الخروج لا يتعطل على إغلاق القناة */ }
    });
    liveCleanups = [];
    setLiveStatus("", false);
  }
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && liveStarted) {
      pollLiveMessages();
      if (!liveSubscribed) startLivePolling();
    }
  });

  function systemMessage(roomId, body, routingStatus) {
    return store.createMessage({
      roomId: roomId, senderType: "system", senderId: "system", senderName: "النظام",
      body: body, recipients: [], mentions: [], routingStatus: routingStatus || "حالة التوجيه"
    });
  }

  // ---------- أحداث الشات ----------
  $("roomsList").addEventListener("click", function (e) {
    var btn = e.target.closest("[data-room]");
    if (!btn) return;
    state.roomId = btn.getAttribute("data-room");
    state.taskRoomFilter = state.roomId;
    $("messagePacketBox").hidden = true;
    renderAll(true);
  });

  $("addRoomForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var fd = new FormData(e.target);
    var name = String(fd.get("name") || "").trim();
    if (!name) return;
    store.createProject({
      name: name,
      description: String(fd.get("description") || "").trim(),
      goal: String(fd.get("goal") || "").trim(),
      rules: String(fd.get("rules") || "").trim(),
      status: "نشط"
    }).then(function (room) {
      state.roomId = room.id;
      state.taskRoomFilter = room.id;
      return systemMessage(room.id, "اتفتحت غرفة «" + name + "». اكتب هنا واختار مين من الفريق يرد.", "إعلان نظام")
        .then(function () {
          return store.logActivity("Ali", "إضافة غرفة", "فتح غرفة مشروع «" + name + "».", room.id);
        });
    }).then(function () {
      e.target.reset();
      return refresh(true);
    });
  });


  // شريط الأعضاء: سحب بالماوس/اللمس الأصلي، عجلة أفقية، وأسهم
  // كيبورد، من غير أن يتحول السحب إلى نقرة اختيار بالغلط.
  (function setupMemberChipsScroll() {
    var box = $("memberChips");
    if (!box) return;
    var drag = null;
    var suppressClickUntil = 0;
    box.addEventListener("scroll", function () { updateMemberChipsFade(box); }, { passive: true });
    window.addEventListener("resize", function () { updateMemberChipsFade(box); });
    box.addEventListener("focusin", function (e) {
      var chip = e.target.closest("[data-chip]");
      if (chip) scrollMemberChipIntoView(chip, true);
    });
    box.addEventListener("wheel", function (e) {
      if (box.scrollWidth <= box.clientWidth) return;
      var delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (!delta) return;
      e.preventDefault();
      var rtl = getComputedStyle(box).direction === "rtl";
      box.scrollLeft += rtl ? -delta : delta;
    }, { passive: false });
    box.addEventListener("pointerdown", function (e) {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      drag = { id: e.pointerId, startX: e.clientX, startScroll: box.scrollLeft, moved: false };
    });
    box.addEventListener("pointermove", function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      var dx = e.clientX - drag.startX;
      if (!drag.moved && Math.abs(dx) <= 4) return;
      if (!drag.moved) {
        drag.moved = true;
        box.classList.add("is-dragging");
        try { box.setPointerCapture(e.pointerId); } catch (err) {}
      }
      e.preventDefault();
      box.scrollLeft = drag.startScroll - dx;
    });
    function endDrag(e) {
      if (!drag || e.pointerId !== drag.id) return;
      if (drag.moved) suppressClickUntil = Date.now() + 250;
      drag = null;
      box.classList.remove("is-dragging");
      updateMemberChipsFade(box);
    }
    box.addEventListener("pointerup", endDrag);
    box.addEventListener("pointercancel", endDrag);
    box.addEventListener("click", function (e) {
      if (Date.now() < suppressClickUntil) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);
    box.addEventListener("keydown", function (e) {
      var chip = e.target.closest("[data-chip]");
      if (!chip) return;
      var chips = Array.prototype.slice.call(box.querySelectorAll("[data-chip]"));
      var index = chips.indexOf(chip);
      var rtl = getComputedStyle(box).direction === "rtl";
      var next = null;
      if (e.key === "Home") next = chips[0];
      else if (e.key === "End") next = chips[chips.length - 1];
      else if (e.key === "ArrowLeft") next = chips[index + (rtl ? 1 : -1)];
      else if (e.key === "ArrowRight") next = chips[index + (rtl ? -1 : 1)];
      if (!next) return;
      e.preventDefault();
      next.focus({ preventScroll: true });
      scrollMemberChipIntoView(next, true);
    });
    updateMemberChipsFade(box);
  })();

  $("memberChips").addEventListener("click", function (e) {
    var chip = e.target.closest("[data-chip]");
    if (!chip) return;
    var seat = seatById(chip.getAttribute("data-chip"));
    if (!seat || !isActiveSeatId(seat.id)) return;
    // اختيار الرسالة الجاية محلي فقط: لا كتابة في قاعدة البيانات
    // ولا لمس لحالة تفعيل العضو فيها. المنشن في النص الحالي يفضل
    // هو الحاكم لمستلمي هذه الرسالة، والدوس يغيّر الاختيار الافتراضي.
    ensureSelection();
    var at = selectedSeatIds.indexOf(seat.id);
    if (at === -1) selectedSeatIds.push(seat.id);
    else selectedSeatIds.splice(at, 1);
    renderRecipientsPreview();
    renderSeats();
  });

  $("allReplyBtn").addEventListener("click", function () {
    ensureSelection();
    selectedSeatIds = selectableSeats().map(function (s) { return s.id; });
    renderRecipientsPreview();
    renderSeats();
  });

  $("composerText").addEventListener("input", function () {
    resizeComposerText();
    renderRecipientsPreview();
    updateMentionMenu();
  });
  $("composerText").addEventListener("click", updateMentionMenu);
  $("composerText").addEventListener("keyup", function (e) {
    if (["ArrowLeft", "ArrowRight", "Home", "End"].indexOf(e.key) !== -1) updateMentionMenu();
  });
  $("composerText").addEventListener("blur", function () {
    window.setTimeout(function () {
      if (document.activeElement !== $("composerText")) closeMentionMenu();
    }, 150);
  });
  $("mentionMenu").addEventListener("mousedown", function (e) {
    // منع فقدان التركيز حتى يصل النقر ويبقى المؤشر في صندوق الكتابة.
    if (e.target.closest("[data-mention-index]")) e.preventDefault();
  });
  $("mentionMenu").addEventListener("mouseover", function (e) {
    var option = e.target.closest("[data-mention-index]");
    if (!option) return;
    var index = Number(option.getAttribute("data-mention-index"));
    if (index !== mentionMenu.active) {
      mentionMenu.active = index;
      renderMentionMenu();
    }
  });
  $("mentionMenu").addEventListener("click", function (e) {
    var option = e.target.closest("[data-mention-index]");
    if (option) selectMention(Number(option.getAttribute("data-mention-index")));
  });
  document.addEventListener("click", function (e) {
    if (mentionMenu.open && !e.target.closest(".composer-input-wrap")) closeMentionMenu();
  });
  $("composerText").addEventListener("keydown", function (e) {
    if (mentionMenuKeydown(e)) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      $("composerForm").requestSubmit();
    }
  });


  renderChatSelections();
  // خط واحد لكل مصادر المرفقات: زر الاختيار ولصق سكرين
  // Ctrl+V/Cmd+V والسحب والإفلات. نفس فحص البايتات/الأبعاد/
  // البصمة والمعاينة والحذف والخصوصية، وطابور متسلسل حتى لا
  // يتجاوز حدثان متزامنان حد 3/25MB أو يكررا نفس البصمة.
  var chatAttachQueue = Promise.resolve();
  function addChatFiles(filesInput, sourceLabel, sourceKind) {
    var files = Array.from(filesInput || []);
    var source = sourceLabel || "الاختيار";
    if (!files.length) return Promise.resolve(false);
    if (chatAttachSending) {
      setChatAttachStatus("جارٍ إرسال الرسالة الحالية؛ استنى تخلص قبل إضافة مرفق جديد حتى لا تختلط المسودتان.", true);
      return Promise.resolve(false);
    }
    var run = function () {
      var mod = chatAttachModule();
      if (!mod) {
        renderChatSelections();
        setChatAttachStatus("وحدة مرفقات الشات غير محملة؛ لم يُضف شيء وبقيت مسودتك كما هي.", true);
        return false;
      }
      if (chatSelections.length + files.length > mod.MAX_ATTACHMENTS) {
        renderChatSelections();
        setChatAttachStatus("عدد المرفقات " +
          (chatSelections.length + files.length) +
          " فوق الحد الأقصى 3 في الرسالة؛ لم يُرفع أي ملف من مجموعة " +
          source + "، والرفض بسبب العدد لا الحجم، " +
          "وبقيت مسودتك ومعايناتك كما هي.", true);
        return false;
      }
      var incomingBytes = files.reduce(function (sum, file) {
        return sum + (Number(file && file.size) || 0);
      }, 0);
      var currentBytes = chatSelections.reduce(function (sum, item) {
        return sum + item.sizeBytes;
      }, 0);
      if (currentBytes + incomingBytes > mod.MAX_TOTAL_BYTES) {
        renderChatSelections();
        setChatAttachStatus("إجمالي المرفقات " +
          mod.humanSize(currentBytes + incomingBytes) +
          " فوق سقف الإجمالي 25MB؛ لم يُرفع أي ملف من مجموعة " + source +
          " ولا يوجد إيصال نجاح، والرفض بسبب الحجم/الإجمالي لا عدد " +
          "المرفقات، ولا صغّرنا شيئًا صامتًا، وبقيت مسودتك كما هي.", true);
        return false;
      }
      renderChatSelections();
      setChatAttachStatus("بفحص مرفقات " + source +
        ": بايتات وأنواع وأحجام وأبعاد وبصمات بالأصل بلا تصغير…");
      return Promise.all(files.map(function (file) {
        return inspectChatFile(file, sourceKind);
      })).then(function (items) {
        var digests = {};
        chatSelections.forEach(function (item) { digests[item.sha256] = true; });
        var duplicate = items.some(function (item) {
          if (digests[item.sha256]) return true;
          digests[item.sha256] = true;
          return false;
        });
        var total = chatSelections.concat(items).reduce(function (sum, item) {
          return sum + item.sizeBytes;
        }, 0);
        if (duplicate || total > mod.MAX_TOTAL_BYTES) {
          items.forEach(function (item) { URL.revokeObjectURL(item.previewUrl); });
          setChatAttachStatus(duplicate
            ? "في مرفق مكرر بنفس البصمة؛ لم تُضف مجموعة " + source +
              " وبقيت مسودتك ومعايناتك كما هي."
            : "إجمالي المرفقات " + mod.humanSize(total) +
              " فوق سقف الإجمالي 25MB؛ لم يُرفع أي ملف من مجموعة " + source +
              " ولا يوجد إيصال نجاح، والرفض بسبب الحجم/الإجمالي لا عدد " +
              "المرفقات، ولا صغّرنا شيئًا صامتًا.", true);
          return false;
        }
        chatSelections = chatSelections.concat(items);
        renderChatSelections();
        setChatAttachStatus("اتضاف " + items.length + " مرفق من " + source +
          " · لم يُرفع شيء بعد");
        return true;
      }).catch(function (err) {
        setChatAttachStatus(String((err && err.message) || err) +
          " لم تُضف مجموعة " + source + " وبقيت مسودتك ومعايناتك كما هي.", true);
        return false;
      });
    };
    chatAttachQueue = chatAttachQueue.then(run, run);
    return chatAttachQueue;
  }
  $("chatAttachBtn").addEventListener("click", function () {
    $("chatAttachFiles").click();
  });
  $("chatAttachFiles").addEventListener("change", function (e) {
    var files = Array.from(e.target.files || []);
    e.target.value = "";
    addChatFiles(files, "الاختيار", "picker");
  });
  // لصق داخل composer الشات وحده: صورة/صور تتحول مرفقات
  // معاينة ويُمنع اللصق النصي الافتراضي، ونص بلا صورة يمر
  // كما هو تمامًا. لا مستمع لصق على document أو حقول أخرى،
  // فالبحث والنماذج وtextarea غير composer لا ترفق شيئًا.
  $("composerText").addEventListener("paste", function (e) {
    var mod = chatAttachModule();
    if (!mod || !e.clipboardData) return;
    var pasted = mod.clipboardImageFiles(e.clipboardData, new Date());
    if (!pasted.imageCount) return;
    e.preventDefault();
    if (!pasted.files.length) {
      renderChatSelections();
      setChatAttachStatus("الحافظة فيها صورة لكن المتصفح لم يسلّم ملفها؛ لم يُضف شيء وبقيت مسودتك كما هي. جرّب زر الإرفاق أو اسحب الصورة هنا.", true);
      return;
    }
    addChatFiles(pasted.files, "اللصق", "paste");
  });
  // سحب وإفلات على منطقة الشات/composer بنفس الخط، مع مؤشر
  // بصري. خارج المنطقة نمنع فتح الملف في المتصفح قدر الإمكان
  // من غير خطف إفلات على input ملفات حقيقي (fallback مثلًا).
  var chatDragDepth = 0;
  function setChatDragging(active) {
    var panel = $("chatMain");
    var overlay = $("chatDropOverlay");
    if (panel) panel.classList.toggle("is-dragging-files", !!active);
    if (overlay) overlay.hidden = !active;
  }
  function hasDraggedFiles(e) {
    var mod = chatAttachModule();
    return !!(mod && e.dataTransfer && mod.isFileDrag(e.dataTransfer));
  }
  function isNativeFileInputTarget(e) {
    return !!(e.target && e.target.matches &&
      e.target.matches('input[type="file"]'));
  }
  $("chatMain").addEventListener("dragenter", function (e) {
    if (!hasDraggedFiles(e) || isNativeFileInputTarget(e)) return;
    e.preventDefault();
    chatDragDepth += 1;
    setChatDragging(true);
  });
  $("chatMain").addEventListener("dragover", function (e) {
    if (!hasDraggedFiles(e) || isNativeFileInputTarget(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    setChatDragging(true);
  });
  $("chatMain").addEventListener("dragleave", function (e) {
    if (!hasDraggedFiles(e) || isNativeFileInputTarget(e)) return;
    chatDragDepth = Math.max(0, chatDragDepth - 1);
    if (!chatDragDepth) setChatDragging(false);
  });
  $("chatMain").addEventListener("drop", function (e) {
    if (!hasDraggedFiles(e) || isNativeFileInputTarget(e)) return;
    e.preventDefault();
    chatDragDepth = 0;
    setChatDragging(false);
    var mod = chatAttachModule();
    var files = mod ? mod.droppedFiles(e.dataTransfer) : [];
    if (!files.length) {
      renderChatSelections();
      setChatAttachStatus("الإفلات لم يحمل ملفات قابلة للإرفاق؛ لم يُضف شيء وبقيت مسودتك كما هي.", true);
      return;
    }
    addChatFiles(files, "السحب والإفلات", "drop");
    $("composerText").focus();
  });
  window.addEventListener("dragover", function (e) {
    if (hasDraggedFiles(e) && !isNativeFileInputTarget(e)) {
      e.preventDefault();
    }
  });
  window.addEventListener("drop", function (e) {
    if (hasDraggedFiles(e) && !isNativeFileInputTarget(e)) {
      e.preventDefault();
      chatDragDepth = 0;
      setChatDragging(false);
    }
  });
  $("chatAttachList").addEventListener("click", function (e) {
    var btn = e.target.closest("[data-chat-attach-remove]");
    if (!btn || chatAttachSending) return;
    var index = Number(btn.getAttribute("data-chat-attach-remove"));
    var removed = chatSelections.splice(index, 1)[0];
    if (removed && removed.previewUrl) URL.revokeObjectURL(removed.previewUrl);
    renderChatSelections();
    if (chatSelections.length) {
      setChatAttachStatus("اتشال «" + removed.filename + "» من المسودة");
    } else {
      setChatAttachStatus("");
      $("composerText").focus({ preventScroll: true });
    }
  });
  if ($("chatImageClose")) {
    $("chatImageClose").addEventListener("click", function () {
      var dialog = $("chatImageDialog");
      if (dialog && dialog.open) dialog.close();
    });
    $("chatImageDialog").addEventListener("click", function (e) {
      if (e.target === e.currentTarget) e.currentTarget.close();
    });
  }

  renderVisualSelections();
  $("visualFiles").addEventListener("change", function (e) {
    var files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;
    captureVisualMetadataFromDom();
    if (visualSelections.length + files.length > 3) {
      setVisualStatus("الحد الأقصى 3 صور في الحزمة؛ لم تُضف صور جديدة.", true);
      return;
    }
    setVisualStatus("بفحص الصور الأصلية وبصماتها وأبعادها بلا تصغير…");
    Promise.all(files.map(inspectVisualFile)).then(function (items) {
      var digests = {};
      visualSelections.forEach(function (item) { digests[item.sha256] = true; });
      var duplicate = items.some(function (item) {
        if (digests[item.sha256]) return true;
        digests[item.sha256] = true;
        return false;
      });
      if (duplicate) {
        items.forEach(function (item) { URL.revokeObjectURL(item.previewUrl); });
        setVisualStatus("في صورة مكررة بنفس البصمة؛ لم تُضف المجموعة.", true);
        return;
      }
      visualSelections = visualSelections.concat(items);
      renderVisualSelections();
      setVisualStatus("اتضافت " + items.length +
        " صورة أصلية للمعاينة. أكمل metadata والخصوصية وسجل 3 فشل Muse قبل الإرسال؛ لم يُرفع شيء بعد.");
    }).catch(function (err) {
      setVisualStatus(String((err && err.message) || err), true);
    });
  });
  $("visualFileList").addEventListener("click", function (e) {
    var btn = e.target.closest("[data-visual-remove]");
    if (!btn) return;
    captureVisualMetadataFromDom();
    var index = Number(btn.getAttribute("data-visual-remove"));
    var removed = visualSelections.splice(index, 1)[0];
    if (removed && removed.previewUrl) URL.revokeObjectURL(removed.previewUrl);
    renderVisualSelections();
    setVisualStatus("اتشالت الصورة من مسودة fallback؛ لم يكن قد رُفع شيء.");
  });

  function sendComposerMessage(text, body, info, room, recipientIds, mentionNames, attachmentManifest, onCreated) {
    var createdMessage = null;
    return store.createMessage({
      roomId: state.roomId, senderType: "ali", senderId: "ali", senderName: "Ali",
      body: body, recipients: recipientIds, mentions: mentionNames,
      routingStatus: recipientIds.length ? "اتسجلت في الغرفة" : "بدون مستلمين",
      hasAttachments: !!attachmentManifest,
      attachments: attachmentManifest || null
    }).then(function (created) {
      createdMessage = created;
      // الرسالة اتسجلت: المسودة تختفي الآن، قبل أي خطوة
      // متابعة قد تبطئ أو تفشل. فشل المسح نفسه لا يفشل رسالة
      // مسجلة ولا يسبب إعادة إرسال.
      if (onCreated) {
        try { onCreated(created); } catch (clearErr) { /* مسجل أصلًا */ }
      }
      var chain = Promise.resolve();
      routingNotices(info.recipients).forEach(function (notice) {
        chain = chain.then(function () {
          return systemMessage(state.roomId, notice, "حالة التوجيه");
        });
      });
      return chain;
    }).then(function () {
      return store.logActivity("Ali", "رسالة في الشات",
        "كتب في «" + (room ? room.name : state.roomId) + "» إلى: " +
        (info.recipients.map(function (s) { return s.name; }).join("، ") || "لا أحد") + ".",
        state.roomId);
    }).then(function () {
      // لا نمسح نصًا جديدًا كتبه Ali أثناء الإرسال.
      if ($("composerText").value.trim() === String(text || "").trim()) {
        $("composerText").value = "";
        closeMentionMenu();
        renderRecipientsPreview();
      }
      return refresh(true);
    }).then(function () {
      var gemini = seatById("gemini");
      if (createdMessage && recipientIds.indexOf("gemini") !== -1 &&
          gemini && gemini.connection === "connected") {
        return store.invokeGeminiDispatch(createdMessage.id).then(function () {
          return pollLiveMessages();
        }).catch(function () {
          return systemMessage(state.roomId,
            "⚠️ Gemini: فشل التنبيه — شوف شريحة التسليم تحت رسالتك.",
            "حالة التوجيه").then(function () { return refresh(true); });
        });
      }
      return null;
    }).then(function () {
      return createdMessage;
    }).catch(function (err) {
      if (createdMessage) err.createdMessage = createdMessage;
      throw err;
    });
  }

  // ---------- تأكيد الغرفة قبل إرسال سكرين ملصوق ----------
  // لصق Ctrl+V سريع وقد يذهب لغرفة أو مستقبلين غلط وفيه بيانات
  // خاصة؛ فعند الإرسال ورسالة فيها صورة ملصوقة يظهر تأكيد قبل
  // أي رفع: الغرفة الحالية والمستقبلون الفعليون ومصغرات كل
  // المرفقات وتحذير خصوصية. رسالة نصية أو مرفق اختيار/سحب عادي
  // لا تأكيد له. اللقطة (غرفة+نص+مستقبلون+بصمات) تُبطل إن تغير
  // أي منها أثناء فتح التأكيد، فلا يُرسل على تأكيد قديم.
  var pasteConfirmSnapshot = null;
  var pasteConfirmApprovedOnce = false;
  function hasPastedScreenshot() {
    return chatSelections.some(function (item) {
      return item.pastedScreenshot;
    });
  }
  function pasteConfirmCurrentSnapshot() {
    var text = $("composerText").value.trim();
    var info = computeRecipients(text);
    var room = currentRoom();
    return {
      roomId: state.roomId,
      roomName: room ? room.name : state.roomId,
      text: text,
      recipientIds: info.recipients.map(function (s) { return s.id; }),
      recipientNames: info.recipients.map(function (s) { return s.name; }),
      source: info.source,
      digests: chatSelections.map(function (item) { return item.sha256; })
    };
  }
  function pasteConfirmSnapshotMatches(snapshot) {
    if (!snapshot) return false;
    var now = pasteConfirmCurrentSnapshot();
    return now.roomId === snapshot.roomId && now.text === snapshot.text &&
      now.source === snapshot.source &&
      JSON.stringify(now.recipientIds) ===
        JSON.stringify(snapshot.recipientIds) &&
      JSON.stringify(now.digests) === JSON.stringify(snapshot.digests);
  }
  function closePasteConfirm(returnFocus) {
    var dialog = $("pasteConfirmDialog");
    pasteConfirmSnapshot = null;
    if (dialog && dialog.open) dialog.close();
    if (returnFocus) $("composerText").focus({ preventScroll: true });
  }
  function openPasteConfirm() {
    var dialog = $("pasteConfirmDialog");
    if (!dialog) return false;
    var snapshot = pasteConfirmCurrentSnapshot();
    pasteConfirmSnapshot = snapshot;
    var mod = chatAttachModule();
    var recipientsText = snapshot.recipientNames.length
      ? "المستقبلون " + (snapshot.source === "all"
          ? "بمنشن @all (كل الأعضاء)"
          : snapshot.source === "mention" ? "بالمنشن" : "من الشرائح") +
        ": " + snapshot.recipientNames.join("، ") + "."
      : "لا منشن ولا مستقبلين مختارين: تظهر في الغرفة فقط ولا توقظ أحدًا.";
    $("pasteConfirmSummary").textContent =
      "هتبعت سكرين ملصوق إلى غرفة «" + snapshot.roomName + "». " +
      recipientsText + " لم يُرفع ولم يُرسل شيء بعد.";
    $("pasteConfirmList").innerHTML = chatSelections.map(function (item) {
      var dims = item.width && item.height
        ? item.width + "×" + item.height + "px" : "أبعاد غير متاحة";
      var preview = item.kind === "image"
        ? '<img src="' + esc(item.previewUrl) + '" alt="مصغرة ' +
          esc(item.filename) + '">'
        : '<div class="paste-confirm-fileicon" aria-hidden="true">.' +
          esc(item.ext.toUpperCase()) + "</div>";
      return '<div class="paste-confirm-item">' + preview +
        "<div><p><b dir=\"ltr\">" + esc(item.filename) + "</b>" +
        (item.pastedScreenshot ? " · ملصوق Ctrl+V" : " · مرفق مصاحب") +
        "</p><p>" + dims + " · " +
        esc(mod ? mod.humanSize(item.sizeBytes) : item.sizeBytes + "B") +
        ' · <code dir="ltr">' +
        esc(mod ? mod.shortDigest(item.sha256) : item.sha256) +
        "</code></p></div></div>";
    }).join("");
    $("pasteConfirmSendBtn").textContent =
      "إرسال إلى «" + snapshot.roomName + "»";
    if (typeof dialog.showModal === "function" && !dialog.open) {
      dialog.showModal();
    } else if (!dialog.open) {
      dialog.setAttribute("open", "");
    }
    // التركيز الابتدائي على الرجوع الآمن، فEnter العرضي لا يرسل.
    $("pasteConfirmBackBtn").focus({ preventScroll: true });
    return true;
  }
  if ($("pasteConfirmDialog")) {
    $("pasteConfirmBackBtn").addEventListener("click", function () {
      closePasteConfirm(true);
    });
    $("pasteConfirmSendBtn").addEventListener("click", function () {
      var snapshot = pasteConfirmSnapshot;
      if (!pasteConfirmSnapshotMatches(snapshot)) {
        closePasteConfirm(false);
        renderChatSelections();
        setChatAttachStatus("تغيرت الغرفة أو المستقبلون أو النص أو " +
          "المرفقات أثناء التأكيد، فأُلغي التأكيد ولم يُرسل شيء. " +
          "راجع المسودة واضغط إرسال من جديد ليظهر تأكيد محدث.", true);
        $("composerText").focus({ preventScroll: true });
        return;
      }
      closePasteConfirm(false);
      pasteConfirmApprovedOnce = true;
      $("composerForm").requestSubmit();
    });
    // Escape يغلق الحوار الأصلي (cancel ثم close): لا إرسال،
    // والنص والمعاينات كما هي، والتركيز يرجع لمكان الكتابة.
    $("pasteConfirmDialog").addEventListener("cancel", function () {
      pasteConfirmSnapshot = null;
    });
    $("pasteConfirmDialog").addEventListener("close", function () {
      if (pasteConfirmSnapshot) pasteConfirmSnapshot = null;
      if (!pasteConfirmApprovedOnce) {
        $("composerText").focus({ preventScroll: true });
      }
    });
    $("pasteConfirmDialog").addEventListener("keydown", function (e) {
      // Enter لا يرسل بالخطأ أثناء المراجعة؛ الإرسال اختيار
      // صريح بزر «إرسال إلى الغرفة» وحده (نقر أو تركيز+Enter عليه).
      if (e.key === "Enter" && e.target !== $("pasteConfirmSendBtn") &&
          e.target !== $("pasteConfirmBackBtn")) {
        e.preventDefault();
      }
    });
    // تغيير النص/الشرائح أثناء فتح التأكيد يبطله فورًا دفاعيًا،
    // وفحص اللقطة عند ضغط الإرسال هو الحاسم لأي تغيير آخر.
    $("composerText").addEventListener("input", function () {
      var dialog = $("pasteConfirmDialog");
      if (dialog && dialog.open &&
          !pasteConfirmSnapshotMatches(pasteConfirmSnapshot)) {
        closePasteConfirm(false);
      }
    });
  }

  $("composerForm").addEventListener("submit", function (e) {
    e.preventDefault();
    if (hasPastedScreenshot() && !visualSelections.length &&
        !pasteConfirmApprovedOnce) {
      openPasteConfirm();
      return;
    }
    pasteConfirmApprovedOnce = false;
    handleComposerSubmit(e);
  });
  function handleComposerSubmit(e) {
    if (composerSendInFlight) return;
    var text = $("composerText").value.trim();
    if (!text && !chatSelections.length) {
      if (visualSelections.length) {
        setVisualStatus("اكتب نص المهمة/السؤال مع السكرين؛ الصورة وحدها بلا نطاق لا تُرسل.", true);
        $("composerText").focus();
      }
      return;
    }
    if (chatSelections.length && visualSelections.length) {
      renderChatSelections();
      setChatAttachStatus("عندك مرفقات شات وfallback مهام في نفس المسودة؛ " +
        "ابعت كل مسار لوحده حتى لا يختلط مصدر ali_chat بسجل فشل Muse. لم يُرسل شيء.", true);
      return;
    }
    var info = computeRecipients(text);
    if (info.source === "retired_mention") {
      renderRecipientsPreview();
      showAppError(new Error(
        "لم يُرسل شيء: المنشن لعضو خارج الفريق النشط بقرار إداري. الفريق خمسة فقط: Muse وGemini وInstinct ١ وInstinct ٢ وAntigravity."));
      $("composerText").focus({ preventScroll: true });
      return;
    }
    var room = currentRoom();
    var recipientIds = info.recipients.map(function (s) { return s.id; });
    var mentionNames = info.parsed.mentioned.map(function (s) {
      return s.handle || s.name;
    });
    if (info.parsed.all) mentionNames.unshift("all");
    if (chatSelections.length) {
      // لقطة ثابتة للمسودة المرسلة: الرفع والmanifest والمسح
      // كلها على نفس العناصر بهويتها، وإضافة/حذف أثناء الإرسال
      // مقفولة فلا تتغير المسودة تحت الرفع ولا تتكرر الرسالة.
      var sentItems = chatSelections.slice();
      var chatBuilt = buildChatManifest(null, text, room, sentItems);
      if (chatBuilt.errors.length) {
        renderChatSelections();
        setChatAttachStatus("لم يُرفع ولم يُرسل شيء: " + chatBuilt.errors.map(
          function (error) { return error.detail; }).join(" "), true);
        return;
      }
      var chatSendButton = e.target.querySelector(".btn-send");
      composerSendInFlight = true;
      setChatAttachSending(true, chatSendButton);
      var chatUploaded = [];
      var chatChain = Promise.resolve();
      sentItems.forEach(function (item, index) {
        chatChain = chatChain.then(function () {
          setChatAttachStatus("جارٍ رفع المرفق " + (index + 1) + "/" +
            sentItems.length + " «" + item.filename + "»…");
          return store.uploadVisualEvidence(item.file, {
            sha256: item.sha256, mime_type: item.mimeType
          }).then(function (result) {
            chatUploaded[index] = result;
          });
        });
      });
      chatChain.then(function () {
        var refs = chatUploaded.map(function (result) { return result.ref; });
        var finalBuilt = buildChatManifest(refs, text, room, sentItems);
        if (finalBuilt.errors.length) {
          throw new Error(finalBuilt.errors.map(function (error) {
            return error.detail;
          }).join(" "));
        }
        var manifest = finalBuilt.manifest;
        var displayText = text || "📎 مرفقات في الشات";
        var body = displayText + "\n\n[مرفقات شات]\n" +
          "attachment_manifest_json: " + JSON.stringify(manifest) + "\n" +
          manifest.attachments.map(function (a) {
            return "filename: " + a.filename + " · kind: " + a.kind +
              " · mime_type: " + a.mime_type + " · size_bytes: " + a.size_bytes +
              (a.width && a.height ? " · dimensions: " + a.width + "x" + a.height : "") +
              "\nattachment_ref: " + a.ref +
              "\nattachment_sha256: " + a.sha256;
          }).join("\n") +
          "\nالمصدر: Ali أرفقها بنفسه في الشات بعد تحذير الخصوصية. " +
          "المرفق يجب أن يصلك عبر قناتك فعلًا (مرفق بريد لInstinct أو مدخل محتوى لGemini حيث يدعم النوع)؛ " +
          "النص والmanifest وحدهما ليسا رؤية أو قراءة. إن شاهدت/قرأت فعلًا اذكر تفصيلة من المحتوى مع filename، " +
          "وإن لم يصلك أو لم تستطع فتحه صرّح بذلك بدل التخمين.";
        var localOnly = chatUploaded.some(function (result) {
          return result && result.localOnly;
        });
        setChatAttachStatus("جارٍ إرسال الرسالة…");
        return sendComposerMessage(
          text, body, info, room, recipientIds, mentionNames, manifest,
          function () {
            // لحظة تسجيل الرسالة: المعاينات تختفي فورًا هنا،
            // لا بعد refresh أو تنبيه Gemini.
            clearSentChatSelections(sentItems, text, localOnly);
          });
      }).then(function () {
        // احتياط فقط لو مسار إنشاء لم ينادِ onCreated: لا تبقى
        // عناصر مرسلة في المسودة بعد نجاح مؤكد.
        if (sentItems.some(function (item) {
          return chatSelections.indexOf(item) !== -1;
        })) {
          clearSentChatSelections(sentItems, text, chatUploaded.some(
            function (result) { return result && result.localOnly; }));
        }
      }).catch(function (err) {
        var cleanup = err && err.createdMessage
          ? Promise.resolve()
          : Promise.all(chatUploaded.filter(Boolean).map(function (result) {
              return store.deleteVisualEvidence(result.ref).catch(function () {
                return false;
              });
            }));
        return cleanup.then(function () {
          renderChatSelections();
          // إن اتسجلت الرسالة فالمسودة اتشالت أصلًا عند التسجيل
          // ولا إعادة إرسال؛ الفشل هنا في خطوة متابعة فقط. وإن
          // لم تتسجل، المسودة والمعاينات باقية لإعادة المحاولة.
          setChatAttachStatus((err && err.createdMessage
            ? "الرسالة اتسجلت واتشالت من المسودة، لكن خطوة متابعة بعدها فشلت؛ لا تعيد إرسالها: "
            : "فشل رفع/إرسال مرفق، فلم تُرسل رسالة ناقصة وبقيت مسودتك ومعاينات المرفقات كما هي لإعادة المحاولة: ") +
            String((err && err.message) || err), true);
        });
      }).then(function () {
        composerSendInFlight = false;
        setChatAttachSending(false, chatSendButton);
      });
      return;
    }
    if (!visualSelections.length) {
      composerSendInFlight = true;
      var textSendButton = e.target.querySelector(".btn-send");
      if (textSendButton) textSendButton.disabled = true;
      sendComposerMessage(text, text, info, room, recipientIds, mentionNames)
        .catch(function (err) { showAppError(err); })
        .then(function () {
          composerSendInFlight = false;
          if (textSendButton) textSendButton.disabled = false;
          $("composerText").focus({ preventScroll: true });
        });
      return;
    }
    var built = buildAliFallbackManifest(null);
    if (built.errors.length) {
      $("visualFallback").open = true;
      setVisualStatus("لم يُرفع ولم يُرسل شيء: " + built.errors.map(function (error) {
        return error.detail;
      }).join(" "), true);
      return;
    }
    var sendButton = e.target.querySelector(".btn-send");
    composerSendInFlight = true;
    if (sendButton) sendButton.disabled = true;
    setVisualStatus("برفع الصور الأصلية لbucket خاص قبل إرسال الرسالة…");
    var uploaded = [];
    var chain = Promise.resolve();
    visualSelections.forEach(function (item, index) {
      chain = chain.then(function () {
        return store.uploadVisualEvidence(item.file, built.manifest.images[index])
          .then(function (result) {
            uploaded[index] = result;
            if (result.warning) setVisualStatus(result.warning);
          });
      });
    });
    chain.then(function () {
      var refs = uploaded.map(function (result) { return result.ref; });
      var finalBuilt = buildAliFallbackManifest(refs);
      if (finalBuilt.errors.length) {
        throw new Error(finalBuilt.errors.map(function (error) {
          return error.detail;
        }).join(" "));
      }
      var manifest = finalBuilt.manifest;
      var body = text + "\n\n[حزمة بصرية]\n" +
        "visual_manifest_json: " + JSON.stringify(manifest) + "\n" +
        manifest.images.map(function (image) {
          return "filename: " + image.filename +
            " · dimensions: " + image.width + "x" + image.height + "\n" +
            "screenshot_ref: " + image.screenshot_ref + "\n" +
            "visual_sha256: " + image.sha256;
        }).join("\n") +
        "\nالمصدر: Ali fallback بعد 3 فشل Muse موثقة. الصورة يجب أن تصل كمرفق بريد حقيقي لInstinct أو مدخل بصري لGemini؛ النص وحده ليس رؤية، ولا GO بصري بلا تصريح وترديد بصمة كل صورة وvisual_detail محددة داخل النطاق لكل صورة. الوصف العام مرفوض، وحكم الحواف يحتاج إطارًا ظاهرًا وedge_detail، وخارج النطاق NO-GO/غير مكتمل.";
      return sendComposerMessage(
        text, body, info, room, recipientIds, mentionNames);
    }).then(function () {
      var localOnly = uploaded.some(function (result) { return result.localOnly; });
      clearVisualSelections();
      setVisualStatus(localOnly
        ? "اتسجلت الرسالة محليًا بmanifest فقط؛ لا رفع خاص ولا مرفق Instinct مثبت في الوضع المحلي."
        : "اترفعت الصور الأصلية لbucket خاص واتسجلت الرسالة. وصولها لInstinct كمرفق يثبته hook والقبول الحي، لا مجرد الرفع.");
    }).catch(function (err) {
      var cleanup = err && err.createdMessage
        ? Promise.resolve()
        : Promise.all(uploaded.filter(Boolean).map(function (result) {
            return store.deleteVisualEvidence(result.ref).catch(function () {
              return false;
            });
          }));
      return cleanup.then(function () {
        setVisualStatus((err && err.createdMessage
          ? "الرسالة اتسجلت لكن خطوة بعدها فشلت؛ لم أحذف الصور حتى لا تنكسر الحزمة: "
          : "فشل الرفع/الإرسال، فلم تُرسل رسالة تدّعي مرفقًا وبقيت المسودة والصور: ") +
          String((err && err.message) || err), true);
      });
    }).then(function () {
      composerSendInFlight = false;
      if (sendButton) sendButton.disabled = false;
    });
  }

  $("messages").addEventListener("keydown", function (e) {
    if ((e.key === "Enter" || e.key === " ") &&
        e.target.classList && e.target.classList.contains("chat-msg-image")) {
      e.preventDefault();
      openChatImage(e.target.closest("[data-attach-ref]"));
    }
  });
  $("packetFromMessageBtn").addEventListener("click", function () {
    var text = $("composerText").value.trim();
    if (!text) {
      var mine = state.messages.filter(function (m) {
        return m.roomId === state.roomId && m.senderType === "ali";
      });
      text = mine.length ? mine[mine.length - 1].body : "";
    }
    if (!text) {
      $("recipientsPreview").textContent = "اكتب رسالة الأول أو ابعت واحدة، وبعدين ولّد حزمة التسليم منها.";
      return;
    }
    var info = computeRecipients(text);
    var seat = info.recipients[0] || selectableSeats()[0];
    if (seat) showMessagePacket(text, seat);
  });

  $("messages").addEventListener("click", function (e) {
    var retry = e.target.closest("[data-attach-retry]");
    if (retry) {
      var retryFigure = retry.closest("[data-attach-ref]");
      if (retryFigure) {
        delete attachmentSignedCache[retryFigure.getAttribute("data-attach-ref")];
        retryFigure.removeAttribute("data-attach-loaded");
        var retryState = retryFigure.querySelector("[data-attach-state]");
        if (retryState) {
          retryState.hidden = false;
          retryState.classList.remove("is-error");
          retryState.textContent = "بجهز رابط عرض خاص قصير من bucket المقر…";
        }
        retry.hidden = true;
        hydrateMessageAttachments($("messages"));
      }
      return;
    }
    var chatImg = e.target.closest("img.chat-msg-image");
    if (chatImg) {
      openChatImage(chatImg.closest("[data-attach-ref]"));
      return;
    }
    var btn = e.target.closest("[data-packet-msg]");
    if (!btn) return;
    var msg = state.messages.filter(function (m) { return m.id === btn.getAttribute("data-packet-msg"); })[0];
    if (!msg) return;
    var seat = (msg.recipients || []).map(seatById).filter(function (s) { return s && isActiveSeatId(s.id); })[0] || selectableSeats()[0];
    if (seat) showMessagePacket(msg.body, seat);
  });


  document.addEventListener("click", function (e) {
    var viewBtn = e.target.closest(
      "[data-registry-artifact-view], [data-artifact-view], [data-artifact-message]");
    if (!viewBtn) return;
    var registryVersionId =
      viewBtn.getAttribute("data-registry-artifact-view");
    if (registryVersionId) {
      var registryEntry = roomArtifactClassification().all.filter(
        function (entry) {
          return entry.source === "registry" &&
            entry.versionId === registryVersionId;
        })[0];
      if (registryEntry) openRegistryArtifactViewer(registryEntry, viewBtn);
      return;
    }
    var taskId = viewBtn.getAttribute("data-artifact-view");
    if (taskId) {
      openArtifactViewer(taskById(taskId), viewBtn);
      return;
    }
    var messageId = viewBtn.getAttribute("data-artifact-message");
    var message = state.messages.filter(function (m) { return m.id === messageId; })[0];
    var mod = artifactModule();
    var marker = mod && message && mod.parseMarker(message.body);
    if (!message || !marker) return;
    openArtifactViewer({
      id: "", roomId: message.roomId, title: marker.ref,
      artifactRef: marker.ref, artifactVersion: marker.version,
      artifactDigest: marker.digest,
      artifactSubmittedBySeatId: message.senderId,
      artifactSubmittedAt: message.createdAt,
      assignee: message.senderId, resultSummary: "",
      reviewStatus: "not_started"
    }, viewBtn, message);
  });
  $("roomFilesBtn").addEventListener("click", function () {
    openRoomFiles($("roomFilesBtn"));
  });
  $("roomFilesClose").addEventListener("click", closeRoomFiles);
  $("roomFilesAppliedTab").addEventListener("click", function () {
    selectRoomFilesTab("applied", true);
  });
  $("roomFilesAllTab").addEventListener("click", function () {
    selectRoomFilesTab("all", true);
  });
  document.querySelector(".room-files-tabs")
    .addEventListener("keydown", function (e) {
      var tabs = [$("roomFilesAppliedTab"), $("roomFilesAllTab")];
      var current = tabs.indexOf(document.activeElement);
      if (current < 0) return;
      var next = null;
      // RTL: السهم الأيسر يتقدم بصريًا للتبويب التالي، والأيمن يرجع.
      if (e.key === "ArrowLeft") next = (current + 1) % tabs.length;
      else if (e.key === "ArrowRight") {
        next = (current - 1 + tabs.length) % tabs.length;
      } else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = tabs.length - 1;
      if (next == null) return;
      e.preventDefault();
      selectRoomFilesTab(next === 0 ? "applied" : "all", true);
    });
  $("roomFilesDialog").addEventListener("click", function (e) {
    if (e.target.closest("[data-room-files-show-all]")) {
      selectRoomFilesTab("all", true);
      return;
    }
    if (e.target === $("roomFilesDialog")) closeRoomFiles();
  });
  $("roomFilesDialog").addEventListener("close", function () {
    if (roomFilesOpener && roomFilesOpener.focus &&
        !$("artifactDialog").open) {
      roomFilesOpener.focus({ preventScroll: true });
    }
  });
  $("artifactDialogClose").addEventListener("click", closeArtifactViewer);
  $("artifactDialog").addEventListener("click", function (e) {
    if (e.target === $("artifactDialog")) closeArtifactViewer();
  });
  $("artifactDialog").addEventListener("close", function () {
    if (artifactViewerOpener && artifactViewerOpener.focus) {
      artifactViewerOpener.focus({ preventScroll: true });
    }
  });
  $("artifactCopyBtn").addEventListener("click", function () {
    var mod = artifactModule();
    if (!mod || !artifactViewerState) return;
    var copyFullText = artifactViewerState.resolved.available &&
      artifactViewerState.resolved.source !== "registry-attachment";
    var textToCopy = copyFullText
      ? artifactViewerState.resolved.text
      : mod.metadataText(artifactViewerState.task);
    copyText(textToCopy, $("artifactDialogHint"),
      copyFullText
        ? "نُسخ النص الكامل." : "نُسخ المرجع والنسخة والبصمة.");
  });
  $("artifactDownloadBtn").addEventListener("click", downloadArtifactViewer);
  $("artifactReattachBtn").addEventListener("click", prepareArtifactReattach);

  function copyText(text, hintEl, doneText) {
    if (!text) {
      hintEl.classList.remove("is-success");
      hintEl.classList.add("is-error");
      hintEl.textContent = "ولّد الحزمة أولًا.";
      return;
    }
    function done() {
      hintEl.classList.remove("is-error");
      hintEl.classList.add("is-success");
      hintEl.textContent = "✓ " + doneText;
    }
    function failed() {
      hintEl.classList.remove("is-success");
      hintEl.classList.add("is-error");
      hintEl.textContent = "ما قدرتش أنسخ تلقائيًا؛ النص متحدد، انسخه بـ Ctrl+C.";
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, failed);
    } else {
      var copied = false;
      try { copied = document.execCommand("copy"); } catch (err) { copied = false; }
      if (copied) done(); else failed();
    }
  }
  $("cancelMessagePacketBtn").addEventListener("click", closeMessagePacket);
  $("copyMessagePacketBtn").addEventListener("click", function () {
    var ta = $("messagePacketText");
    ta.select();
    copyText(ta.value, $("messagePacketHint"), "نُسخت الحزمة. سلّمها للعضو بطريقته.");
  });

  // ---------- فحص الردود ----------
  $("checkRepliesBtn").addEventListener("click", function () {
    var unmerged = state.responses.filter(function (r) { return !r.mergedToChat; });
    var nowLabel = fmtTime(new Date().toISOString());
    if (!unmerged.length) {
      systemMessage(state.roomId,
        "فحص الردود " + nowLabel + ": لا جديد الآن. السجل الخارجي تاريخي فقط ولا إدخال جديد فيه؛ ردود الفريق النشط تأتي من قنوات المقر.",
        "فحص ردود")
        .then(function () {
          $("lastCheckNote").textContent = "آخر فحص ردود: " + nowLabel + " — لا جديد. الفحص التلقائي الحقيقي يأتي مع الخادم الخلفي لاحقًا.";
          return refresh(true);
        });
      return;
    }
    var chain = Promise.resolve();
    unmerged.forEach(function (r) {
      var seat = seatById(r.seatId);
      var task = taskById(r.taskId);
      chain = chain.then(function () {
        return store.createMessage({
          roomId: r.roomId || state.roomId, senderType: "agent", senderId: r.seatId,
          senderName: seat ? seat.name : r.seatId,
          body: r.body, recipients: [], mentions: [],
          routingStatus: "رد وصل" + (task ? " عن «" + task.title + "»" : "") + " واتدمج بفحص الردود"
        });
      }).then(function () {
        return store.updateResponse(r.id, { mergedToChat: true });
      });
    });
    chain.then(function () {
      return systemMessage(state.roomId,
        "فحص الردود " + nowLabel + ": وصل " + unmerged.length +
        " رد واتدمج في شات غرفته. أي رد تاريخي بانتظار اعتماد Ali في «سجل الردود الخارجية» قبل أي تنفيذ.",
        "فحص ردود");
    }).then(function () {
      $("lastCheckNote").textContent = "آخر فحص ردود: " + nowLabel + " — اتدمج " + unmerged.length + " رد.";
      return refresh(true);
    });
  });

  // ---------- إضافة / تعديل عضو ----------
  var dialog = $("agentDialog");
  function connectionForMethod(method) {
    if (method === "api") return { connection: "waiting", label: "بانتظار التفعيل بمفتاح API على الخادم" };
    if (method === "files") return { connection: "waiting", label: "بانتظار تفعيل جسر الملفات" };
    if (method === "email") return { connection: "waiting", label: "بريد — بانتظار التفعيل" };
    if (method === "chat") return { connection: "waiting", label: "بانتظار التفعيل" };
    return { connection: "waiting", label: "طريقة غير نشطة — عدّل بطاقة العضو النشط" };
  }
  function openAgentDialog(seat) {
    if (!seat || !isActiveSeatId(seat.id)) {
      showAppError(new Error(
        "إضافة عضو أو تعديل عضو خارج الفريق النشط مقفولة بقرار إداري؛ الفريق خمسة فقط."));
      return;
    }
    $("agentDialogTitle").textContent = "تعديل " + seat.name;
    $("agentSaveBtn").textContent = "حفظ التعديل";
    $("agentId").value = seat ? seat.id : "";
    $("agentName").value = seat ? seat.name : "";
    $("agentHandle").value = seat ? (seat.handle || "") : "";
    $("agentRole").value = seat ? seat.role : "";
    $("agentDepartment").value = seat ? (seat.department || "") : "";
    var methodSelect = $("agentMethod");
    var legacyOption = methodSelect.querySelector(
      'option[data-legacy-method="true"]');
    if (legacyOption) legacyOption.remove();
    if (["api", "email", "files", "chat"].indexOf(seat.method) === -1) {
      var option = document.createElement("option");
      option.value = "";
      option.disabled = true;
      option.selected = true;
      option.setAttribute("data-legacy-method", "true");
      option.textContent =
        "طريقة تاريخية غير نشطة (" + (seat.method || "غير معروفة") +
        ") — اختر طريقة نشطة قبل الحفظ";
      methodSelect.insertBefore(option, methodSelect.firstChild);
      methodSelect.value = "";
    } else {
      methodSelect.value = seat.method;
    }
    $("agentContact").value = seat ? (seat.contact || "") : "";
    $("agentColor").value = seat ? seat.color : "#8b5cf6";
    $("agentEnabled").checked = seat ? !!seat.enabled : true;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  }
  function closeAgentDialog() {
    if (typeof dialog.close === "function") dialog.close();
    else dialog.removeAttribute("open");
  }
  if ($("addAgentBtn")) {
    $("addAgentBtn").hidden = true;
    $("addAgentBtn").disabled = true;
  }
  // قائمة «المزيد» في الهيدر: أفعال ثانوية فقط، وتقفل بعد اختيار أي فعل
  // حتى لا تغطي الشات؛ الاختصارات نفسها لا تتغير.
  var topMore = document.querySelector(".top-more");
  if (topMore) {
    topMore.addEventListener("click", function (e) {
      if (e.target.closest(".top-more-menu button")) topMore.removeAttribute("open");
    });
    document.addEventListener("click", function (e) {
      if (topMore.hasAttribute("open") && !topMore.contains(e.target)) {
        topMore.removeAttribute("open");
      }
    });
  }
  $("agentCancelBtn").addEventListener("click", closeAgentDialog);
  $("seatsGrid").addEventListener("click", function (e) {
    var btn = e.target.closest("[data-edit-agent]");
    if (!btn) return;
    openAgentDialog(seatById(btn.getAttribute("data-edit-agent")));
  });
  $("agentForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var id = $("agentId").value;
    var name = $("agentName").value.trim();
    if (!name) return;
    var handle = $("agentHandle").value.trim().replace(/^@+/, "").replace(/\s+/g, "");
    if (!handle) handle = name.replace(/\s+/g, "");
    if (!/^[^\s@،,.!?؟:;()[\]{}"']+$/.test(handle)) {
      $("agentHandle").setCustomValidity("المنشن كلمة واحدة بلا مسافات أو @، مثل instinct1");
      $("agentHandle").reportValidity();
      return;
    }
    $("agentHandle").setCustomValidity("");
    var duplicate = state.seats.filter(function (s) {
      return s.id !== id && String(s.handle || "").toLowerCase() === handle.toLowerCase();
    })[0];
    if (duplicate) {
      $("agentHandle").setCustomValidity("المنشن @" + handle + " مستخدم بالفعل عند " + duplicate.name + ". اختر منشنًا مختلفًا حتى لا تختلط الردود.");
      $("agentHandle").reportValidity();
      return;
    }
    var method = $("agentMethod").value;
    if (["api", "email", "files", "chat"].indexOf(method) === -1) {
      $("agentMethod").setCustomValidity(
        "اختر طريقة توصيل نشطة؛ الطريقة التاريخية لا تُحفظ ولا تتحول صامتًا.");
      $("agentMethod").reportValidity();
      return;
    }
    $("agentMethod").setCustomValidity("");
    var data = {
      name: name,
      handle: handle,
      role: $("agentRole").value.trim() || "عضو في فريق AI",
      department: $("agentDepartment").value.trim(),
      method: method,
      contact: $("agentContact").value.trim(),
      color: $("agentColor").value,
      enabled: $("agentEnabled").checked
    };
    var existing = id ? seatById(id) : null;
    if (!existing || !isActiveSeatId(existing.id) ||
        RETIRED_MENTION_KEYS.indexOf(normalizeMention(name)) !== -1 ||
        RETIRED_MENTION_KEYS.indexOf(normalizeMention(handle)) !== -1) {
      showAppError(new Error(
        "إضافة/إعادة عضو خارج الفريق النشط مقفولة بقرار إداري؛ لم يُحفظ شيء."));
      return;
    }
    var action;
    if (existing) {
      // تعديل الطريقة يغيّر حالة التوصيل فقط إن لم يكن متصلًا فعليًا
      if (existing.connection !== "connected" && existing.method !== method) {
        var c = connectionForMethod(method);
        data.connection = c.connection;
        data.connectionLabel = c.label;
      }
      action = store.updateSeat(id, data).then(function () {
        return store.logActivity("Ali", "تعديل عضو", "عدّل بطاقة " + name + " (الطريقة: " + (METHODS[method] || method) + ").", state.roomId);
      });
    }
    action.then(function () {
      closeAgentDialog();
      return refresh(false);
    });
  });

  // ---------- أحداث جلسات النقاش ----------
  var discussionDialog = $("discussionDialog");
  function discussionRoleOptions(selected) {
    return '<option value="">— بلا دور خاص —</option>' + selectableSeats().map(function (s) {
      return '<option value="' + esc(s.id) + '"' + (s.id === selected ? " selected" : "") + ">" +
        esc(seatLabel(s)) + "</option>";
    }).join("");
  }
  function openDiscussionDialog() {
    $("discParticipants").innerHTML = selectableSeats().map(function (s) {
      return '<label class="check-label disc-check"><input type="checkbox" name="participant" value="' +
        esc(s.id) + '" checked> <span><b>' + seatLabelHtml(s) + '</b> <span class="hint">' +
        esc(s.role) + ' · ' + esc(s.connectionLabel) + '</span></span></label>';
    }).join("");
    $("discRedTeam").innerHTML = discussionRoleOptions("instinct-2");
    $("discFactChecker").innerHTML = discussionRoleOptions("gemini");
    $("discFormError").hidden = true;
    if (typeof discussionDialog.showModal === "function") discussionDialog.showModal();
    else discussionDialog.setAttribute("open", "");
  }
  function closeDiscussionDialog() {
    if (typeof discussionDialog.close === "function") discussionDialog.close();
    else discussionDialog.removeAttribute("open");
  }
  $("addDiscussionBtn").addEventListener("click", function (e) {
    e.preventDefault(); e.stopPropagation(); openDiscussionDialog();
  });


  // ---------- بحث عربي Ctrl+K ----------
  // بحث من جهة العميل داخل جلسة Ali المسجلة: أحدث 2000 رسالة من كل
  // الغرف عبر نفس مسار Supabase/RLS، وتطبيع عربي في search.js.
  // لا تغيير قاعدة بيانات ولا صلاحيات جديدة. الحد معلن في الحوار،
  // والأقدم من أحدث 2000 رسالة خارج البحث بصراحة.
  function isHiddenInternalMessage(m) {
    if (m.senderType !== "system") return false;
    if (m.routingStatus === "حالة التوجيه" &&
        /^(اتسجلت رسالتك|رسالتك اتسجلت)/.test(m.body || "")) return true;
    if (m.routingStatus === "طلب ملخص جلسة" ||
        /^\[طلب ملخص جلسة أعضاء\]/.test(m.body || "")) return true;
    return false;
  }
  function populateSearchFilters() {
    var roomSel = $("searchRoomFilter");
    var senderSel = $("searchSenderFilter");
    var roomVal = roomSel.value || "all";
    var senderVal = senderSel.value || "all";
    roomSel.innerHTML = '<option value="all">كل الغرف</option>' + state.projects.map(function (p) {
      return '<option value="' + esc(p.id) + '">' + esc(p.name) + "</option>";
    }).join("");
    senderSel.innerHTML = '<option value="all">كل المرسلين</option>' +
      '<option value="ali">Ali</option><option value="system">النظام</option>' +
      activeSeats().map(function (seat) {
        return '<option value="' + esc(seat.id) + '">' + esc(seat.name) + "</option>";
      }).join("");
    roomSel.value = roomById(roomVal) ? roomVal : "all";
    senderSel.value = (senderVal === "all" || senderVal === "ali" ||
      senderVal === "system" || isActiveSeatId(senderVal)) ? senderVal : "all";
  }
  function searchScopeText() {
    if (!searchCorpus) return "بنبحث في أحدث " + SEARCH_LIMIT + " رسالة من كل الغرف.";
    if (searchCorpus.length >= SEARCH_LIMIT) {
      return "البحث داخل أحدث " + SEARCH_LIMIT + " رسالة من كل الغرف؛ " +
        "الأقدم من كده مش داخل البحث ده.";
    }
    return "البحث داخل " + searchCorpus.length + " رسالة متاحة لجلستك من كل الغرف " +
      "(الحد الأقصى " + SEARCH_LIMIT + ").";
  }
  function loadSearchCorpus(force) {
    var fresh = searchCorpus && (Date.now() - searchLoadedAt < 60000);
    if (fresh && !force) return Promise.resolve(searchCorpus);
    if (searchLoadPromise) return searchLoadPromise;
    var fetchMessages = typeof store.listSearchMessages === "function"
      ? store.listSearchMessages(SEARCH_LIMIT)
      : Promise.resolve(state.messages.slice());
    searchLoadPromise = fetchMessages.then(function (rows) {
      // رسائل حية أحدث من الجلب لا تضيع من البحث.
      var byId = {};
      (rows || []).forEach(function (m) { byId[m.id] = m; });
      state.messages.forEach(function (m) { byId[m.id] = m; });
      searchCorpus = Object.keys(byId).map(function (id) { return byId[id]; })
        .filter(function (m) { return !isHiddenInternalMessage(m); })
        .sort(function (a, b) {
          return String(b.createdAt).localeCompare(String(a.createdAt));
        }).slice(0, SEARCH_LIMIT);
      searchLoadedAt = Date.now();
      searchLoadPromise = null;
      return searchCorpus;
    }).catch(function (err) {
      searchLoadPromise = null;
      throw err;
    });
    return searchLoadPromise;
  }
  function searchDateFrom() {
    var v = $("searchDateFilter").value;
    if (v === "all") return null;
    var now = new Date();
    if (v === "today") {
      now.setHours(0, 0, 0, 0);
      return now.getTime();
    }
    var days = Number(v);
    return isNaN(days) ? null : Date.now() - days * 24 * 60 * 60 * 1000;
  }
  function snippetHtml(snippet) {
    var html = snippet.truncatedStart ? "… " : "";
    html += snippet.segments.map(function (seg) {
      return seg.match ? "<mark>" + esc(seg.text) + "</mark>" : esc(seg.text);
    }).join("");
    if (snippet.truncatedEnd) html += " …";
    return html;
  }
  function runSearch() {
    var status = $("searchStatus");
    var box = $("searchResults");
    var query = $("searchInput").value.trim();
    $("searchScopeNote").textContent = searchScopeText() +
      " التطبيع العربي شغال: «زراعه» تلاقي «زراعة» والأرقام المشرقية زي الغربية.";
    if (!query) {
      status.textContent = searchCorpus
        ? "اكتب كلمة أو عبارة، والبحث هيشتغل وانت بتكتب."
        : "جارٍ تحميل الرسائل للبحث…";
      box.innerHTML = "";
      return;
    }
    if (!searchCorpus) {
      status.textContent = "جارٍ تحميل أحدث الرسائل للبحث…";
      box.innerHTML = '<p class="search-empty">لحظة واحدة…</p>';
      return;
    }
    if (!window.HQSearch) {
      status.textContent = "وحدة البحث ما اتحملتش. حدّث الصفحة وحاول تاني.";
      box.innerHTML = "";
      return;
    }
    // رسائل وصلت لحظيًا بعد جلب جسم البحث تدخل البحث فورًا.
    var corpusById = {};
    searchCorpus.forEach(function (m) { corpusById[m.id] = m; });
    state.messages.forEach(function (m) {
      if (!isHiddenInternalMessage(m)) corpusById[m.id] = m;
    });
    searchCorpus = Object.keys(corpusById).map(function (id) { return corpusById[id]; })
      .sort(function (a, b) {
        return String(b.createdAt).localeCompare(String(a.createdAt));
      }).slice(0, SEARCH_LIMIT);
    var hits = window.HQSearch.searchMessages(searchCorpus, query, {
      roomId: $("searchRoomFilter").value,
      senderId: $("searchSenderFilter").value,
      from: searchDateFrom()
    }, { maxResults: 100 });
    if (!hits.length) {
      status.textContent = "مفيش نتائج لـ«" + query + "» ضمن النطاق والفلاتر دي. " +
        "جرّب كلمة أقصر أو وسّع الفلاتر.";
      box.innerHTML = '<p class="search-empty">لا نتائج. البحث جزئي بعد التطبيع، فكلمة أقصر غالبًا تلاقي أكتر.</p>';
      return;
    }
    status.textContent = hits.length + (hits.length >= 100 ? "+ نتيجة (أول ١٠٠ بس)" : " نتيجة") +
      " — العبارة الكاملة أولًا، ثم عدد الكلمات، ثم الأحدث. دوس نتيجة تروح لرسالتها.";
    box.innerHTML = hits.map(function (hit) {
      var m = hit.message;
      var room = roomById(m.roomId);
      return '<button type="button" class="search-result" data-search-msg="' + esc(m.id) +
        '" data-search-room="' + esc(m.roomId) + '">' +
        '<span class="search-result-meta"><b>' + esc(room ? room.name : m.roomId) + "</b> · " +
        esc(m.senderName || m.senderId) + " · " + esc(fmtDate(m.createdAt)) +
        (hit.totalTokens > 1
          ? ' <span class="search-match-note">' +
            (hit.phraseHit ? "عبارة كاملة" : hit.matchedTokens + " من " + hit.totalTokens + " كلمات") +
            "</span>"
          : "") +
        "</span>" +
        '<span class="search-result-snippet">' + snippetHtml(hit.snippet) + "</span>" +
        "</button>";
    }).join("");
  }
  function openSearchDialog() {
    var dlg = $("searchDialog");
    if (!dlg) return;
    populateSearchFilters();
    if (typeof dlg.showModal === "function" && !dlg.open) dlg.showModal();
    else dlg.setAttribute("open", "");
    $("searchRetryBtn").hidden = true;
    runSearch();
    window.setTimeout(function () {
      var input = $("searchInput");
      input.focus();
      input.select();
    }, 30);
    loadSearchCorpus(false).then(function () {
      if (dlg.open) runSearch();
    }).catch(function (err) {
      if (!dlg.open) return;
      $("searchStatus").textContent = "تعذر تحميل الرسائل للبحث: " +
        String((err && err.message) || err) + ". جلستك وRLS زي ما هما، جرّب تاني.";
      $("searchResults").innerHTML = '<p class="search-empty">البحث واقف على تحميل الرسائل. دوس «حاول تاني».</p>';
      $("searchRetryBtn").hidden = false;
    });
  }
  function closeSearchDialog() {
    var dlg = $("searchDialog");
    if (dlg && dlg.open && typeof dlg.close === "function") dlg.close();
    else if (dlg) dlg.removeAttribute("open");
  }
  function jumpToSearchResult(messageId, roomId) {
    var message = null;
    (searchCorpus || []).concat(state.messages).forEach(function (m) {
      if (!message && m.id === messageId) message = m;
    });
    if (!message || !roomById(roomId)) {
      $("searchStatus").textContent = "الرسالة أو غرفتها مش موجودة في البيانات الحالية. حدّث الصفحة وحاول تاني.";
      return;
    }
    // رسالة أقدم من أحدث 500 محملة في الشات تدخل الحالة مؤقتًا حتى
    // تُعرض وتُبرز في غرفتها؛ تحديث كامل لاحق يرجع لحد التحميل العادي.
    if (!state.messages.some(function (m) { return m.id === messageId; })) {
      state.messages.push(message);
      state.messages.sort(function (a, b) {
        return String(a.createdAt).localeCompare(String(b.createdAt)) ||
          String(a.id).localeCompare(String(b.id));
      });
    }
    state.roomId = roomId;
    state.taskRoomFilter = roomId;
    $("messagePacketBox").hidden = true;
    searchHighlightId = messageId;
    closeSearchDialog();
    renderAll(false);
    window.requestAnimationFrame(function () {
      var target = null;
      document.querySelectorAll("#messages [data-message-id]").forEach(function (el) {
        if (el.getAttribute("data-message-id") === messageId) target = el;
      });
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        target.setAttribute("tabindex", "-1");
        target.focus({ preventScroll: true });
      }
      if (searchHighlightTimer) window.clearTimeout(searchHighlightTimer);
      searchHighlightTimer = window.setTimeout(function () {
        searchHighlightId = "";
        document.querySelectorAll("#messages .is-search-hit").forEach(function (el) {
          el.classList.remove("is-search-hit");
        });
      }, 5000);
    });
  }
  $("searchBtn").addEventListener("click", openSearchDialog);
  $("searchCloseBtn").addEventListener("click", closeSearchDialog);
  $("searchRetryBtn").addEventListener("click", function () {
    $("searchRetryBtn").hidden = true;
    searchCorpus = null;
    openSearchDialog();
  });
  $("searchInput").addEventListener("input", function () {
    if (searchDebounce) window.clearTimeout(searchDebounce);
    searchDebounce = window.setTimeout(runSearch, 120);
  });
  ["searchRoomFilter", "searchSenderFilter", "searchDateFilter"].forEach(function (id) {
    $(id).addEventListener("change", runSearch);
  });
  $("searchResults").addEventListener("click", function (e) {
    var btn = e.target.closest("[data-search-msg]");
    if (!btn) return;
    jumpToSearchResult(btn.getAttribute("data-search-msg"),
      btn.getAttribute("data-search-room"));
  });
  $("searchDialog").addEventListener("keydown", function (e) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    var results = Array.prototype.slice.call(
      document.querySelectorAll("#searchResults .search-result"));
    if (!results.length) return;
    var at = results.indexOf(document.activeElement);
    e.preventDefault();
    if (e.key === "ArrowDown") {
      (results[at + 1] || results[0]).focus();
    } else if (at <= 0) {
      $("searchInput").focus();
    } else {
      results[at - 1].focus();
    }
  });

  // ---------- اختصارات لوحة المفاتيح والدرج ----------
  function closeSupportDrawer(returnFocus) {
    var closingTab = state.tab;
    state.tab = null;
    document.querySelectorAll(".support-tabs [data-tab]").forEach(function (b) {
      b.setAttribute("aria-selected", "false");
    });
    ["team", "tasks", "memory", "responses", "log"].forEach(function (name) {
      $("tab-" + name).hidden = true;
    });
    if (returnFocus && closingTab) {
      var opener = document.querySelector('.support-tabs [data-tab="' + closingTab + '"]');
      if (opener) opener.focus({ preventScroll: true });
    }
  }
  function setSidebarCollapsed(collapsed) {
    document.body.classList.toggle("sidebar-collapsed", collapsed);
    $("sidebarToggleBtn").setAttribute("aria-expanded", collapsed ? "false" : "true");
    try { localStorage.setItem("hq-sidebar-collapsed", collapsed ? "1" : "0"); } catch (err) {}
  }
  try {
    if (localStorage.getItem("hq-sidebar-collapsed") === "1") setSidebarCollapsed(true);
  } catch (err) {}
  $("sidebarToggleBtn").addEventListener("click", function () {
    setSidebarCollapsed(!document.body.classList.contains("sidebar-collapsed"));
  });

  // ---------- تكبير الشات على الهاتف v23 ----------
  // حالة عرض محلية فقط: لا بيانات ولا غرفة ولا مسودة تتغير. نحفظ
  // موضع الرسائل قبل تبديل class ونعيده بعد إعادة التخطيط؛ لو كان
  // المستخدم قرب الأسفل نبقيه عند الأسفل.
  function resizeComposerText() {
    var input = $("composerText");
    if (!input) return;
    if (!window.matchMedia("(max-width:640px)").matches) {
      input.style.height = "";
      return;
    }
    var minHeight = document.body.classList.contains("chat-expanded") ? 40 : 44;
    input.style.height = "auto";
    input.style.height = Math.max(minHeight, Math.min(96, input.scrollHeight)) + "px";
  }
  function setChatExpanded(expanded, restoreScroll) {
    var box = $("messages");
    var previousTop = box ? box.scrollTop : 0;
    var nearBottom = box
      ? box.scrollHeight - box.scrollTop - box.clientHeight < 140
      : false;
    document.body.classList.toggle("chat-expanded", !!expanded);
    var btn = $("chatExpandBtn");
    if (btn) {
      btn.setAttribute("aria-pressed", expanded ? "true" : "false");
      btn.setAttribute("aria-label", expanded ? "تصغير الشات وإظهار الأشرطة" : "تكبير الشات");
      btn.title = expanded ? "تصغير الشات وإظهار الأشرطة العلوية" : "تكبير الشات وإخفاء الأشرطة العلوية";
      var icon = btn.querySelector("span[aria-hidden]");
      if (icon) icon.textContent = expanded ? "⤢" : "⛶";
    }
    try { sessionStorage.setItem("hq-chat-expanded", expanded ? "1" : "0"); } catch (err) {}
    resizeComposerText();
    if (restoreScroll && box) {
      window.requestAnimationFrame(function () {
        box.scrollTop = nearBottom ? box.scrollHeight : previousTop;
      });
    }
  }
  try {
    if (sessionStorage.getItem("hq-chat-expanded") === "1") {
      setChatExpanded(true, false);
    }
  } catch (err) {}
  $("chatExpandBtn").addEventListener("click", function () {
    setChatExpanded(!document.body.classList.contains("chat-expanded"), true);
  });
  window.addEventListener("resize", resizeComposerText);
  resizeComposerText();
  $("stopAgentsBtn").addEventListener("click", function () {
    store.stopAgentSessions(state.roomId).then(function (count) {
      $("recipientsPreview").textContent = count
        ? "وقفت محادثة الأعضاء الجارية، وهتخلص من غير ملخص تلقائي. التقرير من زرار طلب التقرير وقت ما تحب."
        : "مفيش محادثة أعضاء شغالة في الغرفة دي دلوقتي.";
    }).catch(function (err) {
      $("recipientsPreview").textContent = "تعذر الإيقاف: " + String((err && err.message) || err);
    });
  });
  $("shortcutsBtn").addEventListener("click", function () {
    var dlg = $("shortcutsDialog");
    if (dlg && typeof dlg.showModal === "function" && !dlg.open) dlg.showModal();
  });
  $("shortcutsCloseBtn").addEventListener("click", function () {
    var dlg = $("shortcutsDialog");
    if (dlg && dlg.open) dlg.close();
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && closeMessagePacket()) {
      e.preventDefault();
    } else if ((e.ctrlKey || e.metaKey) && e.key === "/") {
      e.preventDefault(); $("shortcutsBtn").click();
    } else if ((e.ctrlKey || e.metaKey) && (e.key === "b" || e.key === "B")) {
      e.preventDefault(); $("sidebarToggleBtn").click();
    } else if ((e.ctrlKey || e.metaKey) && (e.key === "k" || e.key === "K" || e.code === "KeyK")) {
      e.preventDefault(); openSearchDialog();
    } else if (e.altKey && (e.key === "c" || e.key === "C" || e.code === "KeyC")) {
      e.preventDefault(); $("composerText").focus();
    } else if (e.altKey && (e.key === "t" || e.key === "T")) {
      e.preventDefault(); $("reportBtn").click();
    } else if (e.altKey && /^[1-9]$/.test(e.key)) {
      var btns = document.querySelectorAll("#roomsList [data-room]");
      var target = btns[Number(e.key) - 1];
      if (target) { e.preventDefault(); target.click(); }
    } else if (e.key === "Escape" && state.tab) {
      e.preventDefault();
      closeSupportDrawer(true);
    }
  });
  $("discCancelBtn").addEventListener("click", closeDiscussionDialog);
  $("discussionForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var title = $("discTitle").value.trim();
    var question = $("discQuestion").value.trim();
    var participantIds = Array.prototype.slice.call(
      e.target.querySelectorAll('input[name="participant"]:checked')
    ).map(function (input) { return input.value; });
    var redTeamSeatId = $("discRedTeam").value;
    var factCheckerSeatId = $("discFactChecker").value;
    participantIds = participantIds.filter(isActiveSeatId);
    if (!isActiveSeatId(redTeamSeatId)) redTeamSeatId = "";
    if (!isActiveSeatId(factCheckerSeatId)) factCheckerSeatId = "";
    [redTeamSeatId, factCheckerSeatId].forEach(function (seatId) {
      if (seatId && participantIds.indexOf(seatId) === -1) participantIds.push(seatId);
    });
    if (!title || !question || participantIds.length < 2) {
      var err = $("discFormError");
      err.textContent = "اكتب عنوانًا وسؤالًا، واختار مشاركين اثنين على الأقل حتى يكون في نقد متبادل حقيقي.";
      err.hidden = false;
      return;
    }
    var room = currentRoom();
    store.createDiscussion({
      roomId: state.roomId, title: title, question: question,
      goal: $("discGoal").value.trim(),
      constraints: $("discConstraints").value.trim(),
      criteria: $("discCriteria").value.trim(),
      participantIds: participantIds,
      redTeamSeatId: redTeamSeatId, factCheckerSeatId: factCheckerSeatId,
      roundsTotal: 4, currentRound: 1, status: "active",
      skipped: [], synthesis: "", decision: "", decisionNote: ""
    }).then(function (session) {
      var names = participantIds.map(function (id) {
        var s = seatById(id); return s ? seatLabel(s) : id;
      }).join("، ");
      return systemMessage(state.roomId,
        "بدأت جلسة نقاش ونقد متبادل: «" + title + "» في غرفة «" + (room ? room.name : state.roomId) +
        "». المشاركون: " + names + ". الجولة ١ اقتراحات مستقلة: حزمة كل عضو لا تحتوي اقتراحات غيره. " +
        "لا أحد رادًّا تلقائيًا؛ كل حزمة تُسلَّم بطريقة عضوها وكل رد يُسجَّل باسمه، والقرار الأخير عند Ali.",
        "جلسة نقاش · الجولة ١").then(function () { return session; });
    }).then(function (session) {
      return store.logActivity("Ali", "بدء جلسة نقاش",
        "بدأ «" + title + "» بمشاركة " + participantIds.length +
        " أعضاء، ٤ جولات: استقلال ثم نقد ثم تعديل ثم تركيب واعتماد.", state.roomId);
    }).then(function () {
      e.target.reset();
      closeDiscussionDialog();
      return refresh(false);
    }).then(function () {
      var card = document.querySelector("[data-discussion]");
      if (card) card.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });

  function advanceDiscussion(session, skipMissing) {
    if (!session || session.status !== "active" || (session.currentRound || 1) > 3) {
      return Promise.resolve(false);
    }
    var round = session.currentRound || 1;
    var missing = missingInRound(session, round);
    if (missing.length && !skipMissing) return Promise.resolve(false);
    var skipped = (session.skipped || []).slice();
    var missingNames = "";
    if (missing.length && skipMissing) {
      skipped = skipped.filter(function (x) { return x.round !== round; });
      skipped.push({ round: round, seatIds: missing.slice(), confirmedBy: "Ali", at: new Date().toISOString() });
      missingNames = missing.map(function (id) {
        var seat = seatById(id); return seat ? seatLabel(seat) : id;
      }).join("، ");
    }
    var nextRound = Math.min(4, round + 1);
    // تحديث الجلسة أولًا: لو أُلغيت في تاب آخر يرفض الحارس هنا، فلا
    // رسالة نظام ولا نشاط ولا تنبيه يخرج باسم جولة لم تُفتح فعلًا.
    return store.updateDiscussion(session.id, {
      currentRound: nextRound,
      status: nextRound === 4 ? "synthesis" : "active",
      skipped: skipped
    }).then(function () {
      var chain = Promise.resolve();
      if (missing.length && skipMissing) {
        chain = chain.then(function () {
          return store.logActivity("Ali", "تخطي متأخرين في جلسة نقاش",
            "أكد Ali صراحة تخطي " + missingNames + " في الجولة " + round +
            " من جلسة «" + session.title + "» والانتقال للجولة التالية، دون نسبة رأي لهم.", session.roomId);
        }).then(function () {
          return systemMessage(session.roomId,
            "تخطى Ali صراحة في الجولة " + round + " من جلسة «" + session.title + "»: " + missingNames +
            ". لا رأي منسوبًا لهم في التركيب.", "جلسة نقاش · تخطي مؤكد");
        });
      }
      return chain;
    }).then(function () {
      return systemMessage(session.roomId,
        "انتقلت جلسة «" + session.title + "» إلى الجولة " + nextRound + ": " +
        ROUND_META[nextRound].name + ". " + ROUND_META[nextRound].desc,
        "جلسة نقاش · الجولة " + nextRound);
    }).then(function () {
      return store.logActivity("Muse", "تقدم جلسة نقاش",
        "«" + session.title + "» انتقلت من الجولة " + round + " إلى الجولة " + nextRound +
        " (" + ROUND_META[nextRound].name + ").", session.roomId);
    }).then(function () { return refresh(false); }).then(function () { return true; });
  }

  $("discussionsList").addEventListener("submit", function (e) {
    var form = e.target.closest("[data-disc-reply-form]");
    if (!form) return;
    e.preventDefault();
    var card = form.closest("[data-discussion]");
    var session = discussionById(card.getAttribute("data-discussion"));
    if (!session || session.status !== "active" || session.currentRound > 3) return;
    var fd = new FormData(form);
    var seatId = String(fd.get("seat") || "");
    var body = String(fd.get("body") || "").trim();
    var seat = seatById(seatId);
    if (!seat || !isActiveSeatId(seatId) || !body || (session.participantIds || []).indexOf(seatId) === -1) return;
    var round = session.currentRound || 1;
    store.createDiscussionReply({
      sessionId: session.id, roomId: session.roomId, round: round, seatId: seatId, body: body
    }).then(function () {
      return systemMessage(session.roomId,
        "سُجل رد " + seatLabel(seat) + " في الجولة " + round + " (" + ROUND_META[round].name +
        ") من جلسة «" + session.title + "» وظهر في خيطها. طريقة توصيله: " + seat.connectionLabel + ".",
        "جلسة نقاش · رد مسجل");
    }).then(function () {
      return store.logActivity(seat.name, "رد في جلسة نقاش",
        "رد في الجولة " + round + " من «" + session.title + "» وسُجل باسمه ومنشنه.", session.roomId);
    }).then(function () { return refresh(false); }).catch(function (err) {
      var raw = String((err && err.message) || err || "");
      window.alert(raw.indexOf("discussion_cancelled") !== -1
        ? "ما اتسجلش الرد: الجلسة ملغاة، والردود السابقة بس هي المحفوظة."
        : "ما اتسجلش الرد: " + raw);
      return refresh(false);
    });
  });

  $("discussionsList").addEventListener("click", function (e) {
    var btn = e.target.closest("[data-disc-act]");
    if (!btn || btn.disabled) return;
    var card = btn.closest("[data-discussion]");
    var session = discussionById(card.getAttribute("data-discussion"));
    if (!session) return;
    var act = btn.getAttribute("data-disc-act");
    var packetBox = card.querySelector("[data-disc-packet]");
    var hint = card.querySelector("[data-disc-hint]");

    if (act === "cancel-session") {
      if (!discussionCanCancel(session)) return;
      if (!window.confirm("إلغاء جلسة «" + session.title + "»؟\n" +
          "ستتوقف الجولات القادمة، ولن تُقبل ردود أو حزم جديدة لها.\n" +
          "الردود الموجودة ستبقى محفوظة للقراءة، ولن يُنسب رد لمن لم يرد.\n" +
          "لا يمكن استئناف الجلسة بعد الإلغاء.")) return;
      var cancelError = card.querySelector("[data-disc-cancel-error]");
      btn.disabled = true;
      btn.textContent = "جارٍ إلغاء الجلسة…";
      if (cancelError) { cancelError.hidden = true; cancelError.textContent = ""; }
      store.cancelDiscussion(session.id).then(function (cancelled) {
        // لا نعرض «ملغاة» إلا بالصف الراجع من الحفظ نفسه.
        state.discussions = (state.discussions || []).map(function (d) {
          return d.id === cancelled.id ? cancelled : d;
        });
        renderDiscussions();
        return store.logActivity("Ali", "إلغاء جلسة نقاش",
          "ألغى Ali جلسة «" + session.title + "» عند الجولة " + (session.currentRound || 1) +
          ". توقفت الجولات القادمة وبقيت الردود السابقة محفوظة، دون نسبة رأي لمن لم يرد.",
          session.roomId).then(function () {
            return systemMessage(session.roomId,
              "ألغى Ali جلسة النقاش «" + session.title + "». توقفت الجولات القادمة، " +
              "والردود الموجودة محفوظة في خيطها للقراءة، ولا رأي منسوب لمن لم يرد.",
              "جلسة نقاش · ملغاة");
          }).catch(function () {
            // الإلغاء نفسه محفوظ ومؤكد من الصف الراجع؛ فشل سطر النشاط
            // أو رسالة النظام لا يحوّله لفشل ولا يعيد فتح الجلسة.
          });
      }).then(function () { return refresh(false); }).catch(function (err) {
        var raw = String((err && (err.message || err.details || err.hint)) || err || "");
        btn.disabled = false;
        btn.textContent = "إلغاء الجلسة";
        if (cancelError) {
          cancelError.textContent =
            /cancel_hq_discussion_session|PGRST202|schema cache|does not exist/i.test(raw)
              ? "ما اتلغتش الجلسة: ترحيل إلغاء النقاش لسه ما اتطبقش في Supabase، والحالة زي ما هي."
              : raw.indexOf("discussion_not_cancellable") !== -1
                ? "ما اتلغتش الجلسة: حالتها منتهية أصلًا، والحالة زي ما هي."
                : "ما اتلغتش الجلسة: " + raw + " — الحالة زي ما هي.";
          cancelError.hidden = false;
        }
      });
      return;
    }
    if (session.status === "cancelled") return;

    if (act === "packet") {
      if (session.status !== "active" || (session.currentRound || 1) > 3) return;
      var select = card.querySelector("[data-disc-packet-seat]");
      var seat = seatById(select ? select.value : "");
      if (!seat || !isActiveSeatId(seat.id) || !packetBox) return;
      packetBox.value = buildDiscussionPacket(session, seat);
      if (hint) hint.textContent = "حزمة الجولة " + session.currentRound + " جاهزة لـ " + seatLabel(seat) +
        " بطريقته: " + methodLabel(seat) + " (" + seat.connectionLabel + "). لم تُرسل تلقائيًا.";
      packetBox.focus(); packetBox.select();
      return;
    }
    if (act === "synthesis-packet") {
      if (session.status !== "synthesis" && session.status !== "changes_requested") return;
      var muse = seatById("muse") || seatById((session.participantIds || [])[0]);
      if (!muse || !packetBox) return;
      packetBox.value = buildDiscussionPacket(session, muse);
      if (hint) hint.textContent = "حزمة تركيب الجولة ٤ جاهزة لـ Muse الرئيس، وتجمع الجولات الثلاث والرأي المخالف.";
      packetBox.focus(); packetBox.select();
      return;
    }
    if (act === "copy-packet") {
      if (!packetBox || !packetBox.value) {
        if (hint) hint.textContent = "ولّد الحزمة أولًا.";
        return;
      }
      packetBox.select();
      copyText(packetBox.value, hint, "نُسخت الحزمة. سلّمها للعضو بطريقته، ورده الصقه في خيط الجلسة باسمه.");
      return;
    }
    if (act === "advance") {
      advanceDiscussion(session, false).catch(function (err) {
        var raw = String((err && err.message) || err || "");
        window.alert(raw.indexOf("discussion_cancelled") !== -1
          ? "ما اتفتحتش جولة جديدة: الجلسة ملغاة."
          : "ما اتفتحتش الجولة التالية: " + raw);
        return refresh(false);
      });
      return;
    }
    if (act === "skip-advance") {
      var missing = missingInRound(session, session.currentRound || 1);
      var names = missing.map(function (id) {
        var s = seatById(id); return s ? seatLabel(s) : id;
      }).join("، ");
      if (!window.confirm("تأكيد Ali: تخطي المتأخرين في الجولة " + session.currentRound +
          " (" + names + ") والانتقال للجولة التالية؟ سيُسجل التخطي في النشاط ولن يُنسب لهم رأي.")) return;
      advanceDiscussion(session, true).catch(function (err) {
        var raw = String((err && err.message) || err || "");
        window.alert(raw.indexOf("discussion_cancelled") !== -1
          ? "ما اتفتحتش جولة جديدة: الجلسة ملغاة."
          : "ما اتفتحتش الجولة التالية: " + raw);
        return refresh(false);
      });
      return;
    }
    if (act === "submit-synthesis") {
      if (session.status !== "synthesis" && session.status !== "changes_requested") return;
      var synthesisBox = card.querySelector("[data-disc-synthesis]");
      var synthesis = synthesisBox ? synthesisBox.value.trim() : "";
      if (!synthesis) {
        if (hint) hint.textContent = "اكتب تركيب Muse أو الصقه أولًا قبل إرساله لاعتماد Ali.";
        if (synthesisBox) synthesisBox.focus();
        return;
      }
      store.updateDiscussion(session.id, {
        synthesis: synthesis, status: "awaiting_approval", currentRound: 4, decision: ""
      }).then(function () {
        return systemMessage(session.roomId,
          "تركيب Muse لجلسة «" + session.title + "» جاهز في خيطها وبانتظار قرار Ali: اعتمد / عدّل / ارفض. لا تنفيذ خارجي قبل القرار.",
          "جلسة نقاش · بانتظار اعتماد Ali");
      }).then(function () {
        return store.logActivity("Muse", "تركيب جلسة نقاش",
          "قدم تركيب «" + session.title + "» وتوصيته لبوابة اعتماد Ali.", session.roomId);
      }).then(function () { return refresh(false); }).catch(function (err) {
        var raw = String((err && err.message) || err || "");
        if (hint) hint.textContent = raw.indexOf("discussion_cancelled") !== -1
          ? "ما اتبعتش التركيب: الجلسة ملغاة."
          : "ما اتبعتش التركيب: " + raw;
        return refresh(false);
      });
      return;
    }
    if (act === "back-round3") {
      if (session.status !== "synthesis" && session.status !== "changes_requested") return;
      store.updateDiscussion(session.id, { currentRound: 3, status: "active", decision: "" })
        .then(function () {
          return store.logActivity("Ali", "إرجاع جلسة نقاش",
            "أرجع «" + session.title + "» إلى الجولة ٣ لمزيد من الرد والتعديل قبل التركيب.", session.roomId);
        }).then(function () { return refresh(false); }).catch(function (err) {
          var raw = String((err && err.message) || err || "");
          window.alert(raw.indexOf("discussion_cancelled") !== -1
            ? "ما رجعتش الجلسة للجولة ٣: الجلسة ملغاة."
            : "ما رجعتش الجلسة للجولة ٣: " + raw);
          return refresh(false);
        });
      return;
    }
    if (act === "approve" || act === "changes" || act === "reject") {
      if (session.status !== "awaiting_approval") return;
      var decision = act === "approve" ? "approved" : act === "changes" ? "changes" : "rejected";
      var status = act === "approve" ? "approved" : act === "changes" ? "changes_requested" : "rejected";
      var label = act === "approve" ? "اعتمد" : act === "changes" ? "طلب تعديل" : "رفض";
      store.updateDiscussion(session.id, { status: status, decision: decision })
        .then(function () {
          return store.createDecision({
            roomId: session.roomId, responseId: null, taskId: null,
            decision: decision === "changes" ? "note" : decision,
            note: label + " Ali تركيب جلسة النقاش «" + session.title + "» بعد ٤ جولات: اقتراحات مستقلة، نقد متبادل، رد وتعديل، تركيب Muse."
          });
        }).then(function () {
          return systemMessage(session.roomId,
            "قرار Ali في جلسة «" + session.title + "»: " + label + " التركيب." +
            (act === "approve" ? " أي تنفيذ خارجي خطوة منفصلة باعتماد صريح على خطته." :
             act === "changes" ? " التركيب قابل للتعديل وإعادة الإرسال للاعتماد، أو الرجوع للجولة ٣." :
             " أُغلقت الجلسة دون تنفيذ."),
            "جلسة نقاش · قرار Ali");
        }).then(function () {
          return store.logActivity("Ali", "قرار في جلسة نقاش",
            label + " تركيب «" + session.title + "».", session.roomId);
        }).then(function () { return refresh(false); }).catch(function (err) {
          var raw = String((err && err.message) || err || "");
          window.alert(raw.indexOf("discussion_cancelled") !== -1
            ? "ما اتسجلش القرار: الجلسة ملغاة."
            : "ما اتسجلش القرار: " + raw);
          return refresh(false);
        });
    }
  });


  // ---------- التبويبات المساندة ----------
  document.querySelectorAll(".support-tabs [data-tab]").forEach(function (btn) {
    btn.addEventListener("click", function (e) {
      var tab = btn.getAttribute("data-tab");
      var opening = state.tab !== tab;
      state.tab = opening ? tab : null;
      document.querySelectorAll(".support-tabs [data-tab]").forEach(function (b) {
        b.setAttribute("aria-selected", opening && b === btn ? "true" : "false");
      });
      ["team", "tasks", "memory", "responses", "log"].forEach(function (name) {
        $("tab-" + name).hidden = !(opening && name === tab);
      });
      // الدرج ثابت فوق الشات، فلا تمرير للصفحة عند فتحه.
      if (opening && tab === "tasks") {
        // الافتراضي إنشاء مهمة. الضغط على عدّاد الاعتماد نفسه يفتح
        // قسم الانتظار مباشرة ويمرر لأول بطاقة مستنية قرار Ali.
        var fromBadge = e.target && e.target.closest &&
          e.target.closest("#taskApprovalBadge");
        var counts = updateTasksAccordionCounts();
        if (fromBadge && counts.pendingApproval) {
          openTasksSection("work");
          var firstCard = document.querySelector(
            "#approvalInboxList [data-approval-task]");
          if (firstCard) firstCard.scrollIntoView({ block: "start" });
        } else if (fromBadge && counts.awaitingAli) {
          openTasksSection("proposals");
          var firstProposal = document.querySelector(
            "#suggestionAliInboxList [data-suggestion]") ||
            document.querySelector("#proposalAliInboxList [data-proposal]");
          if (firstProposal) firstProposal.scrollIntoView({ block: "start" });
        } else {
          openTasksSection("create");
          var createBody = $("tasksAccCreateBody");
          if (createBody) createBody.scrollTop = 0;
        }
      }
      if (opening && tab === "responses") {
        $("responsesCloseBtn").focus({ preventScroll: true });
      }
      if (opening && tab === "memory") {
        // الافتراضي عند كل فتح: مستنية قرارك إن فيه مقترحات،
        // وإلا المعتمدة؛ قسم الإضافة مطوي دائمًا عند الفتح.
        resetMemoryPanelForRoom();
        memoryAwaitingInitialLoad = true;
        renderMemory();
        $("memoryCloseBtn").focus({ preventScroll: true });
        store.listRoomMemory().then(function (items) {
          state.roomMemory = items || [];
          renderMemory();
          memoryAwaitingInitialLoad = false;
        }).catch(function () {
          renderMemory();
          memoryAwaitingInitialLoad = false;
        });
      }
    });
  });


  // أكورديون المهام: زر حقيقي لكل قسم، فتح قسم يقفل السابق،
  // والأسهم/Home/End تتنقل بين الرؤوس الثلاثة. Escape العام يقفل
  // الدرج ويرجع التركيز لزر «المهام» كما كان.
  document.querySelectorAll("[data-tasks-acc]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      openTasksSection(btn.getAttribute("data-tasks-acc"));
    });
    btn.addEventListener("keydown", function (e) {
      var heads = Array.prototype.slice.call(
        document.querySelectorAll("[data-tasks-acc]"));
      var at = heads.indexOf(btn);
      var target = null;
      if (e.key === "ArrowDown") target = heads[(at + 1) % heads.length];
      else if (e.key === "ArrowUp") {
        target = heads[(at - 1 + heads.length) % heads.length];
      } else if (e.key === "Home") target = heads[0];
      else if (e.key === "End") target = heads[heads.length - 1];
      if (target) { e.preventDefault(); target.focus(); }
    });
  });
  $("tasksCloseBtn").addEventListener("click", function () {
    closeSupportDrawer(true);
  });

  // أكورديون ذاكرة الغرفة بنفس نمط المهام: فتح قسم يقفل السابق،
  // والأسهم/Home/End بين الرؤوس، وEscape العام يقفل الدرج ويرجع
  // التركيز لزر «ذاكرة الغرفة» عبر closeSupportDrawer.
  document.querySelectorAll("[data-memory-acc]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      openMemorySection(btn.getAttribute("data-memory-acc"), true);
    });
    btn.addEventListener("keydown", function (e) {
      var heads = Array.prototype.slice.call(
        document.querySelectorAll("[data-memory-acc]"));
      var at = heads.indexOf(btn);
      var target = null;
      if (e.key === "ArrowDown") target = heads[(at + 1) % heads.length];
      else if (e.key === "ArrowUp") {
        target = heads[(at - 1 + heads.length) % heads.length];
      } else if (e.key === "Home") target = heads[0];
      else if (e.key === "End") target = heads[heads.length - 1];
      if (target) { e.preventDefault(); target.focus(); }
    });
  });
  $("memoryCloseBtn").addEventListener("click", function () {
    closeSupportDrawer(true);
  });
  document.querySelectorAll("[data-memory-filter]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      memorySectionTouched = true;
      memoryKindFilter = btn.getAttribute("data-memory-filter") || "all";
      renderMemory();
    });
  });

  // ---------- أحداث المهام ----------
  $("taskFilters").addEventListener("click", function (e) {
    var btn = e.target.closest("[data-filter]");
    if (!btn) return;
    state.taskStatusFilter = btn.getAttribute("data-filter");
    renderTaskFilters();
    renderApprovalInbox();
    renderTasks();
  });
  $("taskRoomFilter").addEventListener("change", function (e) {
    state.taskRoomFilter = e.target.value;
    renderTasks();
  });
  $("taskSeatFilter").addEventListener("change", function (e) {
    state.taskSeatFilter = e.target.value;
    renderTasks();
  });
  $("responseRoomFilter").addEventListener("change", function (e) {
    state.responseRoomFilter = e.target.value;
    renderResponses();
  });
  $("logRoomFilter").addEventListener("change", function (e) {
    state.logRoomFilter = e.target.value;
    renderLog();
  });

  function fullTaskScopePatch(task, overrides) {
    return Object.assign({
      title: task.title, description: task.description || "",
      criteria: task.criteria || "", roomId: task.roomId,
      assignee: task.assignee || "", scopeKind: task.scopeKind || "internal",
      workspacePath: task.workspacePath || "",
      workspaceAccess: task.workspaceAccess || "none",
      scopeFiles: task.scopeFiles || "",
      externalActions: task.externalActions || "",
      expectedResult: task.expectedResult || "",
      reviewerSeatId: task.reviewerSeatId || ""
    }, overrides || {});
  }
  function logTaskActivity(actor, action, details, roomId) {
    // RPCs الخادمية تسجل النشاط داخل نفس معاملة القرار/النطاق؛
    // التسجيل من الواجهة هنا للوضع المحلي أو ما قبل الترحيل فقط.
    if (auth.mode === "supabase" && state.taskApprovalsAvailable) {
      return Promise.resolve();
    }
    return store.logActivity(actor, action, details, roomId);
  }

  $("addTaskForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var fd = new FormData(e.target);
    var title = String(fd.get("title") || "").trim();
    if (!title) return;
    var roomId = String(fd.get("room") || state.roomId);
    var assignee = String(fd.get("assignee") || "");
    var reviewer = String(fd.get("reviewer") || "");
    var scopeKind = String(fd.get("scopeKind") || "internal");
    store.createTask({
      roomId: roomId, title: title,
      description: String(fd.get("description") || "").trim(),
      criteria: String(fd.get("criteria") || "").trim(),
      status: assignee ? "مسندة" : "جديدة",
      assignee: assignee,
      scopeKind: scopeKind,
      workspacePath: String(fd.get("workspacePath") || "").trim(),
      workspaceAccess: String(fd.get("workspaceAccess") || "none"),
      scopeFiles: String(fd.get("scopeFiles") || "").trim(),
      externalActions: String(fd.get("externalActions") || "").trim(),
      expectedResult: String(fd.get("expectedResult") || "").trim(),
      reviewerSeatId: reviewer
    }).then(function (created) {
      var seat = seatById(assignee);
      var room = roomById(roomId);
      return logTaskActivity("Ali", "إضافة مهمة",
        "أضاف «" + title + "» في غرفة «" + (room ? room.name : roomId) + "»" +
        (seat ? " وأسندها إلى " + seat.name : " دون إسناد") +
        (created && created.approvalStatus === "pending"
          ? "، وهي بانتظار اعتماد نطاقها قبل أي استلام." : "."),
        roomId);
    }).then(function () {
      e.target.reset();
      if ($("addTaskScopeKind")) $("addTaskScopeKind").value = "internal";
      return refresh(false);
    }).catch(showAppError);
  });

  $("proposalAliInboxList").addEventListener("click", function (e) {
    var btn = e.target.closest("[data-proposal-act]");
    if (!btn || btn.disabled) return;
    var card = btn.closest("[data-proposal]");
    var proposal = card && proposalById(card.getAttribute("data-proposal"));
    if (!proposal) return;
    var act = btn.getAttribute("data-proposal-act");
    var noteInput = card.querySelector("[data-proposal-note]");
    var note = noteInput ? noteInput.value.trim() : "";
    if ((act === "changes" || act === "reject") && note.length < 10) {
      showAppError(new Error(
        "طلب التعديل أو الرفض يحتاج أسبابًا محددة من 10 أحرف على الأقل، حتى يعرف المقترح والرئيس ما الذي يتغير بالضبط."));
      if (noteInput) noteInput.focus();
      return;
    }
    // تعطيل كل أزرار البطاقة أثناء القرار يمنع ضغطتين متزامنتين في
    // الواجهة، وRPC نفسها idempotent إن وصل اعتماد مكرر بأي طريق.
    card.querySelectorAll("[data-proposal-act]").forEach(function (button) {
      button.disabled = true;
    });
    store.decideTaskProposal(
      proposal.id, act, proposal.proposalVersion, proposal.contentHash, note)
      .then(function () { return refresh(false); })
      .catch(function (err) {
        showAppError(err);
        return refresh(false);
      });
  });

  // طلب اقتراح تعديل يدوي: إنشاء من Ali فقط وقت ما يضغط، بلا
  // أي مؤقت أو تكرار. المتصل يوقظ بمنشن من جلسة Ali بصياغة تقول
  // إن رد العضو عند Muse للفحص أولًا؛ وطلب Muse عبر الجسر يوقظ
  // من كرسي Muse نفسه. لا مسار يدوي لعضو خارج الفريق النشط.
  if ($("suggestionToggleBtn")) {
    $("suggestionToggleBtn").addEventListener("click", function () {
      setSuggestionFormOpen($("suggestionRequestFormWrap").hidden, false);
    });
  }
  if ($("suggestionShortcutBtn")) {
    $("suggestionShortcutBtn").addEventListener("click", function () {
      openTasksSection("proposals");
      setSuggestionFormOpen(true, false);
      var box = document.querySelector(".suggestion-box");
      if (box) box.scrollIntoView({ block: "start" });
    });
  }
  if ($("suggestionCancelBtn")) {
    $("suggestionCancelBtn").addEventListener("click", function () {
      setSuggestionFormOpen(false, false);
    });
  }
  if ($("suggestionRequestFormWrap")) {
    $("suggestionRequestFormWrap").addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setSuggestionFormOpen(false, false);
      }
    });
  }
  if ($("suggestionTemplate")) {
    $("suggestionTemplate").addEventListener("change", function (e) {
      var item = suggestionModule && suggestionModule.TOPIC_TEMPLATES.filter(
        function (template) { return template.key === e.target.value; })[0];
      if (item && $("suggestionTopic")) {
        $("suggestionTopic").value = item.topic;
        $("suggestionTopic").focus({ preventScroll: true });
        $("suggestionTopic").select();
      }
    });
  }
  if ($("suggestionMemoryCountBtn")) {
    $("suggestionMemoryCountBtn").addEventListener("click", function () {
      var memoryTab = document.querySelector(
        '.support-tabs [data-tab="memory"]');
      if (memoryTab) memoryTab.click();
      if (typeof openMemorySection === "function") {
        openMemorySection("pending", true);
      }
    });
  }
  if ($("suggestionRequestForm")) {
    $("suggestionRequestForm").addEventListener("submit", function (e) {
      e.preventDefault();
      var fd = new FormData(e.target);
      var dueRaw = String(fd.get("dueAt") || "");
      var input = {
        memberSeatId: String(fd.get("member") || ""),
        roomId: String(fd.get("room") || state.roomId),
        topic: String(fd.get("topic") || "").trim(),
        reason: String(fd.get("reason") || "").trim(),
        constraints: String(fd.get("constraints") || "").trim(),
        kind: String(fd.get("kind") || "internal_task"),
        dueAt: dueRaw ? new Date(dueRaw).toISOString() : null
      };
      var checked = suggestionModule
        ? suggestionModule.validateRequest(input, state.seats, state.projects)
        : { ok: false, errors: [{ message: "وحدة طلبات الاقتراح غير محملة." }] };
      if (!checked.ok) {
        showAppError(new Error(checked.errors.map(function (item) {
          return item.message;
        }).join(" ")));
        return;
      }
      var submit = $("suggestionSubmitBtn");
      if (submit) submit.disabled = true;
      store.createSuggestionRequest(checked.request).then(function (request) {
        if (request.manual || !isActiveSeatId(request.memberSeatId)) {
          return refresh(false).then(function () {
            setSuggestionFormOpen(false, false);
            throw new Error(
              "طلب الاقتراح اليدوي/لعضو خارج الفريق النشط مقفول بقرار إداري؛ لم يُرسل شيء.");
          });
        }
        return wakeSuggestionMember(request).then(function () {
          return refresh(false);
        }).then(function () {
          setSuggestionFormOpen(false, false);
        }).catch(function (err) {
          return refresh(false).then(function () {
            throw new Error("اتسجل طلب الاقتراح، لكن رسالة الإيقاظ ما كملتش: " +
              String((err && err.message) || err) +
              " هتلاقي زر «ابعت رسالة الإيقاظ» في بطاقته.");
          });
        });
      }).catch(showAppError).then(function () {
        if (submit) submit.disabled = false;
      });
    });
  }
  document.querySelectorAll(
    "#suggestionAliInboxList, #suggestionProgressList, #suggestionHistoryList"
  ).forEach(function (list) {
    list.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-suggestion-act]");
      if (!btn || btn.disabled) return;
      var card = btn.closest("[data-suggestion]");
      var request = card && suggestionById(card.getAttribute("data-suggestion"));
      if (!request) return;
      var act = btn.getAttribute("data-suggestion-act");
      if (act === "copy") {
        if (!isActiveSeatId(request.memberSeatId)) {
          showAppError(new Error(
            "نسخ طلب لعضو خارج الفريق النشط مقفول؛ السجل التاريخي للقراءة فقط."));
          return;
        }
        var seat = seatById(request.memberSeatId);
        var room = roomById(request.roomId);
        var body = suggestionModule.buildRequestMessage(request, seat, room);
        var hint = card.querySelector("[data-suggestion-copy-hint]");
        var done = function () {
          if (hint) hint.textContent = "اتنسخ نص الطلب للمراجعة؛ الإيقاظ الرسمي من زر الإرسال داخل المقر.";
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(body).then(done).catch(function () {
            window.prompt("انسخ نص طلب الاقتراح:", body);
          });
        } else {
          window.prompt("انسخ نص طلب الاقتراح:", body);
        }
        return;
      }
      btn.disabled = true;
      if (act === "wake") {
        wakeSuggestionMember(request).then(function () {
          return refresh(false);
        }).catch(function (err) {
          btn.disabled = false;
          showAppError(err);
        });
        return;
      }
      if (act === "convert") {
        store.convertSuggestionRequest(request.id).then(function () {
          return refresh(false);
        }).catch(function (err) {
          btn.disabled = false;
          showAppError(new Error(
            "الاعتماد مسجل، لكن التحويل لسه ما كملش: " +
            String((err && err.message) || err)));
          return refresh(false);
        });
        return;
      }
      var noteInput = card.querySelector("[data-suggestion-note]");
      var note = noteInput ? noteInput.value.trim() : "";
      var checked = suggestionModule.validateAliDecision(request, act, note);
      if (!checked.ok) {
        btn.disabled = false;
        showAppError(new Error(checked.errors.map(function (item) {
          return item.message;
        }).join(" ")));
        if (noteInput) noteInput.focus();
        return;
      }
      card.querySelectorAll("[data-suggestion-act]").forEach(function (button) {
        button.disabled = true;
      });
      store.decideSuggestionRequest(
        request.id, act, note, request.replyVersion
      ).then(function (decided) {
        if (act === "approve") {
          return store.convertSuggestionRequest(decided.id).catch(function (err) {
            return refresh(false).then(function () {
              throw new Error("تمام، اعتمادك اتسجل، لكن التحويل لسه ما كملش: " +
                String((err && err.message) || err) +
                " هتلاقي زر «كمّل التحويل» في سجل الاقتراح. لا تنفيذ بدأ.");
            });
          });
        }
        if (act === "changes" && !decided.manual) {
          return wakeSuggestionMember(decided).catch(function (err) {
            return refresh(false).then(function () {
              throw new Error("طلب التعديل اتسجل بملحوظتك، لكن إيقاظ العضو ما كملش: " +
                String((err && err.message) || err) +
                " هتلاقي زر إعادة الإيقاظ في بطاقته.");
            });
          });
        }
        return decided;
      }).then(function () {
        return refresh(false);
      }).catch(function (err) {
        showAppError(err);
        return refresh(false);
      });
    });
  });

  $("approvalInboxList").addEventListener("click", function (e) {
    var btn = e.target.closest("[data-approval-act]");
    if (!btn) return;
    var card = btn.closest("[data-approval-task]");
    var task = taskById(card.getAttribute("data-approval-task"));
    if (!task) return;
    var act = btn.getAttribute("data-approval-act");
    if (act === "edit") {
      state.taskRoomFilter = task.roomId;
      state.taskStatusFilter = "الكل";
      state.taskSeatFilter = "الكل";
      renderSelects();
      renderTaskFilters();
      renderTasks();
      var target = null;
      document.querySelectorAll("[data-task]").forEach(function (el) {
        if (el.getAttribute("data-task") === task.id) target = el;
      });
      if (target) {
        var details = target.querySelector(".task-edit");
        if (details) details.open = true;
        target.scrollIntoView({ behavior: "smooth", block: "start" });
        var titleInput = target.querySelector('[name="title"]');
        if (titleInput) titleInput.focus();
      }
      return;
    }
    var noteInput = card.querySelector("[data-approval-note]");
    var note = noteInput ? noteInput.value.trim() : "";
    if (act === "changes" && !note) {
      // «عدّل» من غير ملاحظة يفتح تحرير النطاق نفسه؛ حفظه يرفع
      // النسخة ويعيد البطاقة. بملاحظة يسجل طلب تعديل صريح أولًا.
      card.querySelector('[data-approval-act="edit"]').click();
      return;
    }
    btn.disabled = true;
    store.decideTaskApproval(task.id, act, task.scopeVersion || 1, note)
      .then(function () {
        var labels = {
          approve_once: "اعتمد مرة واحدة",
          changes: "طلب تعديل",
          reject: "رفض"
        };
        return logTaskActivity("Ali", "قرار اعتماد مهمة",
          labels[act] + " نطاق «" + task.title + "» نسخة " +
          (task.scopeVersion || 1) + "." + (note ? " ملاحظة: " + note : ""),
          task.roomId);
      })
      .then(function () { return refresh(false); })
      .catch(function (err) {
        btn.disabled = false;
        showAppError(err);
        return refresh(false);
      });
  });

  $("tasksList").addEventListener("submit", function (e) {
    var form = e.target.closest("[data-task-scope-form]");
    if (!form) return;
    e.preventDefault();
    var card = form.closest("[data-task]");
    var task = taskById(card.getAttribute("data-task"));
    if (!task) return;
    var fd = new FormData(form);
    var patch = {
      title: String(fd.get("title") || "").trim(),
      description: String(fd.get("description") || "").trim(),
      criteria: String(fd.get("criteria") || "").trim(),
      roomId: String(fd.get("room") || task.roomId),
      assignee: String(fd.get("assignee") || ""),
      reviewerSeatId: String(fd.get("reviewer") || ""),
      scopeKind: String(fd.get("scopeKind") || "internal"),
      workspacePath: String(fd.get("workspacePath") || "").trim(),
      workspaceAccess: String(fd.get("workspaceAccess") || "none"),
      scopeFiles: String(fd.get("scopeFiles") || "").trim(),
      externalActions: String(fd.get("externalActions") || "").trim(),
      expectedResult: String(fd.get("expectedResult") || "").trim()
    };
    if (!patch.title) return;
    if (!window.confirm(
      "حفظ تعديل النطاق هيرفع نسخة المهمة ويبطل الاعتماد وGO السابقين ويوقف أي استلام جارٍ. مهمة التنفيذ هترجع مستني اعتمادك. أكمل؟")) {
      return;
    }
    store.updateTask(task.id, patch).then(function (updated) {
      return logTaskActivity("Ali", "تعديل نطاق مهمة",
        "عدّل «" + patch.title + "» إلى نسخة نطاق " +
        (updated && updated.scopeVersion ? updated.scopeVersion : "?") +
        "؛ الاعتماد السابق لا يسري على النسخة الجديدة.", patch.roomId);
    }).then(function () { return refresh(false); }).catch(showAppError);
  });

  $("tasksList").addEventListener("change", function (e) {
    var card = e.target.closest("[data-task]");
    if (!card) return;
    var id = card.getAttribute("data-task");
    var task = taskById(id);
    var act = e.target.getAttribute("data-act");
    if (!task || !act) return;
    if (act === "assignee") {
      var seatId = e.target.value;
      if (seatId === (task.assignee || "")) return;
      if (task.scopeKind === "execution" && !window.confirm(
        "تغيير المنفذ جزء من بطاقة الاعتماد: هيبطل الاعتماد الحالي ويرفع نسخة النطاق ويوقف الاستلام. أكمل؟")) {
        e.target.value = task.assignee || "";
        return;
      }
      store.updateTask(id, fullTaskScopePatch(task, { assignee: seatId }))
        .then(function () {
          var seat = seatById(seatId);
          return logTaskActivity("Ali", "إسناد مهمة",
            "«" + task.title + "» " +
            (seat ? "أُسندت إلى " + seat.name : "أُلغي إسنادها") +
            (task.scopeKind === "execution"
              ? "، ورجعت بانتظار اعتماد نسخة النطاق الجديدة." : "."),
            task.roomId);
        }).then(function () { return refresh(false); }).catch(function (err) {
          showAppError(err);
          return refresh(false);
        });
    } else if (act === "status") {
      store.updateTask(id, { status: e.target.value }).then(function () {
        return logTaskActivity("Ali", "تغيير حالة مهمة",
          "«" + task.title + "» أصبحت: " + e.target.value + ".", task.roomId);
      }).then(function () { return refresh(false); }).catch(function (err) {
        showAppError(err);
        return refresh(false);
      });
    }
  });

  $("tasksList").addEventListener("click", function (e) {
    var btn = e.target.closest('[data-act="packet"], [data-act="evidence-packet"]');
    if (!btn) return;
    var card = btn.closest("[data-task]");
    var task = taskById(card.getAttribute("data-task"));
    if (!task) return;
    $("packetTask").value = task.id;
    if (btn.getAttribute("data-act") === "evidence-packet") {
      if (task.reviewerSeatId) $("packetSeat").value = task.reviewerSeatId;
      generateEvidencePacket(task);
    } else {
      if (task.assignee) $("packetSeat").value = task.assignee;
      generatePacket();
    }
    $("packet").scrollIntoView({ behavior: "smooth" });
  });

  function generatePacket() {
    var task = taskById($("packetTask").value);
    var seat = seatById($("packetSeat").value);
    if (!task || !seat || !isActiveSeatId(seat.id)) {
      $("packetText").value = "";
      $("copyHint").textContent = "اختر مهمة وعضوًا أولًا.";
      return;
    }
    $("packetText").value = buildPacket(roomById(task.roomId), seat, task.title, task.description, task.criteria, task);
    $("copyHint").textContent = "الحزمة جاهزة للتسليم إلى " + seat.name + " بطريقته: " + methodLabel(seat) + ".";
  }
  $("buildPacketBtn").addEventListener("click", generatePacket);
  if ($("buildEvidencePacketBtn")) {
    $("buildEvidencePacketBtn").addEventListener("click", function () {
      var id = $("packetTask").value;
      var task = state.tasks.filter(function (item) { return item.id === id; })[0];
      generateEvidencePacket(task);
    });
  }
  $("copyPacketBtn").addEventListener("click", function () {
    $("packetText").select();
    copyText($("packetText").value, $("copyHint"),
      "نُسخت الحزمة للمراجعة. التسليم والرد للفريق النشط من قنوات المقر؛ لا إدخال رد خارجي جديد.");
  });

  // ---------- سجل الردود الخارجية التاريخي ----------
  // لا نموذج إدخال جديد: الفريق النشط خمسة وردودهم من قنوات
  // المقر. المحفوظ قديمًا يبقى للقراءة/الاعتماد التاريخي فقط.
  $("responsesCloseBtn").addEventListener("click", function () {
    closeSupportDrawer(true);
  });
  if ($("addResponseForm")) {
    $("addResponseForm").hidden = true;
    $("addResponseForm").addEventListener("submit", function (e) {
      e.preventDefault();
      showAppError(new Error(
        "إدخال رد خارجي جديد مقفول؛ هذا سجل تاريخي فقط والفريق النشط خمسة."));
    });
  }

  $("responsesList").addEventListener("click", function (e) {
    var btn = e.target.closest("[data-act]");
    if (!btn) return;
    var card = btn.closest("[data-response]");
    var id = card.getAttribute("data-response");
    var resp = state.responses.filter(function (r) { return r.id === id; })[0];
    if (!resp) return;
    var task = taskById(resp.taskId);
    var seat = seatById(resp.seatId);
    var act = btn.getAttribute("data-act");

    if (act === "review") {
      store.updateResponse(id, { status: "قيد المراجعة" }).then(function () { return refresh(false); });
      return;
    }
    if (act === "approve" || act === "reject") {
      var approved = act === "approve";
      store.updateResponse(id, { status: approved ? "معتمد" : "مرفوض" })
        .then(function () {
          return store.createDecision({
            roomId: resp.roomId, responseId: id, taskId: resp.taskId,
            decision: approved ? "approved" : "rejected",
            note: (approved ? "اعتمد Ali نتيجة " : "رفض Ali نتيجة ") +
              (seat ? seat.name : resp.seatId) + " في «" + (task ? task.title : resp.taskId) + "»."
          });
        })
        .then(function () {
          if (!task) return;
          var execution = task.scopeKind === "execution" || !!task.workspacePath ||
            (task.workspaceAccess && task.workspaceAccess !== "none") || !!task.externalActions;
          var canClose = !execution || (task.reviewStatus === "go" &&
            task.reviewedArtifactRef === task.artifactRef &&
            task.reviewedArtifactVersion === task.artifactVersion && !!task.artifactRef);
          var nextStatus = approved
            ? (canClose ? "منجزة" : "بانتظار الرد")
            : (execution && task.approvalStatus !== "approved"
              ? "بانتظار الاعتماد" : "قيد التنفيذ");
          return store.updateTask(task.id, { status: nextStatus });
        })
        .then(function () {
          var execution = task && (task.scopeKind === "execution" || !!task.workspacePath ||
            (task.workspaceAccess && task.workspaceAccess !== "none") || !!task.externalActions);
          var canClose = !execution || (task.reviewStatus === "go" &&
            task.reviewedArtifactRef === task.artifactRef &&
            task.reviewedArtifactVersion === task.artifactVersion && !!task.artifactRef);
          return systemMessage(resp.roomId || state.roomId,
            (approved ? "اعتمد Ali" : "رفض Ali") + " رد " + (seat ? seat.name : resp.seatId) +
            " على «" + (task ? task.title : resp.taskId) + "»." +
            (approved
              ? (canClose
                ? " أي تنفيذ أو نشر خارجي خارج نطاق البطاقة المعتمد خطوة منفصلة باعتماد جديد."
                : " اعتماد الرد وحده لا يغلق مهمة التنفيذ؛ لسه محتاجة GO مراجع مستقل على نسخة artifact الحالية.")
              : " عادت المهمة للمسار المناسب لنطاقها واعتمادها."),
            approved ? "قرار Ali: اعتماد" : "قرار Ali: رفض");
        })
        .then(function () {
          return store.logActivity("Ali", approved ? "اعتماد نتيجة" : "رفض نتيجة",
            (approved ? "اعتمد" : "رفض") + " رد " + (seat ? seat.name : resp.seatId) +
            " على «" + (task ? task.title : resp.taskId) + "».", resp.roomId);
        })
        .then(function () { return refresh(false); })
        .catch(function (err) { showAppError(err); return refresh(false); });
    }
  });


  // ---------- أحداث ذاكرة الغرفة ----------
  // لا نموذج إضافة: قرار Ali الصريح يسجله Muse مباشرة approved من
  // رسالة Ali في الغرفة أو نقاشه الرئيسي مع Muse، واقتراحات الفريق
  // تمر ببوابة Muse ثم قرار Ali هنا اعتمادًا أو رفضًا.
  $("memoryAccordion").addEventListener("click", function (e) {
    var openSectionBtn = e.target.closest("[data-memory-open-section]");
    if (openSectionBtn) {
      openMemorySection(openSectionBtn.getAttribute("data-memory-open-section"), true);
      return;
    }
    var toggleBtn = e.target.closest("[data-memory-toggle]");
    if (toggleBtn) {
      memorySectionTouched = true;
      var toggleId = toggleBtn.getAttribute("data-memory-toggle");
      memoryExpandedIds[toggleId] = !memoryExpandedIds[toggleId];
      renderMemory();
      var restoredToggle = document.querySelector(
        '[data-memory-toggle="' + toggleId + '"]');
      if (restoredToggle) restoredToggle.focus({ preventScroll: true });
      return;
    }
    var btn = e.target.closest("[data-mem-act]");
    if (!btn) return;
    var card = btn.closest("[data-memory]");
    if (!card) return;
    var id = card.getAttribute("data-memory");
    var item = (state.roomMemory || []).filter(function (m) { return m.id === id; })[0];
    if (!item) return;
    var act = btn.getAttribute("data-mem-act");
    if (act === "delete") {
      if (memoryDeleteBusyId) return;
      memoryDeleteConfirmId = id;
      memoryDeleteError = null;
      renderMemory();
      var confirmBtn = document.querySelector(
        '[data-memory="' + id + '"] [data-mem-act="delete-confirm"]');
      if (confirmBtn) confirmBtn.focus({ preventScroll: true });
      return;
    }
    if (act === "delete-cancel") {
      if (memoryDeleteBusyId) return;
      memoryDeleteConfirmId = "";
      memoryDeleteError = null;
      renderMemory();
      var deleteBtn = document.querySelector(
        '[data-memory="' + id + '"] [data-mem-act="delete"]');
      if (deleteBtn) deleteBtn.focus({ preventScroll: true });
      return;
    }
    if (act === "delete-confirm") {
      if (memoryDeleteBusyId) return;
      memoryDeleteBusyId = id;
      memoryDeleteError = null;
      renderMemory();
      var busyBtn = document.querySelector(
        '[data-memory="' + id + '"] [data-mem-act="delete-confirm"]');
      if (busyBtn) busyBtn.focus({ preventScroll: true });
      var deleteProven = false;
      store.deleteRoomMemory(id, item.roomId || state.roomId)
        .then(function (result) {
          deleteProven = !!(result && result.deleted === true &&
            result.count === 1);
          if (!result || result.deleted !== true || result.count !== 1) {
            throw new Error(
              "room_memory_delete_unproven: الحذف لم يرجع إثبات صف واحد، فاعتبرته لم يتم.");
          }
          // إثبات القاعدة وصل: شيله من الحالة فورًا حتى تتحدث القائمة
          // والعداد حتى لو تأخر refresh، ثم حدّث من المصدر.
          state.roomMemory = (state.roomMemory || []).filter(
            function (m) { return m.id !== id; });
          memoryDeleteConfirmId = "";
          memoryDeleteBusyId = "";
          memoryDeleteError = null;
          renderMemory();
          return store.logActivity("Ali", "ذاكرة غرفة",
            "حذف عنصرًا من ذاكرة الغرفة: «" + item.body.slice(0, 120) + "».",
            item.roomId).catch(function (logErr) {
              showAppError(new Error(
                "العنصر اتحذف فعلًا، لكن تسجيل النشاط فشل: " +
                String((logErr && logErr.message) || logErr || "")));
            });
        })
        .then(function () { return refresh(false); })
        .then(function () { renderMemory(); })
        .catch(function (err) {
          memoryDeleteBusyId = "";
          if (deleteProven) {
            // الحذف نفسه مثبت بصف واحد؛ فشل refresh/log لا يعيده
            // ولا يصح أن يظهر كأن العنصر ما زال موجودًا.
            memoryDeleteConfirmId = "";
            memoryDeleteError = null;
            renderMemory();
            showAppError(new Error(
              "العنصر اتحذف فعلًا، لكن تحديث القائمة بعده فشل: " +
              String((err && err.message) || err || "")));
            return;
          }
          memoryDeleteConfirmId = id;
          memoryDeleteError = {
            id: id,
            message: "الحذف لم يتم: " +
              String((err && err.message) || err || "خطأ غير معروف")
          };
          renderMemory();
          var retryBtn = document.querySelector(
            '[data-memory="' + id + '"] [data-mem-act="delete-confirm"]');
          if (retryBtn) retryBtn.focus({ preventScroll: true });
        });
      return;
    }
    if (act !== "approve" && act !== "reject") return;
    var approved = act === "approve";
    store.updateRoomMemoryStatus(id, approved ? "approved" : "ali_rejected").then(function () {
      return store.logActivity("Ali", "ذاكرة غرفة",
        (approved ? "اعتمد" : "رفض") + " مقترح ذاكرة: «" + item.body.slice(0, 120) + "».",
        item.roomId);
    }).then(function () { return refresh(false); })
      .catch(function (err) { showAppError(err); });
  });

  // ---------- طلب تقرير المحادثة اليدوي ----------
  // لا ملخص تلقائي عند انتهاء جلسات الأعضاء (قرار Ali 2026-12-24):
  // التقرير يبدأ من الزر ده بس، رسالة Ali بمنشن @Muse وأول سطر آلي
  // يقرأه الجسر فيجلب رسائل المدة المطلوبة لسياق Muse.
  var reportPresetHours = 24;
  function paintReportPresets() {
    document.querySelectorAll(".report-preset").forEach(function (b) {
      b.classList.toggle("is-selected",
        Number(b.getAttribute("data-hours")) === reportPresetHours);
    });
  }
  function reportRangeLabel(hours) {
    if (hours === 1) return "آخر ساعة";
    if (hours < 24) return "آخر " + hours + " ساعات";
    if (hours % 24 === 0) {
      var days = hours / 24;
      return days === 1 ? "آخر 24 ساعة" : "آخر " + days + " أيام";
    }
    return "آخر " + Math.floor(hours / 24) + " أيام و" + (hours % 24) + " ساعات";
  }
  $("reportBtn").addEventListener("click", function () {
    reportPresetHours = 24;
    $("reportDays").value = "";
    $("reportHours").value = "";
    $("reportError").hidden = true;
    paintReportPresets();
    var dlg = $("reportDialog");
    if (typeof dlg.showModal === "function" && !dlg.open) dlg.showModal();
    else dlg.setAttribute("open", "");
  });
  document.querySelectorAll(".report-preset").forEach(function (btn) {
    btn.addEventListener("click", function () {
      reportPresetHours = Number(btn.getAttribute("data-hours"));
      $("reportDays").value = "";
      $("reportHours").value = "";
      $("reportError").hidden = true;
      paintReportPresets();
    });
  });
  ["reportDays", "reportHours"].forEach(function (id) {
    $(id).addEventListener("input", function () {
      if ($("reportDays").value !== "" || $("reportHours").value !== "") {
        reportPresetHours = null;
        paintReportPresets();
      }
    });
  });
  $("reportCancelBtn").addEventListener("click", function () {
    var dlg = $("reportDialog");
    if (typeof dlg.close === "function") dlg.close();
    else dlg.removeAttribute("open");
  });
  $("reportForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var days = Math.floor(Number($("reportDays").value) || 0);
    var extraHours = Math.floor(Number($("reportHours").value) || 0);
    var totalHours = reportPresetHours != null
      ? reportPresetHours
      : days * 24 + extraHours;
    var scopeEl = document.querySelector('input[name="scope"]:checked');
    var scope = scopeEl && scopeEl.value === "all" ? "all" : "room";
    var errorEl = $("reportError");
    if (!totalHours || totalHours <= 0 || totalHours > 720) {
      errorEl.textContent = "اختار مدة أكبر من صفر ولحد 30 يوم (720 ساعة) بالكتير.";
      errorEl.hidden = false;
      return;
    }
    errorEl.hidden = true;
    var room = currentRoom();
    var label = reportRangeLabel(totalHours);
    var body = "[طلب تقرير] hours=" + totalHours + " scope=" + scope + "\n" +
      "@Muse اعمل لي تقرير عن محادثة " + label + " " +
      (scope === "all" ? "في كل الغرف" : "في الغرفة دي" + (room ? " («" + room.name + "»)" : "")) +
      ": إيه اللي اتقال، وإيه اللي اتقرر، وإيه اللي لسه مفتوح.";
    var dlg = $("reportDialog");
    if (typeof dlg.close === "function") dlg.close();
    else dlg.removeAttribute("open");
    // نفس مسار إرسال الشات: رسالة Ali بمستلم Muse، فشريحة التسليم
    // وصحيان الجسر يشتغلوا زي أي منشن، والجسر يجلب رسائل المدة.
    store.createMessage({
      roomId: state.roomId, senderType: "ali", senderId: "ali", senderName: "Ali",
      body: body, recipients: ["muse"], mentions: ["Muse"],
      routingStatus: "اتسجلت في الغرفة"
    }).then(function () {
      return store.logActivity("Ali", "طلب تقرير",
        "طلب تقريرًا عن محادثة " + label + " " +
        (scope === "all" ? "في كل الغرف." : "في «" + (room ? room.name : state.roomId) + "»."),
        state.roomId);
    }).then(function () { return refresh(true); })
      .catch(function (err) { showAppError(err); });
  });

  $("resetBtn").addEventListener("click", function () {
    if (!window.confirm("إعادة تعيين بيانات التجربة المحلية في هذا المتصفح فقط؟")) return;
    state.roomId = "general";
    state.taskRoomFilter = "general";
    store.reset().then(function () { return refresh(true); }).catch(function (err) {
      window.alert(err && err.message ? err.message : String(err));
    });
  });

  $("loginForm").addEventListener("submit", function (e) {
    e.preventDefault();
    if (!auth.client) {
      showLoginError(auth.configError || "تسجيل الدخول غير متاح في هذا الوضع.");
      return;
    }
    var email = $("loginEmail").value.trim();
    var password = $("loginPassword").value;
    if (!email || email.indexOf("@") === -1) {
      showLoginError("اكتب بريدًا إلكترونيًا صحيحًا.");
      $("loginEmail").focus();
      return;
    }
    if (!password) {
      showLoginError("اكتب كلمة المرور.");
      $("loginPassword").focus();
      return;
    }
    var btn = $("loginBtn");
    btn.disabled = true;
    btn.textContent = "جارٍ تسجيل الدخول…";
    showLoginError("");
    auth.client.auth.signInWithPassword({ email: email, password: password })
      .then(function (res) {
        if (res.error) throw res.error;
        if (res.data && res.data.user) {
          enterApp(res.data.user);
        } else {
          showLoginError("لم تصل جلسة صالحة من Supabase. حاول مرة أخرى.");
        }
      })
      .catch(function (err) {
        showLoginError(arabicAuthError(err));
      })
      .then(function () {
        btn.disabled = false;
        btn.textContent = "دخول";
      });
  });

  // إظهار/إخفاء كلمة السر في شاشة الاستعادة ونافذة التغيير.
  document.querySelectorAll("[data-toggle-password]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var field = $(btn.getAttribute("data-toggle-password"));
      if (!field) return;
      var show = field.type === "password";
      field.type = show ? "text" : "password";
      btn.textContent = show ? "إخفاء" : "إظهار";
      btn.setAttribute("aria-pressed", show ? "true" : "false");
      field.focus();
    });
  });

  $("recoveryForm").addEventListener("submit", function (e) {
    e.preventDefault();
    if (!auth.client || !recoverySessionReady) {
      showRecoveryExpired();
      return;
    }
    var password = $("recoveryPassword").value;
    var confirm = $("recoveryPasswordConfirm").value;
    var validation = validateNewPassword(password, confirm);
    if (validation) {
      showRecoveryError(validation);
      (password.length < 8 ? $("recoveryPassword") : $("recoveryPasswordConfirm")).focus();
      return;
    }
    var btn = $("recoveryBtn");
    btn.disabled = true;
    btn.textContent = "جارٍ حفظ كلمة السر الجديدة…";
    showRecoveryError("");
    auth.client.auth.updateUser({ password: password }).then(function (res) {
      if (res.error) throw res.error;
      // سلوك مقصود بعد نجاح الاستعادة: تسجيل خروج ورجوع لشاشة الدخول،
      // حتى يدخل Ali بكلمة السر الجديدة بنفسه ويتأكد أنها شغالة، ولا تبقى
      // جلسة الاستعادة مفتوحة على بيانات المقر.
      clearPasswordFields();
      cleanAuthUrl();
      recoveryMode = false;
      recoverySessionReady = false;
      authRedirect.isRecovery = false;
      authRedirect.isExpiredError = false;
      pendingLoginSuccess =
        "اتعيّنت كلمة سر جديدة للمقر بنجاح. سجّل دخولك بيها دلوقتي للتأكد إنها شغالة، واحفظها في مكان آمن عندك.";
      return auth.client.auth.signOut().then(function (outRes) {
        if (outRes.error) throw outRes.error;
      }).catch(function () {
        pendingLoginSuccess +=
          " ملحوظة: تعذّر تسجيل الخروج التلقائي، فلو حدّثت الصفحة ودخلت مباشرة سجّل خروجك يدويًا ثم ادخل بالجديدة.";
      }).then(function () {
        var success = pendingLoginSuccess;
        pendingLoginSuccess = "";
        showLogin("", success);
        $("loginEmail").focus();
      });
    }).catch(function (err) {
      var message = arabicAuthError(err);
      clearPasswordFields();
      if (message.indexOf("جلسة الاستعادة انتهت") !== -1) {
        showRecoveryExpired();
      } else {
        showRecoveryError(message);
        $("recoveryPassword").focus();
      }
    }).then(function () {
      btn.disabled = false;
      btn.textContent = "حفظ كلمة السر الجديدة";
    });
  });

  $("recoveryBackBtn").addEventListener("click", function () {
    recoveryMode = false;
    recoverySessionReady = false;
    authRedirect.isRecovery = false;
    authRedirect.isExpiredError = false;
    cleanAuthUrl();
    clearPasswordFields();
    if (!auth.client) {
      showLogin("");
      return;
    }
    // إن كانت فيه جلسة عادية قائمة من قبل اللينك المنتهي، نرجع للمقر؛
    // غير كده شاشة الدخول. لا بيانات تُطلب قبل ثبوت الجلسة.
    auth.client.auth.getSession().then(function (res) {
      var session = res.data && res.data.session;
      if (!res.error && session && session.user) enterApp(session.user);
      else showLogin("");
    }).catch(function () {
      showLogin("");
    });
  });

  function showChangePasswordError(message) {
    var box = $("changePasswordError");
    box.textContent = message || "";
    box.hidden = !message;
  }
  function showChangePasswordSuccess(message) {
    var box = $("changePasswordSuccess");
    box.textContent = message || "";
    box.hidden = !message;
  }

  $("changePasswordBtn").addEventListener("click", function () {
    if (!auth.client) return;
    clearPasswordFields();
    showChangePasswordError("");
    showChangePasswordSuccess("");
    var dlg = $("changePasswordDialog");
    if (typeof dlg.showModal === "function") dlg.showModal();
    else dlg.setAttribute("open", "");
    $("changePasswordNew").focus();
  });

  $("changePasswordCancelBtn").addEventListener("click", function () {
    clearPasswordFields();
    showChangePasswordError("");
    showChangePasswordSuccess("");
    var dlg = $("changePasswordDialog");
    if (dlg.open && typeof dlg.close === "function") dlg.close();
    else dlg.removeAttribute("open");
  });

  $("changePasswordForm").addEventListener("submit", function (e) {
    e.preventDefault();
    if (!auth.client) {
      showChangePasswordError("تغيير كلمة السر متاح في وضع Supabase وبعد تسجيل الدخول فقط.");
      return;
    }
    var password = $("changePasswordNew").value;
    var confirm = $("changePasswordConfirm").value;
    var validation = validateNewPassword(password, confirm);
    if (validation) {
      showChangePasswordSuccess("");
      showChangePasswordError(validation);
      (password.length < 8 ? $("changePasswordNew") : $("changePasswordConfirm")).focus();
      return;
    }
    var btn = $("changePasswordSubmitBtn");
    btn.disabled = true;
    btn.textContent = "جارٍ الحفظ…";
    showChangePasswordError("");
    showChangePasswordSuccess("");
    auth.client.auth.updateUser({ password: password }).then(function (res) {
      if (res.error) throw res.error;
      clearPasswordFields();
      showChangePasswordSuccess(
        "اتغيرت كلمة سر المقر بنجاح. جلستك الحالية شغالة زي ما هي، ومن المرة الجاية ادخل بكلمة السر الجديدة واحفظها في مكان آمن عندك.");
    }).catch(function (err) {
      clearPasswordFields();
      showChangePasswordError(arabicAuthError(err));
      $("changePasswordNew").focus();
    }).then(function () {
      btn.disabled = false;
      btn.textContent = "حفظ كلمة السر الجديدة";
    });
  });

  $("logoutBtn").addEventListener("click", function () {
    if (!auth.client) return;
    var btn = $("logoutBtn");
    btn.disabled = true;
    pendingLoginSuccess = "تم تسجيل الخروج بنجاح.";
    auth.client.auth.signOut().then(function (res) {
      if (res.error) throw res.error;
      var success = pendingLoginSuccess;
      pendingLoginSuccess = "";
      showLogin("", success);
    }).catch(function (err) {
      pendingLoginSuccess = "";
      showAppError(new Error(arabicAuthError(err)));
    }).then(function () {
      btn.disabled = false;
    });
  });

  initAuth();
})();
