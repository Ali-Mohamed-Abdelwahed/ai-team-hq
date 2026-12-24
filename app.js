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
  var TASK_STATUSES = window.HQ_TASK_STATUSES;
  var METHODS = window.HQ_METHODS || {};
  var state = {
    seats: [], projects: [], messages: [], tasks: [], responses: [], activity: [],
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
    return seat ? seat.name + (seat.handle ? " (@" + seat.handle + ")" : "") : "";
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
    if (low.indexOf("signups not allowed") !== -1 || low.indexOf("signup") !== -1) {
      return "إنشاء حسابات جديدة معطّل عمدًا. الدخول بحساب Ali المنشأ يدويًا في Supabase فقط.";
    }
    return "تعذر تسجيل الدخول: " + raw;
  }

  function showLoginError(message) {
    var box = $("loginError");
    box.textContent = message || "";
    box.hidden = !message;
  }

  function clearSensitiveState() {
    state.seats = []; state.projects = []; state.messages = [];
    state.tasks = []; state.responses = []; state.activity = [];
    state.roomId = "general"; state.tab = null;
    ["team", "tasks", "responses", "log"].forEach(function (name) {
      $("tab-" + name).hidden = true;
    });
    document.querySelectorAll(".support-tabs [data-tab]").forEach(function (b) {
      b.setAttribute("aria-selected", "false");
    });
    $("composerText").value = "";
    $("messagePacketBox").hidden = true;
    var dlg = $("agentDialog");
    if (dlg.open && typeof dlg.close === "function") dlg.close();
    renderAll(false);
  }

  function showLogin(message) {
    enteredUserId = null;
    appStarted = false;
    document.documentElement.classList.add("auth-locked");
    $("loginScreen").hidden = false;
    $("loginLoading").hidden = true;
    $("loginForm").hidden = false;
    $("loginPassword").value = "";
    $("userEmail").hidden = true;
    $("logoutBtn").hidden = true;
    clearSensitiveState();
    showLoginError(message || "");
  }

  function enterApp(user) {
    document.documentElement.classList.remove("auth-locked");
    $("loginScreen").hidden = true;
    showLoginError("");
    $("loginPassword").value = "";
    var badge = $("modeBadge");
    badge.textContent = "متصل بـ Supabase";
    badge.classList.add("is-supabase");
    badge.hidden = false;
    $("userEmail").textContent = (user && user.email) || "";
    $("userEmail").hidden = !(user && user.email);
    $("logoutBtn").hidden = false;
    $("dangerZone").hidden = true;
    $("footerNote").textContent =
      "مقر فريق AI · ويب منفصل يملكه Ali · البيانات خاصة في Supabase خلف تسجيل الدخول وRLS";
    if (!appStarted || enteredUserId !== (user && user.id)) {
      enteredUserId = user && user.id;
      appStarted = true;
      refresh(true);
    }
  }

  function initAuth() {
    if (auth.mode === "local") {
      document.documentElement.classList.remove("auth-locked", "supabase-mode");
      $("loginScreen").hidden = true;
      var badge = $("modeBadge");
      badge.textContent = "وضع محلي تجريبي";
      badge.classList.remove("is-supabase");
      badge.hidden = false;
      $("userEmail").hidden = true;
      $("logoutBtn").hidden = true;
      $("dangerZone").hidden = false;
      $("footerNote").textContent =
        "مقر فريق AI · ويب منفصل يملكه Ali · وضع محلي تجريبي: البيانات في هذا المتصفح فقط";
      refresh(true);
      return;
    }
    if (auth.mode === "misconfigured" || !auth.client) {
      document.documentElement.classList.add("auth-locked");
      $("loginScreen").hidden = false;
      $("loginLoading").hidden = true;
      $("loginForm").hidden = true;
      showLoginError(auth.configError ||
        "إعداد Supabase غير مكتمل، فلن تُعرض أي بيانات.");
      return;
    }
    // وضع Supabase: التطبيق مقفل ولا تُطلب أي بيانات قبل ثبوت الجلسة.
    document.documentElement.classList.add("auth-locked");
    $("loginScreen").hidden = false;
    $("loginLoading").hidden = false;
    $("loginForm").hidden = true;
    showLoginError("");
    $("dangerZone").hidden = true;
    auth.client.auth.onAuthStateChange(function (event, session) {
      if (session && session.user) {
        enterApp(session.user);
      } else if (event === "SIGNED_OUT") {
        showLogin("تم تسجيل الخروج. سجّل الدخول مرة أخرى لعرض بيانات المقر.");
      }
    });
    auth.client.auth.getSession().then(function (res) {
      if (res.error) throw res.error;
      if (res.data && res.data.session && res.data.session.user) {
        enterApp(res.data.session.user);
      } else {
        showLogin("");
      }
    }).catch(function (err) {
      showLogin(arabicAuthError(err));
    });
  }

  // ---------- المنشن والمستلمون ----------
  function parseMentions(text) {
    var tokens = [];
    var re = /@([^\s@،,.!?؟:;()[\]{}"']+)/g;
    var m;
    while ((m = re.exec(text || "")) !== null) tokens.push(m[1]);
    var all = tokens.some(function (t) {
      return ["all", "الكل", "الجميع", "everyone"].indexOf(t.toLowerCase()) !== -1;
    });
    var mentioned = [];
    tokens.forEach(function (t) {
      var seat = state.seats.filter(function (s) {
        return (s.handle || "").toLowerCase() === t.toLowerCase() ||
          s.name.toLowerCase() === t.toLowerCase();
      })[0];
      if (seat && mentioned.indexOf(seat) === -1) mentioned.push(seat);
    });
    return { tokens: tokens, all: all, mentioned: mentioned };
  }
  function computeRecipients(text) {
    var parsed = parseMentions(text);
    var enabled = state.seats.filter(function (s) { return s.enabled; });
    var recipients;
    if (parsed.all) recipients = enabled;
    else if (parsed.mentioned.length) recipients = parsed.mentioned;
    else recipients = enabled;
    return { recipients: recipients, parsed: parsed };
  }
  function renderRecipientsPreview() {
    var text = $("composerText").value;
    var info = computeRecipients(text);
    var names = info.recipients.map(function (s) { return s.name; });
    var how = info.parsed.all ? " (بمنشن @all)"
      : info.parsed.mentioned.length ? " (بالمنشن)"
      : " (المفعّلين من الشرائح فوق)";
    $("recipientsPreview").innerHTML = names.length
      ? "رسالتك هتوصل لـ: <b>" + esc(names.join("، ")) + "</b>" + esc(how)
      : "مفيش حد مختار يرد دلوقتي. فعّل عضوًا من الشرائح فوق أو اعمل منشن @اسم العضو.";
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
        '" data-room="' + esc(p.id) + '">' +
        "<b>" + esc(p.name) + '<span class="room-count">' + open + " مهمة مفتوحة</span></b>" +
        '<span class="room-meta">' + esc(p.status || "") +
        (last ? " · آخر نشاط " + esc(last) : "") + "</span></button>";
    }).join("");
    var room = currentRoom();
    if (room) {
      $("roomTitle").textContent = room.name;
      $("roomDesc").textContent = room.description || "";
    }
  }

  // ---------- شرائح الأعضاء وبطاقات الفريق ----------
  function dotClass(seat) {
    if (seat.connection === "connected") return "dot dot-on";
    if (seat.connection === "browser") return "dot dot-browser";
    return "dot";
  }
  function renderChips() {
    $("memberChips").innerHTML = state.seats.map(function (s) {
      return '<button type="button" class="member-chip' + (s.enabled ? "" : " is-off") +
        '" data-chip="' + esc(s.id) + '" title="دوس لتشغيل ' + esc(s.name) + ' أو إيقافه من الرد"' +
        ' aria-pressed="' + (s.enabled ? "true" : "false") + '">' +
        '<span class="avatar" style="background:' + esc(s.color) + '" aria-hidden="true">' + esc(initial(s.name)) + "</span>" +
        "<span><span class=\"chip-name\">" + esc(s.name) + "</span>" +
        '<span class="chip-status"><span class="' + dotClass(s) + '"></span>' + esc(s.connectionLabel) + "</span></span>" +
        '<span class="will-reply">' + (s.enabled ? "هيرد" : "مش هيرد") + "</span>" +
        "</button>";
    }).join("");
  }

  function lastTaskFor(seatId) {
    var mine = state.tasks.filter(function (t) { return t.assignee === seatId; });
    return mine.length ? mine[0] : null;
  }
  function renderSeats() {
    var enabledCount = state.seats.filter(function (s) { return s.enabled; }).length;
    $("seatsGrid").innerHTML = state.seats.map(function (s) {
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
        (s.enabled ? "هيرد" : "مش هيرد") + "</span>" +
        '<button type="button" class="btn btn-ghost-light btn-small" data-edit-agent="' + esc(s.id) + '">عدّل</button>' +
        "</div></div>" +
        '<p class="role">' + esc(s.role) + "</p>" +
        '<p><span class="' + chipClass + '">' + esc(s.connectionLabel) + "</span> " +
        '<span class="hint">طريقة التوصيل: ' + esc(methodLabel(s)) +
        (s.contact ? " · " + esc(s.contact) : "") + " · منشن: @" + esc(s.handle || s.name) + "</span></p>" +
        (s.note ? '<p class="note">' + esc(s.note) + "</p>" : "") +
        '<p class="last-task">آخر مهمة: <b>' +
        (last ? esc(last.title) + " (" + esc(last.status) + (lastRoom ? " · " + esc(lastRoom.name) : "") + ")"
              : "لا مهمة مسندة بعد") + "</b></p>" +
        "</article>";
    }).join("");
    var head = document.querySelector("#tab-team .section-head p");
    if (head) {
      head.textContent = "اكتب مرة واحدة وكل عضو في الفريق يرد عليك من تخصصه. اختار مين يشارك في الرد: " +
        enabledCount + " من " + state.seats.length + " هيردوا على رسالتك الجاية.";
    }
  }

  function renderStats() {
    var pending = state.responses.filter(function (r) { return r.status === "جديد" || r.status === "قيد المراجعة"; }).length;
    var open = state.tasks.filter(function (t) { return t.status !== "منجزة"; }).length;
    var connected = state.seats.filter(function (s) { return s.connection === "connected"; }).length;
    $("stats").innerHTML =
      stat(state.projects.length, "غرفة مشروع") +
      stat(open, "مهمة مفتوحة في كل الغرف") +
      stat(pending, "رد بانتظار اعتماد Ali") +
      stat(connected + " / " + state.seats.length, "عضو متصل فعليًا الآن");
    function stat(n, label) {
      return '<div class="stat"><b>' + esc(n) + "</b><span>" + esc(label) + "</span></div>";
    }
    var badge = $("pendingBadge");
    badge.hidden = pending === 0;
    badge.textContent = pending;
  }

  // ---------- رسائل الشات ----------
  function highlightMentions(escaped) {
    return escaped.replace(/@([^\s@،,.!?؟:;()[\]{}"']+)/g, '<span class="mention" dir="ltr">@$1</span>');
  }
  function renderMessages(scrollBottom) {
    var box = $("messages");
    var prevTop = box.scrollTop;
    var msgs = state.messages.filter(function (m) { return m.roomId === state.roomId; });
    if (!msgs.length) {
      box.innerHTML = '<div class="msg msg-system"><div class="msg-body">الغرفة دي فاضية لسه. اكتب أول رسالة تحت واختار مين يرد.</div></div>';
      return;
    }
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
      return '<article class="' + cls + '"' + style + ">" +
        '<div class="msg-name"><span style="color:' + esc(color) + '">' + esc(m.senderName) + "</span>" +
        (recipients.length ? '<span class="hint">إلى: ' + esc(recipients.join("، ")) + "</span>" : "") +
        "</div>" +
        '<div class="msg-body">' + highlightMentions(esc(m.body)) + "</div>" +
        '<div class="msg-meta"><time>' + esc(fmtDate(m.createdAt)) + "</time>" +
        (m.routingStatus ? '<span class="routing-chip">' + esc(m.routingStatus) + "</span>" : "") +
        (m.senderType === "ali"
          ? '<button type="button" class="packet-link" data-packet-msg="' + esc(m.id) + '">حزمة تسليم</button>'
          : "") +
        "</div></article>";
    }).join("");
    box.scrollTop = scrollBottom ? box.scrollHeight : prevTop;
  }

  // رسائل نظام صادقة عن حالة توجيه رسالة Ali، مجمعة بحسب طريقة التوصيل
  function routingNotices(recipients) {
    var groups = { chat: [], api: [], files: [], email: [], browser: [] };
    recipients.forEach(function (s) {
      var key = groups[s.method] ? s.method : "browser";
      if (s.connection === "connected") key = "chat";
      groups[key].push(s.name);
    });
    var notices = [];
    if (groups.chat.length) {
      notices.push("وصلت رسالتك إلى " + groups.chat.join(" و") +
        " هنا في المقر — الرد يظهر في الشات بعد مراجعته في المحادثة.");
    }
    if (groups.api.length) {
      notices.push("في الانتظار لـ " + groups.api.join(" و") +
        ": التوصيل المباشر يبدأ بعد ربط مفتاح API المجاني على الخادم، وساعتها الرد يظهر هنا مباشرة. لم تُرسل بعد.");
    }
    if (groups.files.length) {
      notices.push("حزمة ملف جاهزة لـ " + groups.files.join(" و") +
        ": تُسلَّم عبر جسر ملفات Tailscale على كمبيوتر Ali بعد تفعيله، ونتيجته ترجع هنا. لم تُرسل بعد.");
    }
    // أعضاء البريد لا يُجمعون في إشعار واحد: لكل حساب، خصوصًا حسابي
    // Instinct، رسالة توجيه مستقلة باسمه ومنشنه حتى لا تختلط الهويات.
    recipients.filter(function (seat) {
      return seat.method === "email" && seat.connection !== "connected";
    }).forEach(function (seat) {
      notices.push("ستُرسل بالإيميل إلى " + seatLabel(seat) +
        " وحده بعد تفعيل بريد حسابه، ورده هيظهر هنا باسمه أول ما يوصل. لم تُرسل بعد في النسخة المحلية.");
    });
    if (groups.browser.length) {
      notices.push("حزمة جاهزة للتسليم إلى " + groups.browser.join(" و") +
        " عبر المتصفح بواسطة Muse، والرد يرجع هنا بعد وصوله. لم تُرسل بعد في النسخة المحلية.");
    }
    if (!recipients.length) {
      notices.push("رسالتك اتسجلت في الغرفة من غير مستلمين، لأن مفيش عضو مفعّل ولا منشن. فعّل عضوًا أو اعمل منشن لو عايز رد.");
    }
    return notices;
  }

  // ---------- حزم التسليم العامة ----------
  function buildPacket(room, seat, title, body, criteria) {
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
      "المطلوب: " + title,
      body || "(لا تفاصيل إضافية)",
      "",
      "معايير القبول:",
      criteria || "(لم تُحدد بعد — اقترح معايير قابلة للتحقق في ردك)",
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
    $("messagePacketText").value = buildPacket(room, seat, "رسالة Ali في الشات", text, "");
    $("messagePacketBox").hidden = false;
    $("messagePacketHint").textContent = "حزمة جاهزة للتسليم إلى " + seat.name + " بطريقته: " + methodLabel(seat) + ".";
    $("messagePacketBox").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  // ---------- المهام ----------
  function seatOptions(selected, includeEmpty) {
    var html = includeEmpty ? '<option value="">— بلا إسناد —</option>' : "";
    return html + state.seats.map(function (s) {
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
  function renderTasks() {
    var list = state.tasks.filter(function (t) {
      return (state.taskStatusFilter === "الكل" || t.status === state.taskStatusFilter) &&
        (state.taskRoomFilter === "الكل" || t.roomId === state.taskRoomFilter) &&
        (state.taskSeatFilter === "الكل" || t.assignee === state.taskSeatFilter);
    });
    if (!list.length) {
      $("tasksList").innerHTML = '<p class="empty">لا مهام مطابقة للفلاتر دي. جرّب «كل الغرف» أو غيّر الحالة.</p>';
      return;
    }
    $("tasksList").innerHTML = list.map(function (t) {
      var room = roomById(t.roomId);
      var statusOpts = TASK_STATUSES.map(function (s) {
        return '<option value="' + esc(s) + '"' + (s === t.status ? " selected" : "") + ">" + esc(s) + "</option>";
      }).join("");
      return '<article class="task" data-task="' + esc(t.id) + '">' +
        '<div class="task-top"><h3>' + esc(t.title) + "</h3>" +
        '<span>' + (room ? '<span class="room-tag">' + esc(room.name) + "</span> " : "") + statusChip(t.status) + "</span></div>" +
        (t.description ? "<p>" + esc(t.description) + "</p>" : "") +
        (t.criteria ? '<p class="criteria"><b>معايير القبول:</b> ' + esc(t.criteria) + "</p>" : "") +
        '<div class="task-controls">' +
        '<label>مسندة إلى<select data-act="assignee">' + seatOptions(t.assignee, true) + "</select></label>" +
        '<label>الحالة<select data-act="status">' + statusOpts + "</select></label>" +
        '<button type="button" class="btn btn-ghost-light btn-small" data-act="packet">حزمة مهمة</button>' +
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
      $("responsesList").innerHTML = '<p class="empty">لا ردود هنا بعد. سلّم حزمة لأي عضو، والصق رده فوق، واضغط «فحص الردود» لدمجه في شات غرفته.</p>';
      return;
    }
    $("responsesList").innerHTML = list.map(function (r) {
      var task = taskById(r.taskId);
      var seat = seatById(r.seatId);
      var room = roomById(r.roomId);
      var decided = r.status === "معتمد" || r.status === "مرفوض";
      return '<article class="response" data-response="' + esc(r.id) + '">' +
        '<div class="response-head"><b>' + esc(seat ? seatLabel(seat) : r.seatId) + " ← " +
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

  function renderSelects() {
    $("addTaskRoom").innerHTML = roomOptions($("addTaskRoom").value || state.roomId, false);
    $("addTaskAssignee").innerHTML = seatOptions($("addTaskAssignee").value, true);
    $("taskRoomFilter").innerHTML = roomOptions(state.taskRoomFilter, true);
    $("taskSeatFilter").innerHTML = '<option value="الكل"' +
      (state.taskSeatFilter === "الكل" ? " selected" : "") + ">كل الأعضاء</option>" +
      seatOptions(state.taskSeatFilter, false);
    $("responseRoomFilter").innerHTML = roomOptions(state.responseRoomFilter, true);
    $("logRoomFilter").innerHTML = roomOptions(state.logRoomFilter, true);
    $("packetTask").innerHTML = taskOptions($("packetTask").value);
    $("responseTask").innerHTML = taskOptions($("responseTask").value);
    $("packetSeat").innerHTML = seatOptions($("packetSeat").value, false);
    $("responseSeat").innerHTML = seatOptions($("responseSeat").value, false);
  }

  function renderAll(scrollBottom) {
    $("modeNote").textContent = store.modeLabel;
    renderRooms();
    renderChips();
    renderMessages(!!scrollBottom);
    renderRecipientsPreview();
    renderStats();
    renderSeats();
    renderTaskFilters();
    renderTasks();
    renderResponses();
    renderLog();
    renderSelects();
  }

  function refresh(scrollBottom) {
    return Promise.all([
      store.listSeats(), store.listProjects(), store.listMessages(),
      store.listTasks(), store.listResponses(), store.listActivity()
    ]).then(function (parts) {
      state.seats = parts[0];
      state.projects = parts[1];
      state.messages = parts[2];
      state.tasks = parts[3];
      state.responses = parts[4];
      state.activity = parts[5];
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

  $("memberChips").addEventListener("click", function (e) {
    var chip = e.target.closest("[data-chip]");
    if (!chip) return;
    var seat = seatById(chip.getAttribute("data-chip"));
    if (!seat) return;
    store.updateSeat(seat.id, { enabled: !seat.enabled }).then(function () {
      return refresh(false);
    });
  });

  $("allReplyBtn").addEventListener("click", function () {
    var chain = Promise.resolve();
    state.seats.forEach(function (s) {
      if (!s.enabled) {
        chain = chain.then(function () { return store.updateSeat(s.id, { enabled: true }); });
      }
    });
    chain.then(function () { return refresh(false); });
  });

  $("composerText").addEventListener("input", renderRecipientsPreview);
  $("composerText").addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      $("composerForm").requestSubmit();
    }
  });

  $("composerForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var text = $("composerText").value.trim();
    if (!text) return;
    var info = computeRecipients(text);
    var room = currentRoom();
    var recipientIds = info.recipients.map(function (s) { return s.id; });
    var mentionNames = info.parsed.mentioned.map(function (s) { return s.name; });
    if (info.parsed.all) mentionNames.unshift("all");
    store.createMessage({
      roomId: state.roomId, senderType: "ali", senderId: "ali", senderName: "Ali",
      body: text, recipients: recipientIds, mentions: mentionNames,
      routingStatus: recipientIds.length ? "اتسجلت في الغرفة" : "بدون مستلمين"
    }).then(function () {
      var chain = Promise.resolve();
      routingNotices(info.recipients).forEach(function (notice) {
        chain = chain.then(function () { return systemMessage(state.roomId, notice, "حالة التوجيه"); });
      });
      return chain;
    }).then(function () {
      return store.logActivity("Ali", "رسالة في الشات",
        "كتب في «" + (room ? room.name : state.roomId) + "» إلى: " +
        (info.recipients.map(function (s) { return s.name; }).join("، ") || "لا أحد") + ".",
        state.roomId);
    }).then(function () {
      $("composerText").value = "";
      return refresh(true);
    });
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
    var seat = info.recipients[0] || state.seats[0];
    if (seat) showMessagePacket(text, seat);
  });

  $("messages").addEventListener("click", function (e) {
    var btn = e.target.closest("[data-packet-msg]");
    if (!btn) return;
    var msg = state.messages.filter(function (m) { return m.id === btn.getAttribute("data-packet-msg"); })[0];
    if (!msg) return;
    var seat = (msg.recipients || []).map(seatById).filter(Boolean)[0] || state.seats[0];
    if (seat) showMessagePacket(msg.body, seat);
  });

  function copyText(text, hintEl, doneText) {
    if (!text) { hintEl.textContent = "ولّد الحزمة أولًا."; return; }
    function done() { hintEl.textContent = doneText; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { done(); });
    } else {
      done();
    }
  }
  $("copyMessagePacketBtn").addEventListener("click", function () {
    var ta = $("messagePacketText");
    ta.select();
    copyText(ta.value, $("messagePacketHint"), "نُسخت الحزمة. سلّمها للعضو بطريقته، ورده الصقه في «الردود والاعتماد».");
  });

  // ---------- فحص الردود ----------
  $("checkRepliesBtn").addEventListener("click", function () {
    var unmerged = state.responses.filter(function (r) { return !r.mergedToChat; });
    var nowLabel = fmtTime(new Date().toISOString());
    if (!unmerged.length) {
      systemMessage(state.roomId,
        "فحص الردود " + nowLabel + ": لا جديد الآن. الردود الملصقة في «الردود والاعتماد» تظهر هنا بعد الفحص، والفحص التلقائي من البريد/الخادم يأتي مع الربط الخلفي لاحقًا.",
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
        " رد واتدمج في شات غرفته. الردود بانتظار اعتماد Ali في قسم «الردود والاعتماد» قبل أي تنفيذ.",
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
    if (method === "email") return { connection: "browser", label: "بريد — بانتظار التفعيل" };
    if (method === "chat") return { connection: "waiting", label: "بانتظار التفعيل" };
    return { connection: "browser", label: "عبر المتصفح — بانتظار التفعيل" };
  }
  function openAgentDialog(seat) {
    $("agentDialogTitle").textContent = seat ? "تعديل " + seat.name : "عضو جديد في الفريق";
    $("agentSaveBtn").textContent = seat ? "حفظ التعديل" : "إضافة العضو";
    $("agentId").value = seat ? seat.id : "";
    $("agentName").value = seat ? seat.name : "";
    $("agentHandle").value = seat ? (seat.handle || "") : "";
    $("agentRole").value = seat ? seat.role : "";
    $("agentDepartment").value = seat ? (seat.department || "") : "";
    $("agentMethod").value = seat ? seat.method : "browser";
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
  $("addAgentBtn").addEventListener("click", function () { openAgentDialog(null); });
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
    } else {
      var conn = connectionForMethod(method);
      data.connection = conn.connection;
      data.connectionLabel = conn.label;
      data.note = "عضو أضافه Ali. التحقق والتوصيل الفعلي خطوة لاحقة بموافقته، وبلا أسرار في الواجهة.";
      action = store.createSeat(data).then(function () {
        return systemMessage("general",
          "انضم عضو جديد للفريق: " + name + " (" + data.role + ") بطريقة توصيل «" +
          (METHODS[method] || method) + "» وحالة «" + conn.label +
          "». تقدر تعمل له منشن @" + handle + " من دلوقتي، ورده يوصل بعد تفعيل توصيله.",
          "عضو جديد");
      }).then(function () {
        return store.logActivity("Ali", "إضافة عضو", "أضاف " + name + " بطريقة " + (METHODS[method] || method) + " بانتظار التفعيل.", "general");
      });
    }
    action.then(function () {
      closeAgentDialog();
      return refresh(false);
    });
  });

  // ---------- التبويبات المساندة ----------
  document.querySelectorAll(".support-tabs [data-tab]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var tab = btn.getAttribute("data-tab");
      var opening = state.tab !== tab;
      state.tab = opening ? tab : null;
      document.querySelectorAll(".support-tabs [data-tab]").forEach(function (b) {
        b.setAttribute("aria-selected", opening && b === btn ? "true" : "false");
      });
      ["team", "tasks", "responses", "log"].forEach(function (name) {
        $("tab-" + name).hidden = !(opening && name === tab);
      });
      if (opening) $("tab-" + tab).scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });

  // ---------- أحداث المهام ----------
  $("taskFilters").addEventListener("click", function (e) {
    var btn = e.target.closest("[data-filter]");
    if (!btn) return;
    state.taskStatusFilter = btn.getAttribute("data-filter");
    renderTaskFilters();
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

  $("addTaskForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var fd = new FormData(e.target);
    var title = String(fd.get("title") || "").trim();
    if (!title) return;
    var roomId = String(fd.get("room") || state.roomId);
    var assignee = String(fd.get("assignee") || "");
    store.createTask({
      roomId: roomId, title: title,
      description: String(fd.get("description") || "").trim(),
      criteria: String(fd.get("criteria") || "").trim(),
      status: assignee ? "مسندة" : "جديدة",
      assignee: assignee
    }).then(function () {
      var seat = seatById(assignee);
      var room = roomById(roomId);
      return store.logActivity("Ali", "إضافة مهمة",
        "أضاف «" + title + "» في غرفة «" + (room ? room.name : roomId) + "»" +
        (seat ? " وأسندها إلى " + seat.name : " دون إسناد") + ".", roomId);
    }).then(function () {
      e.target.reset();
      return refresh(false);
    });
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
      var patch = { assignee: seatId };
      if (seatId && task.status === "جديدة") patch.status = "مسندة";
      store.updateTask(id, patch).then(function () {
        var seat = seatById(seatId);
        return store.logActivity("Ali", "إسناد مهمة",
          "«" + task.title + "» " + (seat ? "أُسندت إلى " + seat.name : "أُلغي إسنادها") + ".", task.roomId);
      }).then(function () { return refresh(false); });
    } else if (act === "status") {
      store.updateTask(id, { status: e.target.value }).then(function () {
        return store.logActivity("Ali", "تغيير حالة مهمة",
          "«" + task.title + "» أصبحت: " + e.target.value + ".", task.roomId);
      }).then(function () { return refresh(false); });
    }
  });

  $("tasksList").addEventListener("click", function (e) {
    var btn = e.target.closest('[data-act="packet"]');
    if (!btn) return;
    var card = btn.closest("[data-task]");
    var task = taskById(card.getAttribute("data-task"));
    if (!task) return;
    $("packetTask").value = task.id;
    if (task.assignee) $("packetSeat").value = task.assignee;
    generatePacket();
    $("packet").scrollIntoView({ behavior: "smooth" });
  });

  function generatePacket() {
    var task = taskById($("packetTask").value);
    var seat = seatById($("packetSeat").value);
    if (!task || !seat) {
      $("packetText").value = "";
      $("copyHint").textContent = "اختر مهمة وعضوًا أولًا.";
      return;
    }
    $("packetText").value = buildPacket(roomById(task.roomId), seat, task.title, task.description, task.criteria);
    $("copyHint").textContent = "الحزمة جاهزة للتسليم إلى " + seat.name + " بطريقته: " + methodLabel(seat) + ".";
  }
  $("buildPacketBtn").addEventListener("click", generatePacket);
  $("copyPacketBtn").addEventListener("click", function () {
    $("packetText").select();
    copyText($("packetText").value, $("copyHint"),
      "نُسخت الحزمة. سلّمها للعضو بطريقته، ورده الصقه في «الردود والاعتماد» ثم اضغط «فحص الردود».");
  });

  // ---------- الردود والاعتماد ----------
  $("addResponseForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var fd = new FormData(e.target);
    var taskId = String(fd.get("task") || "");
    var seatId = String(fd.get("seat") || "");
    var body = String(fd.get("body") || "").trim();
    var task = taskById(taskId);
    if (!task || !seatId || !body) return;
    store.createResponse({
      roomId: task.roomId, taskId: taskId, seatId: seatId, body: body, status: "جديد"
    }).then(function () {
      return store.updateTask(taskId, { status: "بانتظار الاعتماد" });
    }).then(function () {
      var seat = seatById(seatId);
      return store.logActivity(seat ? seat.name : seatId, "وصول رد",
        "رد على «" + task.title + "» بانتظار اعتماد Ali. اضغط «فحص الردود» لدمجه في شات الغرفة.", task.roomId);
    }).then(function () {
      e.target.reset();
      return refresh(false);
    });
  });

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
          if (task) return store.updateTask(task.id, { status: approved ? "منجزة" : "قيد التنفيذ" });
        })
        .then(function () {
          return systemMessage(resp.roomId || state.roomId,
            (approved ? "اعتمد Ali" : "رفض Ali") + " رد " + (seat ? seat.name : resp.seatId) +
            " على «" + (task ? task.title : resp.taskId) + "»." +
            (approved ? " أي تنفيذ أو نشر خارجي خطوة منفصلة باعتماد صريح." : " عادت المهمة إلى قيد التنفيذ."),
            approved ? "قرار Ali: اعتماد" : "قرار Ali: رفض");
        })
        .then(function () {
          return store.logActivity("Ali", approved ? "اعتماد نتيجة" : "رفض نتيجة",
            (approved ? "اعتمد" : "رفض") + " رد " + (seat ? seat.name : resp.seatId) +
            " على «" + (task ? task.title : resp.taskId) + "».", resp.roomId);
        })
        .then(function () { return refresh(false); });
    }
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

  $("logoutBtn").addEventListener("click", function () {
    if (!auth.client) return;
    var btn = $("logoutBtn");
    btn.disabled = true;
    auth.client.auth.signOut().then(function (res) {
      if (res.error) throw res.error;
      showLogin("تم تسجيل الخروج بنجاح.");
    }).catch(function (err) {
      showAppError(new Error(arabicAuthError(err)));
    }).then(function () {
      btn.disabled = false;
    });
  });

  initAuth();
})();
