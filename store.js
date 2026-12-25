// طبقة بيانات مقر فريق AI — مقر عام يجمع كل الـ AI لكل مشاريع Ali
// ------------------------------------------------------------------
// الشات الجماعي هو القلب، والمشاريع غرف/قنوات داخله (المجلس العام افتراضيًا،
// ورادار المنح غرفة واحدة بين غرف). الواجهة (app.js) تتعامل فقط مع واجهة
// Store الموحدة بالأسفل، ولا تعرف إن كانت البيانات محلية أم على Supabase.
//
// - config.js فارغ: LocalStore على localStorage للتجربة المحلية الفورية،
//   وتظهر شارة «وضع محلي تجريبي» في الواجهة.
// - config.js مملوء: SupabaseStore بنفس الدوال، وشاشة تسجيل دخول قبل أي
//   بيانات، والجلسة تبقى بعد التحديث. عميل Supabase واحد مشترك بين
//   الدخول (window.HQAuth) والبيانات، فلا جلستان متعارضتان.
// - config ناقص أو مكتبة CDN لم تُحمَّل: وضع خطأ صريح، لا رجوع صامت
//   للبيانات المحلية حتى لا يظن Ali أنه على الخادم وهو ليس كذلك.
//   الجداول المقابلة في supabase/schema.sql:
//   seats / projects / messages / tasks / responses / decisions / activity_log
//   task_evidence_events (أدلة claim/submit/review الخام بالتواقيت)
//   task_proposals / task_proposal_evidence_events (اقتراح عضو ببوابة
//   رئيس قبل Ali؛ الاقتراح ليس مهمة ولا يظهر عند Ali قبل التمرير)
//   suggestion_requests (طلب اقتراح تعديل يدوي من Ali لعضو بعينه؛
//   رد العضو عند Muse للفحص أولًا، ولا جدولة ولا طلب تلقائي أبدًا)
//   discussion_sessions / discussion_replies (جلسات النقاش والنقد المتبادل)
//
// كل الدوال async (ترجع Promise) حتى لا يتغير كود الواجهة عند التبديل.
// لا أسرار هنا ولا في الواجهة: مفتاح Gemini وservice_role مكانهما الخادم.

(function () {
  "use strict";

  var TASK_STATUSES = ["جديدة", "مسندة", "قيد التنفيذ", "بانتظار الرد", "بانتظار الاعتماد", "منجزة", "مرفوضة"];
  var taskWorkflow = window.HQTaskWorkflow || null;
  var suggestionRequestsModule = window.HQSuggestionRequests || null;
  var RESPONSE_STATUSES = ["جديد", "قيد المراجعة", "معتمد", "مرفوض"];
  var METHODS = {
    chat: "محادثة Muse",
    api: "API مباشر",
    email: "بريد إلكتروني",
    browser: "طريقة تاريخية غير نشطة",
    files: "جسر ملفات"
  };

  var ACTIVE_SEAT_IDS = ["muse", "gemini", "instinct", "instinct-2", "antigravity"];
  var RETIRED_SEAT_IDS = ["chatgpt", "claude"];
  function isActiveSeatId(id) { return ACTIVE_SEAT_IDS.indexOf(id) !== -1; }
  function isRetiredSeatId(id) { return RETIRED_SEAT_IDS.indexOf(id) !== -1; }
  function retiredSeatError(field) {
    var err = new Error(
      "retired_seat_not_active: " + field +
      " خارج الفريق النشط بقرار إداري؛ الفريق خمسة فقط والسجل التاريخي للقراءة فقط.");
    err.code = "retired_seat_not_active";
    return err;
  }
  function activeSeatGuard(id, field, allowEmpty) {
    if (!id && allowEmpty) return null;
    return isActiveSeatId(id) ? null : retiredSeatError(field || "seat_id");
  }
  function retiredIdentityGuard(value, field) {
    var normalized = String(value || "").trim().toLowerCase()
      .replace(/^@+/, "").replace(/[\s_-]+/g, "");
    return ["chatgpt", "claude", "شات", "تشات", "شاتجيبيتي",
      "تشاتجيبيتي", "كلود", "كلاود"].indexOf(normalized) !== -1
      ? retiredSeatError(field || "seat identity") : null;
  }
  function messageSeatGuard(msg) {
    if (!msg) return null;
    if (msg.senderType === "agent") {
      var senderGuard = activeSeatGuard(msg.senderId, "sender_id", false);
      if (senderGuard) return senderGuard;
    }
    var ids = [].concat(msg.recipients || [], msg.mentions || []);
    for (var i = 0; i < ids.length; i++) {
      if (isRetiredSeatId(ids[i]) || retiredIdentityGuard(ids[i], "mention")) {
        return retiredSeatError("recipient/mention");
      }
    }
    return null;
  }
  function taskSeatGuard(task, patchOnly) {
    if (!task) return null;
    if (!patchOnly || Object.prototype.hasOwnProperty.call(task, "assignee")) {
      var assigneeGuard = activeSeatGuard(task.assignee, "assignee", true);
      if (assigneeGuard) return assigneeGuard;
    }
    if (!patchOnly ||
        Object.prototype.hasOwnProperty.call(task, "reviewerSeatId")) {
      var reviewerGuard = activeSeatGuard(
        task.reviewerSeatId, "reviewer_seat_id", true);
      if (reviewerGuard) return reviewerGuard;
    }
    return null;
  }
  function discussionSeatGuard(session) {
    var ids = [].concat((session && session.participantIds) || [],
      session && session.redTeamSeatId ? [session.redTeamSeatId] : [],
      session && session.factCheckerSeatId ? [session.factCheckerSeatId] : []);
    for (var i = 0; i < ids.length; i++) {
      var guard = activeSeatGuard(ids[i], "discussion participant", false);
      if (guard) return guard;
    }
    return null;
  }
  function normalizeSeatForDisplay(seat) {
    if (!seat || isActiveSeatId(seat.id)) return seat;
    // صف قاعدة بيانات قديم يبقى للنسب/FK والتاريخ، لكنه معطّل
    // ومخفي من كل اختيار نشط؛ لا حذف يكسر العلاقات التاريخية.
    return Object.assign({}, seat, {
      enabled: false,
      connection: "retired",
      connectionLabel: "خارج الفريق النشط — سجل تاريخي فقط",
      retired: true
    });
  }

  function seed() {
    var now = new Date().toISOString();
    return {
      seats: [
        {
          id: "muse", name: "Muse", handle: "Muse",
          role: "الرئيس والمنسق: ينظّم الشغل، يوزّع المهام، ويطلع بالقرار النهائي لAli",
          department: "الإدارة والتنسيق",
          connection: "connected", method: "chat",
          connectionLabel: "متصل عبر المحادثة",
          contact: "", color: "#a855f7", enabled: true,
          note: "يدير المقر ويراجع مخرجات بقية الأعضاء قبل عرضها على Ali."
        },
        {
          id: "gemini", name: "Gemini", handle: "Gemini",
          role: "باحث ومراجع ورأي ثانٍ: تحقق من المصادر ونقد البدائل، لا منفذ مهام قوية",
          department: "البحث والشرح",
          connection: "connected", method: "api",
          connectionLabel: "متصل عبر API الخادم",
          contact: "", color: "#3b82f6", enabled: true,
          note: "متصل عبر dispatch-gemini على الخادم؛ دوره بحث ومراجعة ورأي إضافي."
        },
        {
          // يبقى المعرّف القديم "instinct" للحساب الأول حتى لا تنكسر
          // روابط الرسائل والمهام والردود إن كانت البذرة زُرعت فعلًا.
          id: "instinct", name: "Instinct ١", handle: "instinct1",
          role: "منفذ ومراجع قوي عبر جسر البريد",
          department: "تنفيذ خارجي — حساب ١",
          connection: "connected", method: "email",
          connectionLabel: "متصل عبر جسر البريد",
          contact: "", color: "#ec4899", enabled: true,
          note: "حساب Instinct الأول، مستقل تمامًا عن الحساب الثاني. تنبيه صلاحيات: صلاحيات هذا الحساب واسعة على جهازه السحابي، فلا تُسلَّم له أسرار ولا صلاحيات واسعة، ومهامه محدودة النطاق ومراجعة، ويُفعَّل وحده بعد اختبار قبول خاص به."
        },
        {
          id: "instinct-2", name: "Instinct ٢", handle: "instinct2",
          role: "منفذ ومراجع قوي مستقل عبر جسر البريد",
          department: "متابعة ومراجعة — حساب ٢",
          connection: "connected", method: "email",
          connectionLabel: "متصل عبر جسر البريد",
          contact: "", color: "#f472b6", enabled: true,
          note: "حساب Instinct الثاني، مستقل تمامًا عن الحساب الأول في البريد والردود والصلاحيات. تنبيه صلاحيات: صلاحيات هذا الحساب واسعة على جهازه السحابي، فلا تُسلَّم له أسرار ولا صلاحيات واسعة، ومهامه محدودة النطاق ومراجعة، ويُفعَّل وحده بعد اختبار قبول خاص به."
        },
        {
          id: "antigravity", name: "Antigravity", handle: "Antigravity",
          role: "كود فقط عبر جسر الجهاز، برسالة كاملة واعتماد نطاق دقيق",
          department: "تنفيذ الكود",
          connection: "connected", method: "files",
          connectionLabel: "متصل بجسر الجهاز — تنفيذ الملفات مقيد باعتماد Ali",
          contact: "", color: "#22c55e", enabled: true,
          note: "لا مهام عادية ولا فتح فولدر/نسخ ملفات بلا مهمة كود كاملة واعتماد Ali مرة واحدة للنطاق الدقيق."
        }
      ],
      projects: [
        {
          id: "general", name: "المجلس العام", status: "نشط",
          description: "نقاش عام مع الفريق كله، لا يخص مشروعًا بعينه.",
          goal: "تنسيق الفريق واتخاذ القرارات العامة وتوزيع الشغل على الغرف.",
          rules: "اكتب مرة واحدة وكل عضو يرد من تخصصه. لا تنفيذ خارجي قبل اعتماد Ali.",
          createdAt: now
        },
        {
          id: "scholarship-radar", name: "رادار المنح", status: "نشط",
          description: "أداة عربية لتنظيم المنح الدراسية الموثقة بالمصدر الرسمي وتتبع خطوات التقديم.",
          goal: "إصلاحات تجربة الاستخدام أولًا، ثم نمو وتسويق مسؤول خطوة خطوة.",
          rules: "أداة تنظيم وتنبيهات لا ضمان قبول. معلومة غير منشورة رسميًا تُعلَّم «غير معروفة» ولا تُختلق. لا تعديل على النسخة الحية قبل اعتماد Ali ومراجعة الشكل على الموبايل والكمبيوتر.",
          createdAt: now
        },
        {
          id: "khalleha-ai", name: "خلّيها AI", status: "نشط",
          description: "قناة يوتيوب عن أدوات الذكاء الاصطناعي بتجارب حقيقية لطلاب يتعلمون مهارة تدر دخلًا.",
          goal: "فيديوهات قصيرة وعملية بصوت Ali المصري، بلا فصحى ثقيلة ولا لهجة خليجية.",
          rules: "Ali يسجل التعليق الصوتي بنفسه وينشر بنفسه. النصوص مصرية بسيطة، وكل ادعاء عن أداة يُجرَّب فعلًا قبل قوله.",
          createdAt: now
        },
        {
          id: "adrenovazone", name: "AdreNovaZone", status: "مؤجل حاليًا",
          description: "قناة Ali الأهم: علم نفس وتطوير ذات بالعربية.",
          goal: "إطلاق الحلقة الأولى بجودة تليق بها عندما يقرر Ali البدء.",
          rules: "سكريبت الحلقة الأولى نهائي كما هو، ولا إنتاج قبل قرار Ali بالبدء.",
          createdAt: now
        },
        {
          id: "freelance", name: "العمل الحر والدخل", status: "نشط",
          description: "Upwork وFiverr وفرص الدخل: كتابة عربية وتعليق صوتي مصري وتلخيص محاضرات.",
          goal: "دخل حقيقي متدرج بادعاءات صادقة، دون مبالغة في الخبرة أو المهارات.",
          rules: "لا تقديم على أي وظيفة ولا إرسال لأي عميل قبل موافقة Ali على النص بالضبط. لا تواصل أو دفع خارج المنصات.",
          createdAt: now
        },
        {
          id: "study", name: "الدراسة والامتحانات", status: "نشط",
          description: "مواد علوم وتكنولوجيا الأغذية: مذكرات مرتبة وامتحانات نظرية.",
          goal: "مذكرات مبكرة لكل مادة، ومراجعة سريعة ليلة الامتحان فقط.",
          rules: "المذكرة تُبنى على المحاضرة والتسجيل، وAli يعتمد كل جزء بكلمة «اعتمد» قبل دخوله Word. الدراسة أولوية قبل أي مشروع جانبي.",
          createdAt: now
        },
        {
          id: "website-linkedin", name: "الموقع الشخصي وLinkedIn", status: "نشط",
          description: "الموقع الشخصي على GitHub Pages وحضور LinkedIn المهني.",
          goal: "واجهة صادقة لمهارات AI للشغل الحقيقي من طالب في مصر، تجلب فرصًا دون ادعاءات منفوخة.",
          rules: "لا ادعاء غير موثق، وكل منشور أو تعديل على الموقع يُراجع قبل خروجه.",
          createdAt: now
        }
      ],
      messages: [
        {
          id: "msg-seed-general-system", roomId: "general",
          senderType: "system", senderId: "system", senderName: "النظام",
          body: "أهلًا بك في مقر فريق AI يا Ali. اكتب مرة واحدة هنا وكل عضو يرد عليك من تخصصه. اختار مين يشارك في الرد من الشرائح فوق، أو اعمل منشن @all أو @اسم العضو. المشاريع غرف على جنب، والمجلس العام هو الافتراضي. الفريق النشط خمسة فقط: Muse وGemini وInstinct ١ وInstinct ٢ وAntigravity، وكل منشن شغل لازم يكون رسالة كاملة.",
          recipients: [], mentions: [], routingStatus: "إعلان نظام", createdAt: now
        },
        {
          id: "msg-seed-general-muse", roomId: "general",
          senderType: "agent", senderId: "muse", senderName: "Muse",
          body: "أنا الرئيس والمنسق هنا. اكتب اللي محتاجه، وأنا أوزعه على الفريق كلٌّ في تخصصه، وأجمع الردود وأعرض عليك القرار. مفيش تنفيذ أو نشر أو إرسال برا قبل ما تقول «اعتمد».",
          recipients: [], mentions: [], routingStatus: "وصلت", createdAt: now
        },
        {
          id: "msg-seed-radar-system", roomId: "scholarship-radar",
          senderType: "system", senderId: "system", senderName: "النظام",
          body: "دي غرفة رادار المنح. مهامها السبع الحقيقية في قسم المهام تحت، مرتبطة بالغرفة دي بس. لا تعديل على الرادار الحي قبل اعتماد Ali.",
          recipients: [], mentions: [], routingStatus: "إعلان نظام", createdAt: now
        }
      ],
      tasks: [
        {
          id: "task-arabic-search", roomId: "scholarship-radar",
          title: "إصلاح البحث بالعربي في الرادار",
          description: "كلمات عربية مثل «زراعة» و«ألمانيا» و«ماجستير» ترجع صفر نتائج بينما البحث بالإنجليزية يعمل. المطلوب تشخيص السبب واقتراح إصلاح يطابق المصطلحات العربية بحقول المنح (المجال والدولة والدرجة) دون كسر البحث الإنجليزي.",
          criteria: "بحث «زراعة» و«ألمانيا» و«ماجستير» يرجع نتائج صحيحة، والبحث بالإنجليزية ما زال يعمل، ولا نتائج وهمية.",
          status: "جديدة", assignee: "", createdAt: now
        },
        {
          id: "task-empty-profile", roomId: "scholarship-radar",
          title: "رسالة البروفايل الفاضي بدل توافق 20%",
          description: "المستخدم الذي لم يكمل ملفه الدراسي يرى نسبة توافق 20% بلا معنى. المطلوب استبدالها برسالة واضحة: «أكمل ملفك لترى توافقك» مع زر يقوده لإكمال الملف.",
          criteria: "لا نسبة توافق تظهر قبل إكمال الحد الأدنى من الملف، والرسالة مفهومة من أول قراءة على الموبايل والكمبيوتر.",
          status: "جديدة", assignee: "", createdAt: now
        },
        {
          id: "task-waitlist", roomId: "scholarship-radar",
          title: "قائمة انتظار بالإيميل لمن لا يملك كود دعوة",
          description: "الرادار الآن بالدعوات فقط، ومن لا يملك كودًا يشعر أن الباب مغلق. المطلوب نموذج بسيط يترك فيه الزائر إيميله لقائمة الانتظار مع رسالة تأكيد واضحة، دون أي وعد بموعد.",
          criteria: "النموذج يعمل، يرفض الإيميلات غير الصالحة، لا يكرر نفس الإيميل، ونصه لا يعد بشيء غير مؤكد.",
          status: "جديدة", assignee: "", createdAt: now
        },
        {
          id: "task-profile-flow", roomId: "scholarship-radar",
          title: "تدفق «خصص ملفك الدراسي» ثم ترشيح المناسب فقط",
          description: "صفحة أو تبويب مستقل يكمل فيه الطالب ملفه الدراسي أولًا، وبعدها يرشح له الرادار المنح المناسبة لملفه فقط بدل عرض الكل. هذا هو التعديل الأكبر في ملاحظات التجربة.",
          criteria: "تدفق واضح من خطوات قصيرة، الترشيحات تتغير فعليًا بحسب الملف، ومن لا يناسبه شيء يرى تفسيرًا صادقًا لا صفحة فارغة.",
          status: "جديدة", assignee: "", createdAt: now
        },
        {
          id: "task-type-tabs", roomId: "scholarship-radar",
          title: "تبويب لكل نوع منحة وصفحة رئيسية مختصرة",
          description: "تنظيم المنح في تبويبات بحسب النوع واختصار الصفحة الرئيسية حتى يصل الزائر لما يهمه بسرعة، مع بقاء شكل الموبايل بنفس ترتيب الكمبيوتر.",
          criteria: "الوصول لأي نوع منحة في نقرتين على الأكثر، والصفحة الرئيسية أقصر دون فقدان أي معلومة مهمة.",
          status: "جديدة", assignee: "", createdAt: now
        },
        {
          id: "task-arabic-compare", roomId: "scholarship-radar",
          title: "مقارنة التمويل بالعربي وصفحة «من نحن»",
          description: "سطور التمويل في صفحة المقارنة تظهر بالإنجليزية ويجب تعريبها، مع صفحة «من نحن» قصيرة تحكي قصة الرادار بصدق: أداة تنظيم وتنبيهات بمصادر رسمية، لا وعود قبول.",
          criteria: "لا نص إنجليزي في مقارنة التمويل، وصفحة «من نحن» قصيرة وصادقة بلا ادعاءات مضمونة.",
          status: "جديدة", assignee: "", createdAt: now
        },
        {
          id: "task-marketing", roomId: "scholarship-radar",
          title: "خطة تسويق الرادار",
          description: "خطة عملية لجلب أول مستخدمين حقيقيين للرادار بعد إصلاحات التجربة، بلا ميزانية إعلانات، وبوعود صادقة لا تتجاوز ما يقدمه المنتج فعلًا.",
          criteria: "قنوات محددة ورسائل جاهزة وجدول أسبوعي قابل للتنفيذ بطاقة طالب، ومؤشر نجاح واحد واضح لكل قناة.",
          status: "جديدة", assignee: "", createdAt: now
        },
        {
          id: "task-khalleha-video2", roomId: "khalleha-ai",
          title: "فيديو 2 لقناة خلّيها AI (مهمة مقترحة)",
          description: "موضوعه المخطط: أداة AI للمذاكرة بطرق عملية للطالب. المطلوب سكريبت مصري بسيط وتصور بصري وعنوان ووصف، وAli يسجل بصوته وينشر بنفسه.",
          criteria: "سكريبت جاهز للتسجيل بصوت Ali، كل طريقة مجربة فعلًا، وعنوان ووصف وصورة مصغرة مقترحة.",
          status: "جديدة", assignee: "", createdAt: now
        },
        {
          id: "task-adrenova-ep1", roomId: "adrenovazone",
          title: "الحلقة الأولى AdreNovaZone (مهمة مقترحة)",
          description: "السكريبت نهائي كما هو (نحو 18–20 دقيقة). عندما يقرر Ali البدء نتفق على تحسينات الجودة والإنتاج دون تغيير جوهر الحلقة.",
          criteria: "خطة إنتاج متفق عليها مع Ali، والسكريبت يبقى كما اعتمده.",
          status: "جديدة", assignee: "", createdAt: now
        },
        {
          id: "task-fiverr-gigs", roomId: "freelance",
          title: "مراجعة جيجز Fiverr وتجهيز عينات أصلية (مهمة مقترحة)",
          description: "مسودات جيجز جاهزة وغير منشورة. المطلوب مراجعتها مع Ali وتجهيز عينات أصلية من صنع الإنسان قبل أي نشر، بادعاءات صادقة فقط.",
          criteria: "كل جيج مراجع مع Ali، عينات أصلية جاهزة، ولا نشر قبل موافقته الصريحة.",
          status: "جديدة", assignee: "", createdAt: now
        },
        {
          id: "task-january-study", roomId: "study",
          title: "مذكرات المواد النظرية مبكرًا (مهمة مقترحة)",
          description: "تجهيز مذكرات المواد النظرية على مهل، مادة مادة، حتى تبقى ليلة الامتحان مراجعة سريعة فقط.",
          criteria: "مذكرة كل مادة معتمدة من Ali جزءًا جزءًا قبل دخولها Word، وخطة توزيع جهد لا تفتح جبهات جانبية.",
          status: "جديدة", assignee: "", createdAt: now
        }
      ],
      responses: [],
      decisions: [],
      taskEvidence: [],
      taskProposals: [],
      taskProposalEvidence: [],
      suggestionRequests: [],
      discussions: [],
      discussionReplies: [],
      roomMemory: [],
      activity: [
        {
          id: "act-seed", actor: "Muse", action: "إنشاء المقر", roomId: "general",
          details: "بُني مقر فريق AI العام: شات جماعي هو القلب، والمشاريع غرف داخله، والفريق النشط خمسة فقط. لا تنفيذ خارجي قبل اعتماد Ali.",
          createdAt: now
        }
      ]
    };
  }

  function uid(prefix) {
    return prefix + "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
  }
  function handleOf(name) {
    return String(name || "").trim().replace(/^@+/, "").replace(/\s+/g, "");
  }

  // ترقية آمنة لبيانات محلية زُرعت بعضو Instinct واحد: الحساب القديم يصبح
  // «Instinct ١» بنفس المعرّف حتى لا تنكسر روابطه، مع الحفاظ على بريده
  // وحالة تفعيله وأي اسم/لون عدّله Ali، ثم يُضاف «Instinct ٢» إن غاب.
  function migrateInstinctSeats(db) {
    if (!db || !Array.isArray(db.seats)) return db;
    var defaults = seed().seats;
    var firstDefault = defaults.filter(function (s) { return s.id === "instinct"; })[0];
    var secondDefault = defaults.filter(function (s) { return s.id === "instinct-2"; })[0];
    var first = db.seats.filter(function (s) { return s.id === "instinct"; })[0];
    var second = db.seats.filter(function (s) { return s.id === "instinct-2"; })[0];
    var changed = false;

    if (!first && firstDefault) {
      first = Object.assign({}, firstDefault);
      var antiIndex = db.seats.map(function (s) { return s.id; }).indexOf("antigravity");
      if (antiIndex === -1) db.seats.push(first);
      else db.seats.splice(antiIndex, 0, first);
      changed = true;
    } else if (first && firstDefault) {
      // لا نطمس تخصيص Ali: نحدّث فقط القيم الافتراضية القديمة أو الناقصة.
      if (!first.name || first.name === "Instinct") { first.name = firstDefault.name; changed = true; }
      if (!first.handle || String(first.handle).toLowerCase() === "instinct") {
        first.handle = firstDefault.handle; changed = true;
      }
      if (!first.role || first.role === "عضو إضافي لمهام بحث وتنفيذ جانبية") {
        first.role = firstDefault.role; changed = true;
      }
      if (!first.department || first.department === "تنفيذ جانبي") {
        first.department = firstDefault.department; changed = true;
      }
      if (!first.connectionLabel) { first.connectionLabel = firstDefault.connectionLabel; changed = true; }
      if (!first.method) { first.method = firstDefault.method; changed = true; }
      if (!first.color) { first.color = firstDefault.color; changed = true; }
      if (!first.note || first.note.indexOf("تنبيه: صلاحياته واسعة") === 0) {
        first.note = firstDefault.note; changed = true;
      }
      if (typeof first.contact !== "string") { first.contact = ""; changed = true; }
      if (typeof first.enabled !== "boolean") { first.enabled = true; changed = true; }
    }

    if (!second && secondDefault) {
      second = Object.assign({}, secondDefault);
      var firstIndex = db.seats.map(function (s) { return s.id; }).indexOf("instinct");
      if (firstIndex === -1) db.seats.push(second);
      else db.seats.splice(firstIndex + 1, 0, second);
      changed = true;
    }
    db.__instinctMigrationChanged = changed;
    return db;
  }

  // ---------- LocalStore: localStorage ----------
  var LS_KEY = "aiTeamHq.v2";
  var LS_KEY_V1 = "aiTeamHq.v1";

  function migrateV1(old) {
    var fresh = seed();
    if (!old || typeof old !== "object") return fresh;
    // مهام النسخة الأولى كانت كلها للرادار: تنتقل لغرفته، وبقية البذرة جديدة.
    if (Array.isArray(old.tasks) && old.tasks.length) {
      var radarSeed = fresh.tasks.filter(function (t) { return t.roomId === "scholarship-radar"; });
      var otherSeed = fresh.tasks.filter(function (t) { return t.roomId !== "scholarship-radar"; });
      var migrated = old.tasks.map(function (t) {
        t.roomId = "scholarship-radar";
        return t;
      });
      var titles = {};
      migrated.forEach(function (t) { titles[t.title] = true; });
      fresh.tasks = migrated
        .concat(radarSeed.filter(function (t) { return !titles[t.title]; }))
        .concat(otherSeed);
    }
    if (Array.isArray(old.responses)) {
      fresh.responses = old.responses.map(function (r) {
        if (!r.roomId) r.roomId = "scholarship-radar";
        return r;
      });
    }
    if (Array.isArray(old.decisions)) fresh.decisions = old.decisions;
    if (Array.isArray(old.activity) && old.activity.length) fresh.activity = old.activity;
    if (Array.isArray(old.taskEvidence)) fresh.taskEvidence = old.taskEvidence;
    if (Array.isArray(old.taskProposals)) fresh.taskProposals = old.taskProposals;
    if (Array.isArray(old.taskProposalEvidence)) {
      fresh.taskProposalEvidence = old.taskProposalEvidence;
    }
    if (Array.isArray(old.suggestionRequests)) {
      fresh.suggestionRequests = old.suggestionRequests;
    }
    return fresh;
  }

  function loadLocal() {
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (raw) {
        var db = JSON.parse(raw);
        if (db && db.seats && db.projects && db.messages) {
          if (!Array.isArray(db.discussions)) db.discussions = [];
          if (!Array.isArray(db.discussionReplies)) db.discussionReplies = [];
          if (!Array.isArray(db.roomMemory)) db.roomMemory = [];
          if (!Array.isArray(db.taskEvidence)) db.taskEvidence = [];
          if (!Array.isArray(db.taskProposals)) db.taskProposals = [];
          if (!Array.isArray(db.taskProposalEvidence)) db.taskProposalEvidence = [];
          if (!Array.isArray(db.suggestionRequests)) db.suggestionRequests = [];
          migrateInstinctSeats(db);
          if (db.__instinctMigrationChanged) {
            delete db.__instinctMigrationChanged;
            localStorage.setItem(LS_KEY, JSON.stringify(db));
          } else {
            delete db.__instinctMigrationChanged;
          }
          return db;
        }
      }
      var oldRaw = localStorage.getItem(LS_KEY_V1);
      var fresh = oldRaw ? migrateV1(JSON.parse(oldRaw)) : seed();
      migrateInstinctSeats(fresh);
      delete fresh.__instinctMigrationChanged;
      localStorage.setItem(LS_KEY, JSON.stringify(fresh));
      return fresh;
    } catch (e) {
      return seed();
    }
  }
  function saveLocal(db) {
    localStorage.setItem(LS_KEY, JSON.stringify(db));
  }

  function appendLocalTaskEvidence(db, task, actorSeatId, action, outcome, errorCode, extra) {
    if (!Array.isArray(db.taskEvidence)) db.taskEvidence = [];
    extra = extra || {};
    var event = {
      id: uid("evidence"),
      taskId: task ? task.id : (extra.attemptedTaskId || ""),
      attemptedTaskId: extra.attemptedTaskId || (task ? task.id : ""),
      roomId: task ? task.roomId : "",
      actorSeatId: actorSeatId || "",
      actorLabel: actorSeatId || "Ali",
      action: action,
      outcome: outcome,
      errorCode: outcome === "success" ? "" : (errorCode || "rejected"),
      decision: extra.decision || "",
      scopeVersion: task ? task.scopeVersion : null,
      claimVersion: extra.claimVersion == null
        ? (task ? task.claimVersion : null) : extra.claimVersion,
      artifactRef: extra.artifactRef || (task ? task.artifactRef : "") || "",
      artifactVersion: extra.artifactVersion || (task ? task.artifactVersion : "") || "",
      artifactDigest: extra.artifactDigest || (task ? task.artifactDigest : "") || "",
      packageId: extra.packageId || "",
      packageDigest: extra.packageDigest || "",
      summary: extra.summary || "",
      occurredAt: new Date().toISOString()
    };
    db.taskEvidence.push(event);
    return event;
  }

  function appendLocalProposalEvidence(db, proposal, attemptedId, action,
      outcome, errorCode, extra) {
    if (!Array.isArray(db.taskProposalEvidence)) db.taskProposalEvidence = [];
    extra = extra || {};
    var event = {
      id: uid("proposal-evidence"),
      proposalId: proposal ? proposal.id : "",
      attemptedProposalId: attemptedId || (proposal ? proposal.id : ""),
      roomId: proposal ? proposal.roomId : "",
      actorSeatId: extra.actorSeatId || "",
      actorLabel: extra.actorLabel || "Ali",
      action: action,
      outcome: outcome,
      errorCode: outcome === "success" ? "" : (errorCode || "rejected"),
      decision: extra.decision || "",
      proposalVersion: extra.proposalVersion == null
        ? (proposal ? proposal.proposalVersion : null) : extra.proposalVersion,
      contentHash: extra.contentHash || (proposal ? proposal.contentHash : "") || "",
      convertedTaskId: extra.convertedTaskId ||
        (proposal ? proposal.convertedTaskId : "") || "",
      summary: extra.summary || "",
      occurredAt: new Date().toISOString()
    };
    db.taskProposalEvidence.push(event);
    return event;
  }
  function proposalStoreError(code, message) {
    var err = new Error(message || code);
    err.code = code;
    return err;
  }

  var LocalStore = {
    mode: "local",
    modeLabel: "وضع محلي تجريبي: البيانات في هذا المتصفح فقط، والردود تصل عبر طريقة توصيل كل عضو بعد تفعيلها، لا شات لحظي موحد بعد.",
    listSeats: function () { return Promise.resolve(loadLocal().seats.map(normalizeSeatForDisplay)); },
    createSeat: function () {
      return Promise.reject(retiredSeatError("create_seat"));
    },
    updateSeat: function (id, patch) {
      var guard = activeSeatGuard(id, "seat_id", false) ||
        retiredIdentityGuard(patch && patch.name, "seat name") ||
        retiredIdentityGuard(patch && patch.handle, "seat handle") ||
        (patch && patch.method === "browser"
          ? retiredSeatError("browser method") : null);
      if (guard) return Promise.reject(guard);
      var db = loadLocal();
      var s = db.seats.filter(function (x) { return x.id === id; })[0];
      if (s) {
        var previousHandle = s.handle;
        Object.assign(s, patch);
        // المنشن هوية ثابتة للحساب: لا يتغير بتعديل الاسم، ولا يتغير
        // إلا إذا عدّله Ali صراحة من خانة المنشن.
        s.handle = patch.handle ? handleOf(patch.handle) : previousHandle;
        saveLocal(db);
      }
      return Promise.resolve(s || null);
    },
    listProjects: function () { return Promise.resolve(loadLocal().projects); },
    createProject: function (project) {
      var db = loadLocal();
      project.id = uid("room");
      project.createdAt = new Date().toISOString();
      db.projects.push(project);
      saveLocal(db);
      return Promise.resolve(project);
    },
    listMessages: function () { return Promise.resolve(loadLocal().messages); },
    // بحث Ctrl+K: أحدث رسائل كل الغرف بحد معلن، من نفس البيانات
    // المحلية هنا، ومن نفس جلسة Supabase وRLS في النسخة الخادمية.
    listSearchMessages: function (limit) {
      var cap = Math.max(1, Math.min(2000, Number(limit) || 2000));
      var sorted = loadLocal().messages.slice().sort(function (a, b) {
        return String(b.createdAt).localeCompare(String(a.createdAt)) ||
          String(b.id).localeCompare(String(a.id));
      });
      return Promise.resolve(sorted.slice(0, cap));
    },
    createMessage: function (msg) {
      var guard = messageSeatGuard(msg);
      if (guard) return Promise.reject(guard);
      var db = loadLocal();
      msg.id = uid("msg");
      msg.createdAt = new Date().toISOString();
      db.messages.push(msg);
      saveLocal(db);
      return Promise.resolve(msg);
    },
    // الوضع المحلي لا يملك bucket خاصًا ولا يستطيع تمرير ملف
    // لInstinct؛ نرجع مرجعًا محليًا معلنًا ولا ندّعي رفعًا.
    uploadVisualEvidence: function (file, meta) {
      var digest = String((meta && meta.sha256) || "").replace(/^sha256:/, "");
      return Promise.resolve({
        ref: "local-visual:" + digest + "/" + encodeURIComponent(file.name || "screenshot"),
        localOnly: true,
        warning: "وضع محلي تجريبي: المعاينة والmanifest فقط، لا رفع خاص ولا مرفق Instinct مثبت."
      });
    },
    deleteVisualEvidence: function () { return Promise.resolve(true); },
    // الوضع المحلي لا bucket خاص فيه: لا رابط موقع ولا ادعاء عرض
    // من تخزين؛ الواجهة تعلن ذلك بدل صورة مكسورة صامتة.
    getAttachmentSignedUrl: function () {
      return Promise.reject(new Error(
        "attachment_signed_url_local_only: الوضع المحلي التجريبي لا يملك bucket خاصًا؛ المرفق مسجل كmanifest فقط هنا."));
    },
    listRoomArtifactRegistry: function (roomId) {
      return Promise.resolve({
        status: "unavailable", roomId: roomId || "",
        families: [], versions: [], reviews: [], error: "local_mode",
        message: "سجل ملفات الغرفة غير مفعّل في الوضع المحلي؛ المعروض ملفات بطاقات المهام فقط، ولا نسخة تدخل «المعتمد المطبق» بلا سجل."
      });
    },
    getArtifactRegistryContent: function () {
      return Promise.reject(new Error(
        "artifact_registry_local_only: محتوى سجل الملفات غير متاح في الوضع المحلي."));
    },
    getTaskApprovalAvailability: function () { return Promise.resolve(true); },
    getTaskEvidenceAvailability: function () { return Promise.resolve(true); },
    listTaskEvidence: function () {
      var events = (loadLocal().taskEvidence || []).slice().sort(function (a, b) {
        return String(a.occurredAt).localeCompare(String(b.occurredAt)) ||
          String(a.id).localeCompare(String(b.id));
      });
      return Promise.resolve({ available: true, events: events });
    },
    listTasks: function () {
      return Promise.resolve(loadLocal().tasks.map(function (t) {
        return taskWorkflow ? taskWorkflow.defaultsForTask(t) : t;
      }));
    },
    createTask: function (task) {
      var guard = taskSeatGuard(task, false);
      if (guard) return Promise.reject(guard);
      var db = loadLocal();
      var prepared = taskWorkflow
        ? taskWorkflow.prepareNewTask(task, new Date().toISOString())
        : Object.assign({}, task);
      prepared.id = uid("task");
      prepared.createdAt = new Date().toISOString();
      prepared.updatedAt = prepared.createdAt;
      db.tasks.unshift(prepared);
      saveLocal(db);
      return Promise.resolve(prepared);
    },
    updateTask: function (id, patch) {
      var guard = taskSeatGuard(patch, true);
      if (guard) return Promise.reject(guard);
      var db = loadLocal();
      var index = db.tasks.map(function (x) { return x.id; }).indexOf(id);
      if (index === -1) return Promise.resolve(null);
      var current = taskWorkflow ? taskWorkflow.defaultsForTask(db.tasks[index]) : db.tasks[index];
      var scopeKeys = ["title", "description", "criteria", "roomId", "assignee",
        "scopeKind", "workspacePath", "workspaceAccess", "scopeFiles",
        "externalActions", "expectedResult", "reviewerSeatId"];
      var editsScope = scopeKeys.some(function (key) { return key in patch; });
      var next;
      if (taskWorkflow && editsScope) {
        // تعديل تعريف/نطاق/منفذ/مراجع المهمة يبطل اعتماد النسخة
        // السابقة ويوقف الاستلام، تمامًا كما تفعل RPC الخادمية.
        next = taskWorkflow.editScope(current, patch, new Date().toISOString());
      } else {
        next = Object.assign({}, current, patch);
        if (taskWorkflow && patch.status && current.status === "مرفوضة") {
          return Promise.reject(taskWorkflow.workflowError(
            "task_rejected_scope_must_be_edited",
            "المهمة مرفوضة النطاق؛ عدّل نطاقها أولًا لترجع بطاقة اعتماد جديدة."));
        }
        if (taskWorkflow && patch.status === "منجزة" &&
            taskWorkflow.requiresApproval(next) &&
            !(taskWorkflow.approvalGateSatisfied(next) && next.reviewStatus === "go" &&
              next.reviewedArtifactRef === next.artifactRef &&
              next.reviewedArtifactVersion === next.artifactVersion &&
              next.artifactDigest &&
              next.reviewedArtifactDigest === next.artifactDigest &&
              next.reviewedPackageId && next.artifactRef)) {
          return Promise.reject(taskWorkflow.workflowError(
            "independent_review_go_required",
            "مهمة التنفيذ لا تُغلق قبل اعتماد Ali وGO مراجع مستقل على نسخة النتيجة الحالية."));
        }
        if (taskWorkflow && patch.status && patch.status !== "بانتظار الاعتماد" &&
            !taskWorkflow.approvalGateSatisfied(next)) {
          return Promise.reject(taskWorkflow.workflowError(
            "task_not_approved", "المهمة بانتظار اعتماد Ali لنطاقها الحالي."));
        }
        next.updatedAt = new Date().toISOString();
      }
      db.tasks[index] = next;
      saveLocal(db);
      return Promise.resolve(next);
    },
    decideTaskApproval: function (id, decision, expectedScopeVersion, note) {
      var db = loadLocal();
      var index = db.tasks.map(function (x) { return x.id; }).indexOf(id);
      if (index === -1 || !taskWorkflow) return Promise.reject(new Error("المهمة غير موجودة."));
      try {
        db.tasks[index] = taskWorkflow.decideApproval(
          db.tasks[index], decision, expectedScopeVersion, note, new Date().toISOString());
      } catch (err) { return Promise.reject(err); }
      saveLocal(db);
      return Promise.resolve(db.tasks[index]);
    },
    listTaskProposals: function () {
      var proposals = (loadLocal().taskProposals || []).slice().sort(function (a, b) {
        return String(b.createdAt).localeCompare(String(a.createdAt)) ||
          String(b.id).localeCompare(String(a.id));
      });
      return Promise.resolve({ available: true, proposals: proposals });
    },
    listTaskProposalEvidence: function () {
      var events = (loadLocal().taskProposalEvidence || []).slice().sort(function (a, b) {
        return String(a.occurredAt).localeCompare(String(b.occurredAt)) ||
          String(a.id).localeCompare(String(b.id));
      });
      return Promise.resolve({ available: true, events: events });
    },
    decideTaskProposal: function (id, decision, expectedVersion, expectedHash, note) {
      var db = loadLocal();
      if (!Array.isArray(db.taskProposals)) db.taskProposals = [];
      if (!Array.isArray(db.taskProposalEvidence)) db.taskProposalEvidence = [];
      var proposal = db.taskProposals.filter(function (x) { return x.id === id; })[0];
      function reject(code, message) {
        appendLocalProposalEvidence(db, proposal || null, id, "ali_decision",
          "rejected", code, {
            decision: decision,
            proposalVersion: expectedVersion,
            contentHash: expectedHash || "",
            summary: "قرار Ali على الاقتراح رُفض محليًا بالكود " + code +
              "؛ لم تُنشأ مهمة."
          });
        saveLocal(db);
        return Promise.reject(proposalStoreError(code, message));
      }
      if (!proposal) return reject("proposal_not_found", "الاقتراح غير موجود.");
      if (proposal.status === "approved_task_created" && decision === "approve" &&
          Number(expectedVersion) === proposal.proposalVersion &&
          expectedHash === proposal.contentHash && proposal.convertedTaskId) {
        appendLocalProposalEvidence(db, proposal, id, "ali_decision",
          "success", "", {
            decision: "approve",
            summary: "إعادة اعتماد Ali على نفس النسخة والبصمة؛ أُعيدت المهمة الموجودة ولم تُنشأ ثانية."
          });
        appendLocalProposalEvidence(db, proposal, id, "convert",
          "success", "", {
            decision: "approve",
            summary: "تحويل idempotent محلي: نفس بطاقة المهمة السابقة."
          });
        saveLocal(db);
        return Promise.resolve(proposal);
      }
      if (proposal.status !== "awaiting_ali") {
        return reject("proposal_not_awaiting_ali",
          "الاقتراح لم يمرره الرئيس/النائب بعد، فلا قرار لAli عليه الآن.");
      }
      if (proposal.presidentDecision !== "pass" ||
          proposal.presidentReviewedVersion !== proposal.proposalVersion ||
          proposal.presidentReviewedHash !== proposal.contentHash) {
        return reject("proposal_president_pass_mismatch",
          "تمرير الرئيس لا يطابق نسخة الاقتراح وبصمته الحاليتين.");
      }
      if (Number(expectedVersion) !== proposal.proposalVersion ||
          expectedHash !== proposal.contentHash) {
        return reject("proposal_version_mismatch",
          "الاقتراح تغيّر بعد عرضه؛ راجع النسخة والبصمة الحاليتين.");
      }
      if (["approve", "changes", "reject"].indexOf(decision) === -1) {
        return reject("proposal_ali_decision_invalid", "قرار Ali غير معروف.");
      }
      if ((decision === "changes" || decision === "reject") &&
          String(note || "").trim().length < 10) {
        return reject("proposal_decision_note_required",
          "طلب التعديل أو الرفض يحتاج أسبابًا محددة من 10 أحرف على الأقل.");
      }
      var now = new Date().toISOString();
      proposal.aliDecision = decision;
      proposal.aliNote = String(note || "").trim();
      proposal.aliReviewedVersion = proposal.proposalVersion;
      proposal.aliReviewedHash = proposal.contentHash;
      proposal.aliDecidedAt = now;
      proposal.updatedAt = now;
      if (decision !== "approve") {
        proposal.status = decision === "changes"
          ? "ali_changes_requested" : "ali_rejected";
        appendLocalProposalEvidence(db, proposal, id, "ali_decision",
          "success", "", {
            decision: decision,
            summary: decision === "changes"
              ? "Ali طلب تعديل الاقتراح بأسباب مسجلة؛ لم تُنشأ مهمة وأي تعديل يعيد مراجعة الرئيس."
              : "Ali رفض الاقتراح بأسباب مسجلة؛ لم تُنشأ مهمة."
          });
        saveLocal(db);
        return Promise.resolve(proposal);
      }
      var task = db.tasks.filter(function (x) {
        return x.sourceProposalId === proposal.id;
      })[0];
      if (!task) {
        task = {
          id: uid("task"),
          roomId: proposal.roomId,
          title: proposal.title,
          description: [
            "الهدف: " + proposal.goal,
            "لماذا الآن: " + proposal.whyNow,
            proposal.description,
            "خطة artifact: " + proposal.artifactPlan,
            "المخاطر: " + proposal.risks,
            "الصلاحيات المطلوبة: " + proposal.permissionsNeeded,
            "التكلفة: " + proposal.costEstimate +
              " — الوقت: " + proposal.timeEstimate,
            "الاعتماديات: " + proposal.dependencies,
            "الأدلة/المصادر: " + proposal.evidenceSources,
            "ما لم يُثبت بعد: " + proposal.unknowns,
            "شروط الإيقاف: " + proposal.stopConditions
          ].join("\n\n"),
          criteria: proposal.acceptanceCriteria,
          status: "مسندة",
          assignee: proposal.executorSeatId,
          scopeKind: proposal.scopeKind,
          workspacePath: proposal.workspacePath || "",
          workspaceAccess: proposal.workspaceAccess || "none",
          scopeFiles: proposal.scopeFiles || "",
          externalActions: proposal.externalActions || "",
          expectedResult: proposal.expectedResult,
          reviewerSeatId: proposal.reviewerSeatId,
          scopeVersion: 1,
          approvalStatus: proposal.scopeKind === "execution"
            ? "approved" : "not_required",
          approvedScopeVersion: proposal.scopeKind === "execution" ? 1 : null,
          approvalNote: "اعتماد Ali لاقتراح " + proposal.id +
            " نسخة " + proposal.proposalVersion +
            " بصمة " + proposal.contentHash +
            " بعد تمرير مراجع البوابة " + proposal.gateReviewerSeatId +
            ". اعتماد هذه المهمة ونطاقها ونسختها فقط؛ لا allow-always.",
          approvalDecidedAt: now,
          sourceProposalId: proposal.id,
          claimedBySeatId: "", claimVersion: 0, claimedAt: null,
          claimExpiresAt: null, artifactRef: "", artifactVersion: "",
          artifactDigest: "", reviewPackageId: "", reviewPackageDigest: "",
          artifactSubmittedBySeatId: "", artifactSubmittedAt: null,
          resultSummary: "", reviewStatus: "not_started",
          reviewedArtifactRef: "", reviewedArtifactVersion: "",
          reviewedArtifactDigest: "", reviewedPackageId: "",
          reviewedPackageDigest: "",
          reviewedBySeatId: "", reviewNote: "", reviewedAt: null,
          createdAt: now, updatedAt: now
        };
        db.tasks.unshift(task);
      }
      proposal.status = "approved_task_created";
      proposal.convertedTaskId = task.id;
      proposal.convertedAt = proposal.convertedAt || now;
      appendLocalProposalEvidence(db, proposal, id, "ali_decision",
        "success", "", {
          decision: "approve", convertedTaskId: task.id,
          summary: "Ali اعتمد الاقتراح كتاسك؛ هذا اعتماد المهمة الواحدة نفسه بلا خطوة مكررة."
        });
      appendLocalProposalEvidence(db, proposal, id, "convert",
        "success", "", {
          decision: "approve", convertedTaskId: task.id,
          summary: "حُوّل الاقتراح محليًا إلى بطاقة مهمة واحدة بنفس النطاق؛ إعادة الاعتماد ترجع نفس البطاقة."
        });
      saveLocal(db);
      return Promise.resolve(proposal);
    },
    // طلب اقتراح تعديل يدوي: Ali يطلب وقت ما يحب، بلا أي دورية.
    // رد العضو عند Muse للفحص أولًا، واللي يعدي بس يطلع Ali.
    listSuggestionRequests: function () {
      var requests = (loadLocal().suggestionRequests || []).slice().sort(function (a, b) {
        return String(b.createdAt).localeCompare(String(a.createdAt)) ||
          String(b.id).localeCompare(String(a.id));
      });
      return Promise.resolve({ available: true, requests: requests });
    },
    createSuggestionRequest: function (input) {
      var guard = activeSeatGuard(input && input.memberSeatId, "suggestion member", false);
      if (guard) return Promise.reject(guard);
      var db = loadLocal();
      if (!Array.isArray(db.suggestionRequests)) db.suggestionRequests = [];
      if (!suggestionRequestsModule) {
        return Promise.reject(new Error("وحدة طلبات الاقتراح غير محملة."));
      }
      var checked = suggestionRequestsModule.validateRequest(
        input, db.seats, db.projects);
      if (!checked.ok) {
        var err = new Error(checked.errors.map(function (e) {
          return e.message;
        }).join(" "));
        err.code = checked.errors[0] && checked.errors[0].code;
        return Promise.reject(err);
      }
      var now = new Date().toISOString();
      var request = Object.assign({}, checked.request, {
        id: uid("suggestion"),
        manual: checked.manual,
        createdBy: "ali",
        requestMessageId: "",
        status: "awaiting_member",
        reply: { problem: "", change: "", benefit: "", costRisk: "",
          evidence: "", needs: "" },
        replyVersion: 0,
        replySourceMessageId: "",
        repliedAt: null,
        presidentDecision: "",
        presidentRecommendation: "",
        presidentNote: "",
        improvedText: "",
        presidentChecks: {},
        presidentReviewedAt: null,
        aliDecision: "",
        aliNote: "",
        aliDecidedAt: null,
        convertedTaskId: "",
        convertedMemoryId: "",
        convertedAt: null,
        createdAt: now,
        updatedAt: now
      });
      db.suggestionRequests.unshift(request);
      saveLocal(db);
      return Promise.resolve(request);
    },
    linkSuggestionRequestMessage: function (id, messageId) {
      var db = loadLocal();
      var request = (db.suggestionRequests || []).filter(function (x) {
        return x.id === id;
      })[0];
      if (!request) return Promise.reject(new Error("suggestion_not_found"));
      request.requestMessageId = messageId || "";
      request.updatedAt = new Date().toISOString();
      saveLocal(db);
      return Promise.resolve(request);
    },
    submitSuggestionReply: function (id, memberSeatId, replyInput) {
      var db = loadLocal();
      var request = (db.suggestionRequests || []).filter(function (x) {
        return x.id === id;
      })[0];
      if (!request) return Promise.reject(new Error("suggestion_not_found"));
      if (request.memberSeatId !== memberSeatId) {
        return Promise.reject(new Error("suggestion_reply_wrong_member"));
      }
      if (["awaiting_member", "president_changes_requested",
        "ali_changes_requested"].indexOf(request.status) === -1) {
        return Promise.reject(new Error("suggestion_not_awaiting_member"));
      }
      var checked = suggestionRequestsModule.validateReply(replyInput);
      if (!checked.ok) {
        return Promise.reject(new Error(checked.errors.map(function (e) {
          return e.message;
        }).join(" ")));
      }
      request.reply = checked.reply;
      request.replyVersion = (request.replyVersion || 0) + 1;
      request.replySourceMessageId = checked.reply.sourceMessageId || "";
      request.repliedAt = new Date().toISOString();
      request.presidentDecision = "";
      request.presidentRecommendation = "";
      request.presidentNote = "";
      request.improvedText = "";
      request.presidentChecks = {};
      request.presidentReviewedAt = null;
      request.aliDecision = "";
      request.aliNote = "";
      request.aliDecidedAt = null;
      request.status = memberSeatId === "muse"
        ? "awaiting_ali" : "awaiting_president";
      request.updatedAt = request.repliedAt;
      saveLocal(db);
      return Promise.resolve(request);
    },
    reviewSuggestionRequest: function (id, reviewInput) {
      var db = loadLocal();
      var request = (db.suggestionRequests || []).filter(function (x) {
        return x.id === id;
      })[0];
      if (!request) return Promise.reject(new Error("suggestion_not_found"));
      if (request.status !== "awaiting_president") {
        return Promise.reject(new Error("suggestion_not_awaiting_president"));
      }
      var checked = suggestionRequestsModule.validatePresidentReview(
        request, reviewInput);
      if (!checked.ok) {
        return Promise.reject(new Error(checked.errors.map(function (e) {
          return e.message;
        }).join(" ")));
      }
      request.presidentDecision = checked.review.decision;
      request.presidentRecommendation = checked.review.recommendation;
      request.presidentNote = checked.review.note;
      request.improvedText = checked.review.improvedText;
      request.presidentChecks = checked.review.checks;
      request.presidentReviewedAt = new Date().toISOString();
      request.status = checked.review.decision === "pass" ? "awaiting_ali"
        : checked.review.decision === "changes"
          ? "president_changes_requested" : "president_rejected";
      request.updatedAt = request.presidentReviewedAt;
      saveLocal(db);
      return Promise.resolve(request);
    },
    decideSuggestionRequest: function (id, decision, note, expectedReplyVersion) {
      var db = loadLocal();
      var request = (db.suggestionRequests || []).filter(function (x) {
        return x.id === id;
      })[0];
      if (!request) return Promise.reject(new Error("suggestion_not_found"));
      if (request.status === "approved" && decision === "approve" &&
          Number(expectedReplyVersion) === request.replyVersion) {
        return Promise.resolve(request);
      }
      if (Number(expectedReplyVersion) !== request.replyVersion) {
        return Promise.reject(new Error("suggestion_reply_version_mismatch"));
      }
      var checked = suggestionRequestsModule.validateAliDecision(
        request, decision, note);
      if (!checked.ok) {
        return Promise.reject(new Error(checked.errors.map(function (e) {
          return e.message;
        }).join(" ")));
      }
      request.aliDecision = decision;
      request.aliNote = checked.note;
      request.aliDecidedAt = new Date().toISOString();
      request.status = decision === "approve" ? "approved"
        : decision === "changes" ? "ali_changes_requested" : "ali_rejected";
      request.updatedAt = request.aliDecidedAt;
      saveLocal(db);
      return Promise.resolve(request);
    },
    convertSuggestionRequest: function (id) {
      var db = loadLocal();
      if (!Array.isArray(db.suggestionRequests)) db.suggestionRequests = [];
      if (!Array.isArray(db.roomMemory)) db.roomMemory = [];
      var request = db.suggestionRequests.filter(function (x) {
        return x.id === id;
      })[0];
      if (!request) return Promise.reject(new Error("suggestion_not_found"));
      if (request.convertedAt) return Promise.resolve(request);
      if (request.status !== "approved") {
        return Promise.reject(new Error("suggestion_not_approved"));
      }
      var plan = suggestionRequestsModule.conversionPlan(request);
      var now = new Date().toISOString();
      if (plan.type === "room_memory") {
        var memory = db.roomMemory.filter(function (x) {
          return x.sourceSuggestionId === request.id;
        })[0];
        if (!memory) {
          memory = {
            id: uid("mem"),
            roomId: plan.roomId,
            kind: plan.memoryKind,
            body: plan.body,
            sourceMessageId: request.replySourceMessageId || "",
            sourceSuggestionId: request.id,
            status: "approved",
            proposedBy: plan.proposedBy,
            presidentReviewNote: plan.presidentNote || null,
            presidentRecommendation: plan.presidentRecommendation,
            presidentReviewedBy: plan.presidentRecommendation ? "muse" : "",
            presidentReviewedAt: plan.presidentRecommendation
              ? request.presidentReviewedAt : null,
            origin: "team_proposal",
            sourceQuote: null,
            recordedBy: "",
            recordedAt: null,
            createdAt: now,
            decidedAt: now
          };
          db.roomMemory.unshift(memory);
        }
        request.convertedMemoryId = memory.id;
      } else {
        var task = db.tasks.filter(function (x) {
          return x.sourceSuggestionId === request.id;
        })[0];
        if (!task) {
          task = taskWorkflow
            ? taskWorkflow.prepareNewTask(plan.task, now)
            : Object.assign({}, plan.task);
          task.id = uid("task");
          task.sourceSuggestionId = request.id;
          task.createdAt = now;
          task.updatedAt = now;
          db.tasks.unshift(task);
        }
        request.convertedTaskId = task.id;
      }
      request.convertedAt = now;
      request.updatedAt = now;
      saveLocal(db);
      return Promise.resolve(request);
    },
    claimTask: function (id, seatId, leaseSeconds) {
      var db = loadLocal();
      var index = db.tasks.map(function (x) { return x.id; }).indexOf(id);
      if (index === -1 || !taskWorkflow) return Promise.reject(new Error("المهمة غير موجودة."));
      try {
        db.tasks[index] = taskWorkflow.claimTask(db.tasks[index], seatId, leaseSeconds, new Date());
        appendLocalTaskEvidence(db, db.tasks[index], seatId, "claim", "success", "", {
          summary: "استلام مهمة نجح بقفل lease محلي."
        });
      } catch (err) {
        appendLocalTaskEvidence(db, db.tasks[index], seatId, "claim", "rejected",
          err.code || "claim_rejected", { summary: "استلام مهمة رُفض في الوضع المحلي." });
        saveLocal(db);
        return Promise.reject(err);
      }
      saveLocal(db);
      return Promise.resolve(db.tasks[index]);
    },
    submitTaskArtifact: function (id, seatId, claimVersion, artifact) {
      var db = loadLocal();
      var index = db.tasks.map(function (x) { return x.id; }).indexOf(id);
      if (index === -1 || !taskWorkflow) return Promise.reject(new Error("المهمة غير موجودة."));
      try {
        db.tasks[index] = taskWorkflow.submitArtifact(
          db.tasks[index], seatId, claimVersion, artifact, new Date());
        appendLocalTaskEvidence(db, db.tasks[index], seatId, "submit", "success", "", {
          claimVersion: claimVersion,
          artifactRef: artifact && artifact.artifactRef,
          artifactVersion: artifact && artifact.artifactVersion,
          artifactDigest: artifact && artifact.artifactDigest,
          summary: "تسليم نتيجة مهمة نجح في الوضع المحلي."
        });
      } catch (err) {
        appendLocalTaskEvidence(db, db.tasks[index], seatId, "submit", "rejected",
          err.code || "submit_rejected", {
            claimVersion: claimVersion,
            artifactRef: artifact && artifact.artifactRef,
            artifactVersion: artifact && artifact.artifactVersion,
            artifactDigest: artifact && artifact.artifactDigest,
            packageId: artifact && artifact.packageId,
            packageDigest: artifact && artifact.packageDigest,
            summary: "تسليم نتيجة مهمة رُفض في الوضع المحلي."
          });
        saveLocal(db);
        return Promise.reject(err);
      }
      saveLocal(db);
      return Promise.resolve(db.tasks[index]);
    },
    // تسجيل حزمة مراجعة محليًا (وضع تجريبي فقط؛ على Supabase
    // التسجيل عبر الجسر وRPC service_role وحده). البصمة محسوبة
    // من المولّد على النص القانوني؛ هنا تُربط بحدث أدلة لا يُعدل.
    registerReviewPackage: function (id, generatingSeatId, packageDigest) {
      var db = loadLocal();
      var index = db.tasks.map(function (x) { return x.id; }).indexOf(id);
      if (index === -1 || !taskWorkflow) return Promise.reject(new Error("المهمة غير موجودة."));
      var task = taskWorkflow.defaultsForTask(db.tasks[index]);
      try {
        if (!task.artifactRef || !taskWorkflow.validArtifactDigest(task.artifactDigest)) {
          throw taskWorkflow.workflowError("artifact_digest_required",
            "لا حزمة مراجعة قبل تسليم artifact ببصمة محتوى.");
        }
        if (!taskWorkflow.validArtifactDigest(packageDigest)) {
          throw taskWorkflow.workflowError("review_package_digest_mismatch",
            "بصمة الحزمة لازم تكون sha256:<64 hex> على نصها القانوني.");
        }
        if (generatingSeatId && generatingSeatId === task.artifactSubmittedBySeatId) {
          throw taskWorkflow.workflowError("review_package_generator_is_executor",
            "منفذ النتيجة لا يولّد حزمة مراجعتها بنفسه.");
        }
      } catch (err) {
        appendLocalTaskEvidence(db, task, generatingSeatId,
          "review_package_generated", "rejected", err.code || "rejected", {
            packageDigest: packageDigest || "",
            summary: "توليد حزمة مراجعة رُفض في الوضع المحلي."
          });
        saveLocal(db);
        return Promise.reject(err);
      }
      var packageId = (window.crypto && window.crypto.randomUUID)
        ? window.crypto.randomUUID()
        : "00000000-0000-4000-8000-" +
          String(Date.now()).slice(-12).padStart(12, "0");
      task.reviewPackageId = packageId;
      task.reviewPackageDigest = packageDigest;
      db.tasks[index] = task;
      var event = appendLocalTaskEvidence(db, task, generatingSeatId,
        "review_package_generated", "success", "", {
          packageId: packageId,
          packageDigest: packageDigest,
          summary: "سُجلت حزمة مراجعة ببصمة قانونية على artifact الحالي."
        });
      saveLocal(db);
      return Promise.resolve({
        packageId: packageId,
        packageDigest: packageDigest,
        artifactDigest: task.artifactDigest,
        generatingSeatId: generatingSeatId,
        generatedAt: event.occurredAt,
        evidenceEventId: event.id
      });
    },
    reviewTask: function (id, reviewerSeatId, decision, artifact, note) {
      var db = loadLocal();
      var index = db.tasks.map(function (x) { return x.id; }).indexOf(id);
      if (index === -1 || !taskWorkflow) return Promise.reject(new Error("المهمة غير موجودة."));
      try {
        // حزمة غير مسجلة في سجل الأدلة المحلي لا تُقبل، حتى لو
        // شكل معرّفها وبصمتها سليم؛ المعدلة بصمتها لا تطابق الحدث.
        var currentTask = taskWorkflow.defaultsForTask(db.tasks[index]);
        if (taskWorkflow.validArtifactDigest(currentTask.artifactDigest) &&
            artifact && artifact.packageId) {
          var registered = (db.taskEvidence || []).some(function (event) {
            return event.action === "review_package_generated" &&
              event.outcome === "success" &&
              event.taskId === id &&
              event.packageId === artifact.packageId &&
              event.packageDigest === artifact.packageDigest &&
              event.artifactDigest === currentTask.artifactDigest &&
              event.scopeVersion === currentTask.scopeVersion;
          });
          if (!registered) {
            var anyPackage = (db.taskEvidence || []).some(function (event) {
              return event.action === "review_package_generated" &&
                event.packageId === artifact.packageId;
            });
            throw taskWorkflow.workflowError(
              anyPackage ? "review_package_digest_mismatch"
                : "review_package_not_registered",
              anyPackage
                ? "بصمة الحزمة لا تطابق الحزمة المسجلة؛ الحزمة معدلة بعد التوليد أو على artifact آخر."
                : "حزمة المراجعة غير مسجلة بحدث review_package_generated.");
          }
        }
        db.tasks[index] = taskWorkflow.reviewArtifact(
          db.tasks[index], reviewerSeatId, decision, artifact, note, new Date());
        appendLocalTaskEvidence(db, db.tasks[index], reviewerSeatId, "review", "success", "", {
          decision: decision,
          artifactRef: artifact && artifact.artifactRef,
          artifactVersion: artifact && artifact.artifactVersion,
          artifactDigest: artifact && artifact.artifactDigest,
          packageId: artifact && artifact.packageId,
          packageDigest: artifact && artifact.packageDigest,
          summary: "مراجعة مهمة نجحت في الوضع المحلي."
        });
      } catch (err) {
        appendLocalTaskEvidence(db, db.tasks[index], reviewerSeatId, "review", "rejected",
          err.code || "review_rejected", {
            decision: decision,
            artifactRef: artifact && artifact.artifactRef,
            artifactVersion: artifact && artifact.artifactVersion,
            artifactDigest: artifact && artifact.artifactDigest,
            packageId: artifact && artifact.packageId,
            packageDigest: artifact && artifact.packageDigest,
            summary: "مراجعة مهمة رُفضت في الوضع المحلي."
          });
        saveLocal(db);
        return Promise.reject(err);
      }
      saveLocal(db);
      return Promise.resolve(db.tasks[index]);
    },
    listResponses: function () { return Promise.resolve(loadLocal().responses); },
    createResponse: function () {
      return Promise.reject(new Error(
        "external_response_historical_only: إدخال رد خارجي جديد مقفول؛ السجل التاريخي للقراءة فقط."));
    },
    updateResponse: function (id, patch) {
      var db = loadLocal();
      var r = db.responses.filter(function (x) { return x.id === id; })[0];
      if (r) { Object.assign(r, patch); saveLocal(db); }
      return Promise.resolve(r || null);
    },
    listDecisions: function () { return Promise.resolve(loadLocal().decisions); },
    createDecision: function (decision) {
      var db = loadLocal();
      decision.id = uid("dec");
      decision.createdAt = new Date().toISOString();
      db.decisions.unshift(decision);
      saveLocal(db);
      return Promise.resolve(decision);
    },
    listActivity: function () { return Promise.resolve(loadLocal().activity); },
    logActivity: function (actor, action, details, roomId) {
      var db = loadLocal();
      var entry = {
        id: uid("act"), actor: actor, action: action, details: details,
        roomId: roomId || "general", createdAt: new Date().toISOString()
      };
      db.activity.unshift(entry);
      saveLocal(db);
      return Promise.resolve(entry);
    },
    listDiscussions: function () { return Promise.resolve(loadLocal().discussions || []); },
    createDiscussion: function (session) {
      var guard = discussionSeatGuard(session);
      if (guard) return Promise.reject(guard);
      var db = loadLocal();
      if (!Array.isArray(db.discussions)) db.discussions = [];
      session.id = uid("disc");
      session.createdAt = new Date().toISOString();
      session.updatedAt = session.createdAt;
      db.discussions.unshift(session);
      saveLocal(db);
      return Promise.resolve(session);
    },
    updateDiscussion: function (id, patch) {
      var db = loadLocal();
      var d = (db.discussions || []).filter(function (x) { return x.id === id; })[0];
      if (!d) return Promise.resolve(null);
      if (d.status === "cancelled") {
        var changesCancelled = ("status" in patch && patch.status !== "cancelled") ||
          ("currentRound" in patch && patch.currentRound !== d.currentRound) ||
          ("skipped" in patch && JSON.stringify(patch.skipped || []) !== JSON.stringify(d.skipped || [])) ||
          ("synthesis" in patch && patch.synthesis !== d.synthesis) ||
          ("decision" in patch && patch.decision !== d.decision) ||
          ("decisionNote" in patch && patch.decisionNote !== d.decisionNote);
        if (changesCancelled) return Promise.reject(new Error("discussion_cancelled"));
        return Promise.resolve(d);
      }
      if (patch.status === "cancelled" &&
          (d.status === "approved" || d.status === "rejected")) {
        return Promise.reject(new Error("discussion_not_cancellable"));
      }
      Object.assign(d, patch);
      if (d.status === "cancelled") d.cancelledAt = d.cancelledAt || new Date().toISOString();
      else if ("status" in patch) d.cancelledAt = null;
      d.updatedAt = new Date().toISOString();
      saveLocal(db);
      return Promise.resolve(d);
    },
    cancelDiscussion: function (id) {
      var db = loadLocal();
      var d = (db.discussions || []).filter(function (x) { return x.id === id; })[0];
      if (!d) return Promise.reject(new Error("discussion_not_found"));
      if (d.status === "cancelled") return Promise.resolve(d);
      if (d.status === "approved" || d.status === "rejected") {
        return Promise.reject(new Error("discussion_not_cancellable"));
      }
      d.status = "cancelled";
      d.cancelledAt = d.cancelledAt || new Date().toISOString();
      d.updatedAt = new Date().toISOString();
      saveLocal(db);
      return Promise.resolve(d);
    },
    listDiscussionReplies: function () { return Promise.resolve(loadLocal().discussionReplies || []); },
    createDiscussionReply: function (reply) {
      var guard = activeSeatGuard(reply && reply.seatId, "discussion reply seat", false);
      if (guard) return Promise.reject(guard);
      var db = loadLocal();
      var session = (db.discussions || []).filter(function (x) {
        return x.id === reply.sessionId;
      })[0];
      if (!session) return Promise.reject(new Error("discussion_not_found"));
      if (session.status === "cancelled") {
        return Promise.reject(new Error("discussion_cancelled"));
      }
      if (!Array.isArray(db.discussionReplies)) db.discussionReplies = [];
      var existing = db.discussionReplies.filter(function (r) {
        return r.sessionId === reply.sessionId && r.round === reply.round && r.seatId === reply.seatId;
      })[0];
      if (existing) {
        existing.body = reply.body;
        existing.roomId = reply.roomId;
        existing.updatedAt = new Date().toISOString();
        saveLocal(db);
        return Promise.resolve(existing);
      }
      reply.id = uid("drep");
      reply.createdAt = new Date().toISOString();
      reply.updatedAt = reply.createdAt;
      db.discussionReplies.push(reply);
      saveLocal(db);
      return Promise.resolve(reply);
    },
    // ذاكرة الغرفة الموثقة: اقتراح الفريق pending_president لمراجعة
    // Muse أولًا، ثم pending_ali بعد تمريره؛ اقتراح Muse نفسه
    // pending_ali بلا مراجعة ذاتية. اعتماد Ali وحده يجعلها approved
    // فتدخل سياق الصحيان، وإضافته المباشرة الاستثنائية معتمدة فورًا.
    listRoomMemory: function (roomId) {
      var items = loadLocal().roomMemory || [];
      return Promise.resolve(roomId
        ? items.filter(function (m) { return m.roomId === roomId; })
        : items);
    },
    addRoomMemory: function (item) {
      var db = loadLocal();
      if (!Array.isArray(db.roomMemory)) db.roomMemory = [];
      item.id = uid("mem");
      item.createdAt = new Date().toISOString();
      item.presidentReviewNote = item.presidentReviewNote || null;
      item.presidentRecommendation = item.presidentRecommendation || null;
      item.presidentReviewedBy = item.presidentReviewedBy || "";
      item.presidentReviewedAt = item.presidentReviewedAt || null;
      item.origin = item.origin || "team_proposal";
      item.sourceQuote = item.sourceQuote || null;
      item.recordedBy = item.recordedBy || "";
      item.recordedAt = item.recordedAt || null;
      item.decidedAt = item.status === "approved" ? item.createdAt : null;
      db.roomMemory.unshift(item);
      saveLocal(db);
      return Promise.resolve(item);
    },
    updateRoomMemoryStatus: function (id, status) {
      var db = loadLocal();
      var m = (db.roomMemory || []).filter(function (x) { return x.id === id; })[0];
      if (m) {
        m.status = status;
        m.decidedAt = ["approved", "ali_rejected", "president_rejected"]
          .indexOf(status) !== -1 ? new Date().toISOString() : null;
        saveLocal(db);
      }
      return Promise.resolve(m || null);
    },
    deleteRoomMemory: function (id, roomId) {
      var db = loadLocal();
      var matches = (db.roomMemory || []).filter(function (x) {
        return x.id === id && (!roomId || x.roomId === roomId);
      });
      if (matches.length !== 1) {
        return Promise.reject(new Error(
          "room_memory_delete_count_" + matches.length +
          ": لم يُحذف أي عنصر؛ المتوقع صف واحد بالضبط في الغرفة الحالية، والموجود " +
          matches.length + ". حدّث القائمة وحاول من البطاقة الصحيحة."));
      }
      db.roomMemory = (db.roomMemory || []).filter(function (x) {
        return !(x.id === id && (!roomId || x.roomId === roomId));
      });
      saveLocal(db);
      return Promise.resolve({
        deleted: true, count: 1, id: id, roomId: matches[0].roomId || roomId || ""
      });
    },
    subscribeRoomMemory: function () { return null; },
    subscribeMessages: function () {
      // الوضع المحلي التجريبي بلا خادم: لا اشتراك لحظي ولا ادعاء به.
      return null;
    },
    listDeliveries: function () { return Promise.resolve([]); },
    subscribeDeliveries: function () { return null; },
    invokeGeminiDispatch: function () {
      return Promise.resolve({ skipped: "local-mode" });
    },
    stopAgentSessions: function () { return Promise.resolve(0); },
    reset: function () {
      localStorage.removeItem(LS_KEY);
      localStorage.removeItem(LS_KEY_V1);
      loadLocal();
      return Promise.resolve();
    }
  };

  // ---------- SupabaseStore: نفس الواجهة، بعد تسجيل الدخول ----------
  // يتطلب: config.js فيه supabaseUrl وsupabaseAnonKey، وتحميل supabase-js
  // من CDN، وتسجيل دخول Ali (RLS في schema.sql يمنع غير المسجلين تمامًا).
  // ملحوظة أمان: anon/publishable key عام بطبيعته ويحميه RLS؛
  // service_role ومفتاح Gemini لا يوضعان هنا ولا في أي ملف واجهة أبدًا.
  // كل دالة ترجع نفس شكل LocalStore بالضبط (roomId لا project_id إلخ)
  // حتى لا تعرف الواجهة الفرق بين الوضعين.
  function makeSupabaseStore(client) {
    function rows(promise) {
      return promise.then(function (res) {
        if (res.error) throw res.error;
        return res.data || [];
      });
    }
    function one(promise) {
      return promise.then(function (res) {
        if (res.error) throw res.error;
        var row = Array.isArray(res.data) ? res.data[0] : res.data;
        if (!row) throw new Error("لم يرجع الخادم أي صف. تحقق من تسجيل الدخول وصلاحيات RLS.");
        return row;
      });
    }
    function seatFromRow(r) {
      return {
        id: r.id, name: r.name, handle: r.handle || handleOf(r.name), role: r.role,
        department: r.department || "", connection: r.connection_status,
        connectionLabel: r.connection_label, method: r.method || "browser",
        contact: r.contact || "", color: r.color || "#6d5ba8",
        enabled: r.enabled !== false, note: r.note || ""
      };
    }
    function seatToRow(s) {
      return {
        name: s.name, handle: handleOf(s.handle || s.name), role: s.role,
        department: s.department || "", connection_status: s.connection,
        connection_label: s.connectionLabel, method: s.method,
        contact: s.contact || "", color: s.color, enabled: s.enabled !== false,
        note: s.note || ""
      };
    }
    function projectFromRow(r) {
      return {
        id: r.id, name: r.name, description: r.description || "", goal: r.goal || "",
        rules: r.rules || "", status: r.status, createdAt: r.created_at
      };
    }
    function messageFromRow(r) {
      return {
        id: r.id, roomId: r.project_id, senderType: r.sender_type,
        senderId: r.sender_seat_id || r.sender_type, senderName: r.sender_name,
        body: r.body, recipients: r.recipients || [], mentions: r.mentions || [],
        routingStatus: r.routing_status || "", createdAt: r.created_at,
        hasAttachments: !!r.has_attachments,
        attachments: r.attachments || null,
        visualRequired: !!r.visual_required,
        visualEvidence: r.visual_evidence || null
      };
    }
    function deliveryFromRow(r) {
      return {
        id: r.id, messageId: r.message_id, seatId: r.seat_id,
        status: r.status, adapter: r.adapter || "none",
        attempts: r.attempts || 0, lastError: r.last_error || "",
        notifiedAt: r.notified_at || "", repliedAt: r.replied_at || "",
        replyMessageId: r.reply_message_id || "",
        // سطر الاستلام النظامي: null صف قديم قبل التفعيل، و[]
        // صف جديد بلا حدث بعد (بانتظار)، وقائمة أحداث خادمية
        // لكل مرفق. التمييز بين null و[] مقصود ولا يُطمس هنا.
        attachmentReceipts: r.attachment_receipts === undefined
          ? null : r.attachment_receipts,
        createdAt: r.created_at, updatedAt: r.updated_at
      };
    }
    function taskFromRow(r) {
      var task = {
        id: r.id, roomId: r.project_id, title: r.title,
        description: r.description || "", criteria: r.acceptance_criteria || "",
        status: r.status, assignee: r.assignee_seat_id || "", createdAt: r.created_at,
        updatedAt: r.updated_at || null,
        // قبل ترحيل task-approvals.sql تغيب هذه الأعمدة؛ القيم
        // الافتراضية داخلية آمنة ولا تدّعي اعتمادًا أو قفلًا سابقًا.
        scopeKind: r.scope_kind || "internal",
        workspacePath: r.workspace_path || "",
        workspaceAccess: r.workspace_access || "none",
        scopeFiles: r.scope_files || "",
        externalActions: r.external_actions || "",
        expectedResult: r.expected_result || "",
        reviewerSeatId: r.reviewer_seat_id || "",
        scopeVersion: r.scope_version || 1,
        approvalStatus: r.approval_status || "not_required",
        approvedScopeVersion: r.approved_scope_version == null ? null : r.approved_scope_version,
        approvalNote: r.approval_note || "",
        approvalDecidedAt: r.approval_decided_at || null,
        claimedBySeatId: r.claimed_by_seat_id || "",
        claimVersion: r.claim_version || 0,
        claimedAt: r.claimed_at || null,
        claimExpiresAt: r.claim_expires_at || null,
        artifactRef: r.artifact_ref || "",
        artifactVersion: r.artifact_version || "",
        artifactDigest: r.artifact_digest || "",
        artifactContent: r.artifact_content || "",
        reviewPackageId: r.review_package_id || "",
        reviewPackageDigest: r.review_package_digest || "",
        artifactSubmittedBySeatId: r.artifact_submitted_by_seat_id || "",
        artifactSubmittedAt: r.artifact_submitted_at || null,
        resultSummary: r.result_summary || "",
        reviewStatus: r.review_status || "not_started",
        reviewedArtifactRef: r.reviewed_artifact_ref || "",
        reviewedArtifactVersion: r.reviewed_artifact_version || "",
        reviewedArtifactDigest: r.reviewed_artifact_digest || "",
        reviewedPackageId: r.reviewed_package_id || "",
        reviewedPackageDigest: r.reviewed_package_digest || "",
        reviewedBySeatId: r.reviewed_by_seat_id || "",
        reviewNote: r.review_note || "",
        reviewedAt: r.reviewed_at || null,
        createdBySeatId: r.created_by_seat_id || "",
        distributedBySeatId: r.distributed_by_seat_id || "",
        distributionKind: r.distribution_kind || "ali",
        dueAt: r.due_at || null,
        suggestedLeaseSeconds: r.suggested_lease_seconds || null,
        stopConditions: r.stop_conditions || "",
        evidenceRequired: r.evidence_required || "",
        cancelledAt: r.cancelled_at || null,
        cancellationReason: r.cancellation_reason || "",
        sourceProposalId: r.source_proposal_id || "",
        visualRequired: !!r.visual_required,
        visualEvidence: r.visual_evidence || null,
        visualSeenBySeatId: r.visual_seen_by_seat_id || "",
        visualSeenSha256: r.visual_seen_sha256 || "",
        visualSeenAt: r.visual_seen_at || null,
        approvalMigrationApplied: Object.prototype.hasOwnProperty.call(r, "scope_kind")
      };
      return taskWorkflow ? taskWorkflow.defaultsForTask(task) : task;
    }
    var taskApprovalAvailability = null;
    function isMissingTaskApprovalMigration(err) {
      var raw = String((err && (err.message || err.details || err.hint)) || err || "");
      return /create_hq_task|update_hq_task_scope|decide_hq_task_approval|update_hq_task_status|claim_hq_task|scope_kind|PGRST202|42P01|42703|does not exist|schema cache/i.test(raw);
    }
    function rpcTask(name, args) {
      if (!client || typeof client.rpc !== "function") {
        return Promise.reject(new Error("RPC غير متاحة في عميل Supabase."));
      }
      return client.rpc(name, args).then(function (res) {
        if (res.error) throw res.error;
        var row = Array.isArray(res.data) ? res.data[0] : res.data;
        if (!row) throw new Error("لم ترجع RPC المهمة أي صف.");
        return taskFromRow(row);
      });
    }
    function taskScopeArgs(task) {
      return {
        p_scope_kind: task.scopeKind || "internal",
        p_workspace_path: task.workspacePath || "",
        p_workspace_access: task.workspaceAccess || "none",
        p_scope_files: task.scopeFiles || "",
        p_external_actions: task.externalActions || "",
        p_expected_result: task.expectedResult || "",
        p_reviewer_seat_id: task.reviewerSeatId || null
      };
    }
    function responseFromRow(r) {
      return {
        id: r.id, roomId: r.project_id, taskId: r.task_id, seatId: r.seat_id,
        body: r.body, status: r.status, mergedToChat: !!r.merged_to_chat,
        createdAt: r.created_at
      };
    }
    function decisionFromRow(r) {
      return {
        id: r.id, roomId: r.project_id, responseId: r.response_id, taskId: r.task_id,
        decision: r.decision, note: r.note || "", createdAt: r.created_at
      };
    }
    function activityFromRow(r) {
      return {
        id: String(r.id), actor: r.actor, action: r.action, details: r.details || "",
        roomId: r.project_id || "general", createdAt: r.created_at
      };
    }
    function taskEvidenceFromRow(r) {
      return {
        id: r.id,
        taskId: r.task_id || "",
        attemptedTaskId: r.attempted_task_id || r.task_id || "",
        roomId: r.project_id || "",
        actorSeatId: r.actor_seat_id || "",
        actorLabel: r.actor_label || "",
        action: r.action || "",
        outcome: r.outcome || "",
        errorCode: r.error_code || "",
        decision: r.decision || "",
        scopeVersion: r.scope_version == null ? null : r.scope_version,
        claimVersion: r.claim_version == null ? null : r.claim_version,
        artifactRef: r.artifact_ref || "",
        artifactVersion: r.artifact_version || "",
        artifactDigest: r.artifact_digest || "",
        packageId: r.package_id || "",
        packageDigest: r.package_digest || "",
        summary: r.summary || "",
        occurredAt: r.occurred_at || ""
      };
    }
    function isMissingTaskEvidenceMigration(err) {
      var raw = String((err && (err.message || err.details || err.hint)) || err || "");
      return /task_evidence_events|record_hq_task_evidence|PGRST202|42P01|42703|does not exist|schema cache/i.test(raw);
    }
    function proposalFromRow(r) {
      return {
        id: r.id,
        clientRequestId: r.client_request_id || "",
        roomId: r.project_id,
        proposerSeatId: r.proposer_seat_id,
        title: r.title || "",
        goal: r.goal || "",
        whyNow: r.why_now || "",
        description: r.description || "",
        acceptanceCriteria: r.acceptance_criteria || "",
        scopeKind: r.scope_kind || "internal",
        workspacePath: r.workspace_path || "",
        workspaceAccess: r.workspace_access || "none",
        scopeFiles: r.scope_files || "",
        externalActionMode: r.external_action_mode || "none",
        externalActions: r.external_actions || "",
        expectedResult: r.expected_result || "",
        artifactPlan: r.artifact_plan || "",
        executorSeatId: r.executor_seat_id || "",
        reviewerSeatId: r.reviewer_seat_id || "",
        gateReviewerSeatId: r.gate_reviewer_seat_id || "",
        risks: r.risks || "",
        permissionsNeeded: r.permissions_needed || "",
        costEstimate: r.cost_estimate || "",
        timeEstimate: r.time_estimate || "",
        dependencies: r.dependencies || "",
        evidenceSources: r.evidence_sources || "",
        unknowns: r.unknowns || "",
        stopConditions: r.stop_conditions || "",
        noAllowAlwaysAck: !!r.no_allow_always_ack,
        status: r.status || "awaiting_president",
        proposalVersion: r.proposal_version || 1,
        contentHash: r.content_hash || "",
        duplicateFingerprint: r.duplicate_fingerprint || "",
        automatedChecks: Array.isArray(r.automated_checks) ? r.automated_checks : [],
        presidentDecision: r.president_decision || "",
        presidentChecklist: Array.isArray(r.president_checklist)
          ? r.president_checklist : [],
        presidentNote: r.president_note || "",
        presidentReviewedVersion: r.president_reviewed_version == null
          ? null : r.president_reviewed_version,
        presidentReviewedHash: r.president_reviewed_hash || "",
        presidentReviewedAt: r.president_reviewed_at || null,
        origin: r.origin || "team_proposal",
        sourceQuote: r.source_quote || null,
        recordedBy: r.recorded_by || "",
        recordedAt: r.recorded_at || null,
        aliDecision: r.ali_decision || "",
        aliNote: r.ali_note || "",
        aliReviewedVersion: r.ali_reviewed_version == null
          ? null : r.ali_reviewed_version,
        aliReviewedHash: r.ali_reviewed_hash || "",
        aliDecidedAt: r.ali_decided_at || null,
        convertedTaskId: r.converted_task_id || "",
        convertedAt: r.converted_at || null,
        visualRequired: !!r.visual_required,
        visualEvidence: r.visual_evidence || null,
        createdAt: r.created_at || "",
        updatedAt: r.updated_at || ""
      };
    }
    function proposalEvidenceFromRow(r) {
      return {
        id: r.id,
        proposalId: r.proposal_id || "",
        attemptedProposalId: r.attempted_proposal_id || r.proposal_id || "",
        roomId: r.project_id || "",
        actorSeatId: r.actor_seat_id || "",
        actorLabel: r.actor_label || "",
        action: r.action || "",
        outcome: r.outcome || "",
        errorCode: r.error_code || "",
        decision: r.decision || "",
        proposalVersion: r.proposal_version == null ? null : r.proposal_version,
        contentHash: r.content_hash || "",
        convertedTaskId: r.converted_task_id || "",
        summary: r.summary || "",
        occurredAt: r.occurred_at || ""
      };
    }
    function suggestionFromRow(r) {
      return {
        id: r.id,
        memberSeatId: r.member_seat_id,
        roomId: r.project_id,
        topic: r.topic || "",
        reason: r.reason || "",
        constraints: r.constraints_text || "",
        kind: r.kind || "internal_task",
        dueAt: r.due_at || null,
        manual: !!r.manual,
        createdBy: r.created_by || "ali",
        requestMessageId: r.request_message_id || "",
        status: r.status || "awaiting_member",
        reply: {
          problem: r.reply_problem || "",
          change: r.reply_change || "",
          benefit: r.reply_benefit || "",
          costRisk: r.reply_cost_risk || "",
          evidence: r.reply_evidence || "",
          needs: r.reply_needs || ""
        },
        replyVersion: r.reply_version || 0,
        replySourceMessageId: r.reply_source_message_id || "",
        repliedAt: r.replied_at || null,
        presidentDecision: r.president_decision || "",
        presidentRecommendation: r.president_recommendation || "",
        presidentNote: r.president_note || "",
        improvedText: r.president_improved_text || "",
        presidentChecks: r.president_checks &&
          typeof r.president_checks === "object" ? r.president_checks : {},
        presidentReviewedAt: r.president_reviewed_at || null,
        aliDecision: r.ali_decision || "",
        aliNote: r.ali_note || "",
        aliDecidedAt: r.ali_decided_at || null,
        convertedTaskId: r.converted_task_id || "",
        convertedMemoryId: r.converted_memory_id || "",
        convertedAt: r.converted_at || null,
        createdAt: r.created_at || "",
        updatedAt: r.updated_at || ""
      };
    }
    function isMissingSuggestionMigration(err) {
      var raw = String((err && (err.message || err.details || err.hint)) || err || "");
      return /suggestion_requests|create_hq_suggestion_request|submit_hq_suggestion_reply|review_hq_suggestion_request|decide_hq_suggestion_request|mark_hq_suggestion_converted|link_hq_suggestion_request_message|PGRST202|42P01|42703|does not exist|schema cache/i.test(raw);
    }
    function suggestionRpc(name, args) {
      if (!client || typeof client.rpc !== "function") {
        return Promise.reject(new Error("RPC غير متاحة في عميل Supabase."));
      }
      return client.rpc(name, args).then(function (res) {
        if (res.error) {
          if (isMissingSuggestionMigration(res.error)) {
            throw new Error("ترحيل طلبات الاقتراح غير مطبق بعد؛ " +
              "طبّق supabase/suggestion-requests.sql في مشروع ai-team-hq أولًا.");
          }
          throw res.error;
        }
        var row = Array.isArray(res.data) ? res.data[0] : res.data;
        if (!row) throw new Error("لم ترجع RPC طلب الاقتراح أي صف.");
        return suggestionFromRow(row);
      });
    }
    function isMissingTaskProposalMigration(err) {
      var raw = String((err && (err.message || err.details || err.hint)) || err || "");
      return /task_proposals|task_proposal_evidence_events|decide_hq_task_proposal|record_hq_task_proposal|PGRST202|42P01|42703|does not exist|schema cache/i.test(raw);
    }
    function discussionFromRow(r) {
      return {
        id: r.id, roomId: r.project_id, title: r.title, question: r.question || "",
        goal: r.goal || "", constraints: r.constraints || "",
        criteria: r.acceptance_criteria || "",
        participantIds: r.participant_seat_ids || [],
        redTeamSeatId: r.red_team_seat_id || "",
        factCheckerSeatId: r.fact_checker_seat_id || "",
        roundsTotal: r.rounds_total || 4, currentRound: r.current_round || 1,
        status: r.status, skipped: r.skipped || [],
        synthesis: r.synthesis || "", decision: r.decision || "",
        decisionNote: r.decision_note || "",
        cancelledAt: r.cancelled_at || null,
        createdAt: r.created_at, updatedAt: r.updated_at
      };
    }
    function discussionToRow(d) {
      return {
        project_id: d.roomId, title: d.title, question: d.question || "",
        goal: d.goal || "", constraints: d.constraints || "",
        acceptance_criteria: d.criteria || "",
        participant_seat_ids: d.participantIds || [],
        red_team_seat_id: d.redTeamSeatId || null,
        fact_checker_seat_id: d.factCheckerSeatId || null,
        rounds_total: d.roundsTotal || 4, current_round: d.currentRound || 1,
        status: d.status || "active", skipped: d.skipped || [],
        synthesis: d.synthesis || "", decision: d.decision || "",
        decision_note: d.decisionNote || ""
      };
    }
    function discussionReplyFromRow(r) {
      return {
        id: r.id, sessionId: r.session_id, roomId: r.project_id,
        round: r.round, seatId: r.seat_id, body: r.body,
        createdAt: r.created_at, updatedAt: r.updated_at
      };
    }
    function roomMemoryFromRow(r) {
      return {
        id: r.id, roomId: r.project_id, kind: r.kind, body: r.body,
        sourceMessageId: r.source_message_id || "",
        status: r.status, proposedBy: r.proposed_by || "",
        presidentReviewNote: r.president_review_note || null,
        presidentRecommendation: r.president_recommendation || null,
        presidentReviewedBy: r.president_reviewed_by || "",
        presidentReviewedAt: r.president_reviewed_at || null,
        origin: r.origin || "team_proposal",
        sourceQuote: r.source_quote || null,
        recordedBy: r.recorded_by || "",
        recordedAt: r.recorded_at || null,
        createdAt: r.created_at, decidedAt: r.decided_at || null
      };
    }
    function subscribeTable(table, channelName, fromRow, onEvent, onStatus) {
      // Realtime على جدول واحد من جداول المقر: أي صف يُسجَّل في قاعدة
      // البيانات يصل الصفحة فورًا دون تحديث. هذا لا يعني أن الأعضاء
      // الخارجيين متصلون؛ ردودهم تأتي عبر طرق توصيلهم بعد تفعيلها.
      // RLS يحكم من يصله الحدث، وanon مسحوب الصلاحيات.
      if (!client || typeof client.channel !== "function") {
        if (onStatus) onStatus("CHANNEL_ERROR");
        return null;
      }
      var channel = client.channel(channelName)
        .on("postgres_changes",
          { event: "*", schema: "public", table: table },
          function (payload) {
            if (!onEvent) return;
            onEvent({
              type: payload.eventType || "",
              row: payload.new && payload.new.id ? fromRow(payload.new) : null,
              oldId: payload.old && payload.old.id ? payload.old.id : ""
            });
          })
        .subscribe(function (status) {
          if (onStatus) onStatus(status);
        });
      return function unsubscribe() {
        try {
          if (typeof client.removeChannel === "function") client.removeChannel(channel);
          else if (channel && typeof channel.unsubscribe === "function") channel.unsubscribe();
        } catch (e) { /* إغلاق القناة عند الخروج لا يعطّل الواجهة */ }
      };
    }
    return {
      mode: "supabase",
      modeLabel: "متصل بـ Supabase: البيانات على الخادم ومحمية بتسجيل الدخول وRLS. الردود تصل عبر طريقة توصيل كل عضو.",
      listSeats: function () {
        return rows(client.from("seats").select("*")
          .order("sort_order").order("created_at")).then(function (rs) {
          return rs.map(seatFromRow).map(normalizeSeatForDisplay);
        });
      },
      createSeat: function () {
        return Promise.reject(retiredSeatError("create_seat"));
      },
      updateSeat: function (id, patch) {
        var guard = activeSeatGuard(id, "seat_id", false) ||
          retiredIdentityGuard(patch && patch.name, "seat name") ||
          retiredIdentityGuard(patch && patch.handle, "seat handle") ||
          (patch && patch.method === "browser"
            ? retiredSeatError("browser method") : null);
        if (guard) return Promise.reject(guard);
        var row = {};
        if (patch.name) row.name = patch.name;
        if (patch.handle) row.handle = handleOf(patch.handle);
        if (patch.role) row.role = patch.role;
        if ("department" in patch) row.department = patch.department || "";
        if (patch.method) row.method = patch.method;
        if ("contact" in patch) row.contact = patch.contact || "";
        if (patch.color) row.color = patch.color;
        if ("enabled" in patch) row.enabled = !!patch.enabled;
        if (patch.connection) row.connection_status = patch.connection;
        if (patch.connectionLabel) row.connection_label = patch.connectionLabel;
        if ("note" in patch) row.note = patch.note || "";
        return one(client.from("seats").update(row).eq("id", id).select()).then(seatFromRow);
      },
      listProjects: function () {
        return rows(client.from("projects").select("*")
          .order("sort_order").order("created_at")).then(function (rs) {
          return rs.map(projectFromRow);
        });
      },
      createProject: function (project) {
        return one(client.from("projects").insert({
          id: uid("room"), name: project.name, description: project.description || "",
          goal: project.goal || "", rules: project.rules || "",
          status: project.status || "نشط", sort_order: 100
        }).select()).then(projectFromRow);
      },
      listMessages: function () {
        // أحدث 500 رسالة ثم عكسها لترتيب الشات الطبيعي، حتى لا تختفي
        // الرسائل الجديدة خلف حدّ يجلب الأقدم فقط.
        return rows(client.from("messages").select("*")
          .order("created_at", { ascending: false }).limit(500)).then(function (rs) {
          return rs.reverse().map(messageFromRow);
        });
      },
      // بحث Ctrl+K من جهة العميل: أحدث رسائل كل الغرف بحد معلن
      // (2000 كحد أقصى) عبر نفس عميل الجلسة المسجلة، فتظل RLS هي
      // الحاكمة ولا صلاحيات أو مفاتيح جديدة. أعمدة البحث فقط،
      // لا recipients/mentions، حتى يبقى الحمل أخف. التطبيع
      // والمطابقة في search.js على جهاز Ali، لا تغيير قاعدة بيانات.
      listSearchMessages: function (limit) {
        var cap = Math.max(1, Math.min(2000, Number(limit) || 2000));
        return rows(client.from("messages")
          .select("id,project_id,sender_type,sender_seat_id,sender_name,body,routing_status,created_at")
          .order("created_at", { ascending: false }).limit(cap)).then(function (rs) {
          return rs.map(messageFromRow);
        });
      },
      createMessage: function (msg) {
        var guard = messageSeatGuard(msg);
        if (guard) return Promise.reject(guard);
        var row = {
          project_id: msg.roomId, sender_type: msg.senderType,
          sender_seat_id: msg.senderType === "agent" ? msg.senderId : null,
          sender_name: msg.senderName, body: msg.body,
          recipients: msg.recipients || [], mentions: msg.mentions || [],
          routing_status: msg.routingStatus || ""
        };
        // أعمدة المرفقات تُرسل فقط مع رسالة مرفقات فعلًا، فالرسالة
        // النصية وحدها لا تنكسر قبل لصق message-attachments.sql؛
        // ورسالة المرفقات قبل الترحيل تفشل صراحة فلا تُرسل ناقصة
        // والواجهة تحذف ما رُفع وتبقي المسودة والمعاينات.
        if (msg.hasAttachments) {
          row.has_attachments = true;
          row.attachments = msg.attachments || null;
        }
        return one(client.from("messages").insert(row).select())
          .then(messageFromRow)
          .catch(function (err) {
            var raw = String((err && (err.message || err.details || err.hint)) || err || "");
            if (msg.hasAttachments &&
                /has_attachments|attachments|42703|PGRST204|schema cache/i.test(raw)) {
              throw new Error("message_attachments_migration_required: " +
                "أعمدة مرفقات الشات غير جاهزة بعد؛ الصق supabase/message-attachments.sql مرة واحدة باعتماد Ali. لم تُرسل الرسالة وبقيت مسودتك ومرفقاتك.");
            }
            throw err;
          });
      },
      // رفع يدوي fallback فقط: الملف الأصلي كما هو إلى bucket
      // خاص hq-visual-evidence بجلسة Ali المالكة. لا رابط عام،
      // ولا تصغير/إعادة ترميز. قبل SQL/bucket يرجع خطأ صريح
      // والواجهة لا ترسل الرسالة ولا تدّعي أن الصورة وصلت.
      uploadVisualEvidence: function (file, meta) {
        if (!client.storage || typeof client.storage.from !== "function") {
          return Promise.reject(new Error(
            "visual_storage_unavailable: عميل Supabase لا يعرض Storage؛ لم تُرفع الصورة ولم تُرسل الرسالة."));
        }
        var digest = String((meta && meta.sha256) || "")
          .replace(/^sha256:/, "").toLowerCase();
        var metaMime = String((meta && (meta.mime_type || meta.mimeType)) || file.type || "");
        var extByMime = {
          "image/png": "png", "image/jpeg": "jpg", "video/mp4": "mp4",
          "video/webm": "webm", "video/quicktime": "mov",
          "application/pdf": "pdf", "text/plain": "txt",
          "text/markdown": "md", "text/csv": "csv",
          "application/json": "json",
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
          "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx"
        };
        var ext = extByMime[metaMime];
        if (!ext || !/^[0-9a-f]{64}$/.test(digest)) {
          return Promise.reject(new Error(
            "attachment_type_rejected: نوع أو بصمة المرفق خارج قائمة الشات؛ لم يُرفع شيء."));
        }
        var folder = (window.crypto && window.crypto.randomUUID)
          ? window.crypto.randomUUID() : uid("visual");
        var path = "messages/" + folder + "/" + digest + "." + ext;
        return client.storage.from("hq-visual-evidence").upload(path, file, {
          contentType: metaMime,
          cacheControl: "0",
          upsert: false
        }).then(function (res) {
          if (res.error) {
            var raw = String(res.error.message || res.error || "");
            throw new Error(/bucket|not found|does not exist/i.test(raw)
              ? "visual_evidence_migration_required: bucket الخاص hq-visual-evidence غير جاهز أو حدّه/أنواعه قبل ترحيل المرفقات؛ طبّق supabase/message-attachments.sql باعتماد Ali. لم تُرسل الرسالة."
              : "visual_upload_failed: " + raw);
          }
          return { ref: "hq-visual:" + path, path: path, localOnly: false };
        });
      },
      deleteVisualEvidence: function (ref) {
        var path = String(ref || "").replace(/^hq-visual:/, "");
        if (!path || path === String(ref || "") ||
            !client.storage || typeof client.storage.from !== "function") {
          return Promise.resolve(false);
        }
        return client.storage.from("hq-visual-evidence").remove([path])
          .then(function (res) { return !res.error; })
          .catch(function () { return false; });
      },
      // رابط موقع قصير بجلسة Ali المالكة فقط لعرض/تنزيل مرفق
      // الشات؛ لا رابط عام ولا تخزين في service worker. المرجع
      // يجب أن يكون hq-visual:messages/... وإلا رفض صريح.
      getAttachmentSignedUrl: function (ref) {
        var path = String(ref || "").replace(/^hq-visual:/, "");
        if (path === String(ref || "") || !/^(messages|artifacts)\/[A-Za-z0-9-]+\/[0-9a-f]{64}\.[a-z0-9]+$/.test(path) ||
            !client.storage || typeof client.storage.from !== "function") {
          return Promise.reject(new Error(
            "attachment_signed_url_unavailable: مرجع المرفق ليس مسار bucket خاص صالحًا."));
        }
        return client.storage.from("hq-visual-evidence")
          .createSignedUrl(path, 900)
          .then(function (res) {
            var url = res && res.data &&
              (res.data.signedUrl || res.data.signed_url);
            if (res.error || !url) {
              throw new Error("attachment_signed_url_failed: تعذر توليد رابط عرض قصير للمرفق الخاص.");
            }
            return { url: url, expiresInSeconds: 900 };
          });
      },
      // سجل ملفات الغرفة v17: metadata بأعمدة صريحة فقط وproject_id
      // الحالي، عبر artifact-registry.js. قبل SQL أو عند RLS ترجع
      // unavailable ولا تكسر الشات/بطاقات المهام. لا كتابة متصفح هنا.
      listRoomArtifactRegistry: function (roomId) {
        var registry = window.HQArtifactRegistry || null;
        if (!registry || typeof registry.fetchRoomRegistry !== "function") {
          return Promise.resolve({
            status: "unavailable", roomId: roomId || "",
            families: [], versions: [], reviews: [],
            error: "artifact_registry_module_missing",
            message: "سجل ملفات الغرفة غير مفعّل بعد؛ المعروض ملفات بطاقات المهام فقط."
          });
        }
        return registry.fetchRoomRegistry(client, roomId);
      },
      getArtifactRegistryContent: function (versionId) {
        var registry = window.HQArtifactRegistry || null;
        if (!registry || typeof registry.fetchVersionContent !== "function") {
          return Promise.reject(new Error(
            "artifact_registry_module_missing: وحدة سجل الملفات غير محملة."));
        }
        return registry.fetchVersionContent(client, versionId);
      },
      getTaskApprovalAvailability: function () {
        if (taskApprovalAvailability !== null) {
          return Promise.resolve(taskApprovalAvailability);
        }
        // فحص عمود بلا صفوف: قبل الترحيل يرجع خطأ عمود/مخطط،
        // وبعده ينجح حتى لو جدول المهام فارغًا. لا كتابة هنا.
        return rows(client.from("tasks").select("scope_kind").limit(0))
          .then(function () {
            taskApprovalAvailability = true;
            return true;
          }).catch(function (err) {
            if (isMissingTaskApprovalMigration(err)) {
              taskApprovalAvailability = false;
              return false;
            }
            throw err;
          });
      },
      getTaskEvidenceAvailability: function () {
        return rows(client.from("task_evidence_events").select("id").limit(0))
          .then(function () { return true; })
          .catch(function (err) {
            if (isMissingTaskEvidenceMigration(err)) return false;
            throw err;
          });
      },
      listTaskEvidence: function () {
        return rows(client.from("task_evidence_events").select("*")
          .order("occurred_at", { ascending: true })
          .order("id", { ascending: true })
          .limit(2000)).then(function (rs) {
            return { available: true, events: rs.map(taskEvidenceFromRow) };
          }).catch(function (err) {
            if (isMissingTaskEvidenceMigration(err)) {
              return { available: false, events: [] };
            }
            return {
              available: false,
              events: [],
              error: String((err && err.message) || err || "task evidence unavailable")
            };
          });
      },
      listTaskProposals: function () {
        return rows(client.from("task_proposals").select("*")
          .order("created_at", { ascending: false })
          .limit(200)).then(function (rs) {
            return { available: true, proposals: rs.map(proposalFromRow) };
          }).catch(function (err) {
            if (isMissingTaskProposalMigration(err)) {
              return { available: false, proposals: [] };
            }
            return {
              available: false, proposals: [],
              error: String((err && err.message) || err || "task proposals unavailable")
            };
          });
      },
      listTaskProposalEvidence: function () {
        return rows(client.from("task_proposal_evidence_events").select("*")
          .order("occurred_at", { ascending: true })
          .order("id", { ascending: true })
          .limit(2000)).then(function (rs) {
            return { available: true, events: rs.map(proposalEvidenceFromRow) };
          }).catch(function (err) {
            if (isMissingTaskProposalMigration(err)) {
              return { available: false, events: [] };
            }
            return {
              available: false, events: [],
              error: String((err && err.message) || err || "proposal evidence unavailable")
            };
          });
      },
      decideTaskProposal: function (id, decision, expectedVersion, expectedHash, note) {
        if (!client || typeof client.rpc !== "function") {
          return Promise.reject(new Error("RPC قرار الاقتراح غير متاحة في عميل Supabase."));
        }
        return client.rpc("decide_hq_task_proposal", {
          p_proposal_id: id,
          p_decision: decision,
          p_expected_version: expectedVersion,
          p_expected_hash: expectedHash,
          p_note: note || ""
        }).then(function (res) {
          if (res.error) throw res.error;
          var row = Array.isArray(res.data) ? res.data[0] : res.data;
          if (!row) throw new Error("لم ترجع RPC قرار الاقتراح أي صف.");
          return proposalFromRow(row);
        }).catch(function (err) {
          if (isMissingTaskProposalMigration(err)) {
            throw new Error("ترحيل اقتراحات المهام غير مطبق بعد، فلم يُسجل قرار ولم تُنشأ مهمة. طبّق supabase/task-proposals.sql في مشروع ai-team-hq أولًا.");
          }
          var raw = String((err && (err.message || err.details)) || err || "");
          var codes = ["proposal_not_awaiting_ali", "proposal_version_mismatch",
            "proposal_president_pass_mismatch", "proposal_decision_note_required",
            "proposal_already_converted", "proposal_not_found"];
          var code = codes.filter(function (candidate) {
            return raw.indexOf(candidate) !== -1;
          })[0] || "";
          if (!code) throw err;
          // قرار مرفوض يرتد مع معاملة RPC، فيُسجل بنداء مقيد منفصل.
          // فشل التسجيل لا يحوّل الرفض لنجاح ويظهر في الخطأ صراحة.
          return client.rpc("record_hq_task_proposal_ali_attempt", {
            p_proposal_id: id,
            p_decision: decision,
            p_error_code: code,
            p_expected_version: expectedVersion,
            p_expected_hash: expectedHash || ""
          }).then(function (recordRes) {
            var failure = proposalStoreError(code,
              "قرار Ali على الاقتراح رُفض خادميًا بالكود " + code +
              "؛ لم تُنشأ مهمة.");
            failure.evidenceLogged = !recordRes.error;
            if (recordRes.error) {
              failure.evidenceWarning = "evidence_log_failed";
            }
            throw failure;
          });
        });
      },
      listSuggestionRequests: function () {
        return rows(client.from("suggestion_requests").select("*")
          .order("created_at", { ascending: false })
          .limit(200)).then(function (rs) {
            return { available: true, requests: rs.map(suggestionFromRow) };
          }).catch(function (err) {
            if (isMissingSuggestionMigration(err)) {
              return { available: false, requests: [] };
            }
            return {
              available: false, requests: [],
              error: String((err && err.message) || err ||
                "suggestion requests unavailable")
            };
          });
      },
      createSuggestionRequest: function (input) {
        var guard = activeSeatGuard(input && input.memberSeatId, "suggestion member", false);
        if (guard) return Promise.reject(guard);
        var req = suggestionRequestsModule
          ? suggestionRequestsModule.normalizeRequest(input) : input;
        return suggestionRpc("create_hq_suggestion_request", {
          p_member_seat_id: req.memberSeatId,
          p_project_id: req.roomId,
          p_topic: req.topic,
          p_reason: req.reason || "",
          p_constraints: req.constraints || "",
          p_kind: req.kind || "internal_task",
          p_due_at: req.dueAt || null,
          p_created_by: "ali"
        });
      },
      linkSuggestionRequestMessage: function (id, messageId) {
        return suggestionRpc("link_hq_suggestion_request_message", {
          p_request_id: id,
          p_message_id: messageId
        });
      },
      // الرد والفحص عبر الجسر وحدهما خادميًا؛ هاتان الطريقتان هنا
      // لتوحيد الواجهة مع المحلي وسترجعان رفض صلاحية صريحًا من
      // جلسة Ali بدل ادعاء أن العضو أو Muse رد/فحص من المتصفح.
      submitSuggestionReply: function (id, memberSeatId, replyInput) {
        var reply = suggestionRequestsModule
          ? suggestionRequestsModule.normalizeReply(replyInput) : replyInput;
        return suggestionRpc("submit_hq_suggestion_reply", {
          p_request_id: id,
          p_member_seat_id: memberSeatId,
          p_problem: reply.problem,
          p_change: reply.change,
          p_benefit: reply.benefit,
          p_cost_risk: reply.costRisk,
          p_evidence: reply.evidence,
          p_needs: reply.needs,
          p_source_message_id: reply.sourceMessageId || null
        });
      },
      reviewSuggestionRequest: function (id, reviewInput) {
        return suggestionRpc("review_hq_suggestion_request", {
          p_request_id: id,
          p_decision: reviewInput.decision,
          p_recommendation: reviewInput.recommendation || "",
          p_note: reviewInput.note || "",
          p_improved_text: reviewInput.improvedText || "",
          p_checks: reviewInput.checks || {}
        });
      },
      decideSuggestionRequest: function (id, decision, note, expectedReplyVersion) {
        return suggestionRpc("decide_hq_suggestion_request", {
          p_request_id: id,
          p_decision: decision,
          p_note: note || "",
          p_expected_reply_version: expectedReplyVersion
        });
      },
      convertSuggestionRequest: function (id) {
        return one(client.from("suggestion_requests").select("*")
          .eq("id", id)).then(suggestionFromRow).then(function (request) {
          if (request.convertedAt) return request;
          if (request.status !== "approved") {
            throw new Error("suggestion_not_approved");
          }
          if (!suggestionRequestsModule) {
            throw new Error("وحدة طلبات الاقتراح غير محملة.");
          }
          var plan = suggestionRequestsModule.conversionPlan(request);
          var marker = "[suggestion:" + request.id + "]";
          var createConverted;
          if (plan.type === "room_memory") {
            createConverted = rows(client.from("room_memory").select("*")
              .eq("project_id", plan.roomId)
              .eq("proposed_by", plan.proposedBy)
              .eq("status", "approved")
              .eq("body", plan.body)
              .limit(1)).then(function (existing) {
              if (existing.length) return { memoryId: existing[0].id };
              var row = {
                project_id: plan.roomId,
                kind: plan.memoryKind,
                body: plan.body,
                source_message_id: request.replySourceMessageId || null,
                status: "approved",
                proposed_by: plan.proposedBy,
                decided_at: new Date().toISOString()
              };
              if (plan.presidentRecommendation) {
                row.president_review_note = plan.presidentNote || null;
                row.president_recommendation = plan.presidentRecommendation;
                row.president_reviewed_by = "muse";
                row.president_reviewed_at = request.presidentReviewedAt;
              }
              return one(client.from("room_memory").insert(row).select())
                .then(function (created) { return { memoryId: created.id }; });
            });
          } else {
            createConverted = rows(client.from("tasks").select("id,description")
              .ilike("description", "%" + marker + "%")
              .limit(1)).then(function (existing) {
              if (existing.length) return { taskId: existing[0].id };
              var args = Object.assign({
                p_project_id: plan.task.roomId || null,
                p_title: plan.task.title,
                p_description: plan.task.description || "",
                p_acceptance_criteria: plan.task.criteria || "",
                p_assignee_seat_id: plan.task.assignee || null
              }, taskScopeArgs(plan.task));
              return rpcTask("create_hq_task", args).then(function (task) {
                return { taskId: task.id };
              });
            });
          }
          return createConverted.then(function (converted) {
            return suggestionRpc("mark_hq_suggestion_converted", {
              p_request_id: id,
              p_converted_task_id: converted.taskId || null,
              p_converted_memory_id: converted.memoryId || null
            });
          });
        }).catch(function (err) {
          if (isMissingSuggestionMigration(err)) {
            throw new Error("ترحيل طلبات الاقتراح غير مطبق بعد؛ " +
              "طبّق supabase/suggestion-requests.sql في مشروع ai-team-hq أولًا. " +
              "لم يُسجل تحويل ولم يبدأ تنفيذ.");
          }
          throw err;
        });
      },
      listTasks: function () {
        return rows(client.from("tasks").select("*")
          .order("created_at", { ascending: false })).then(function (rs) {
          return rs.map(taskFromRow);
        });
      },
      createTask: function (task) {
        var guard = taskSeatGuard(task, false);
        if (guard) return Promise.reject(guard);
        var prepared;
        try {
          prepared = taskWorkflow ? taskWorkflow.prepareNewTask(task) : task;
        } catch (err) { return Promise.reject(err); }
        var args = Object.assign({
          p_project_id: prepared.roomId || null,
          p_title: prepared.title,
          p_description: prepared.description || "",
          p_acceptance_criteria: prepared.criteria || "",
          p_assignee_seat_id: prepared.assignee || null
        }, taskScopeArgs(prepared));
        return rpcTask("create_hq_task", args).then(function (created) {
          taskApprovalAvailability = true;
          return created;
        }).catch(function (err) {
          if (!isMissingTaskApprovalMigration(err)) throw err;
          taskApprovalAvailability = false;
          if (taskWorkflow && taskWorkflow.requiresApproval(prepared)) {
            throw new Error("ترحيل اعتماد المهام غير مطبق بعد على Supabase، فلم تُنشأ مهمة التنفيذ. طبّق supabase/task-approvals.sql أولًا؛ المهام الداخلية الآمنة وحدها تعمل قبل الترحيل.");
          }
          // توافق قبل الترحيل: مهمة داخلية قديمة الحقول فقط،
          // بلا ادعاء بطاقة اعتماد أو قفل أو مراجعة.
          return one(client.from("tasks").insert({
            project_id: prepared.roomId, title: prepared.title,
            description: prepared.description || "",
            acceptance_criteria: prepared.criteria || "", status: prepared.status,
            assignee_seat_id: prepared.assignee || null
          }).select()).then(taskFromRow);
        });
      },
      updateTask: function (id, patch) {
        var guard = taskSeatGuard(patch, true);
        if (guard) return Promise.reject(guard);
        var scopeKeys = ["title", "description", "criteria", "roomId", "assignee",
          "scopeKind", "workspacePath", "workspaceAccess", "scopeFiles",
          "externalActions", "expectedResult", "reviewerSeatId"];
        var editsScope = scopeKeys.some(function (key) { return key in patch; });
        if (editsScope) {
          // الواجهة ترسل تعريف المهمة كاملًا عند تحرير النطاق حتى
          // لا تخمن RPC قيمًا ناقصة أو ترث اعتماد نسخة سابقة.
          var args = Object.assign({
            p_task_id: id,
            p_project_id: patch.roomId || null,
            p_title: patch.title || "",
            p_description: patch.description || "",
            p_acceptance_criteria: patch.criteria || "",
            p_assignee_seat_id: patch.assignee || null
          }, taskScopeArgs(patch));
          return rpcTask("update_hq_task_scope", args).catch(function (err) {
            if (!isMissingTaskApprovalMigration(err)) throw err;
            taskApprovalAvailability = false;
            var needsApproval = false;
            try {
              needsApproval = !!(taskWorkflow && taskWorkflow.requiresApproval(patch));
            } catch (scopeErr) { throw scopeErr; }
            if (needsApproval) {
              throw new Error("ترحيل اعتماد المهام غير مطبق بعد، فلم يُعدَّل نطاق التنفيذ. طبّق supabase/task-approvals.sql أولًا.");
            }
            // قبل الترحيل تبقى المهمة الداخلية القديمة قابلة لتعديل
            // تعريفها وإسنادها بالحقول القديمة فقط؛ لا نطاق تنفيذ
            // ولا اعتماد ولا قفل يُدّعى من هذا المسار.
            return one(client.from("tasks").update({
              project_id: patch.roomId || null,
              title: patch.title || "",
              description: patch.description || "",
              acceptance_criteria: patch.criteria || "",
              assignee_seat_id: patch.assignee || null,
              status: patch.assignee ? "مسندة" : "جديدة"
            }).eq("id", id).select()).then(taskFromRow);
          });
        }
        if (patch.status) {
          return rpcTask("update_hq_task_status", {
            p_task_id: id, p_status: patch.status
          }).catch(function (err) {
            if (!isMissingTaskApprovalMigration(err)) throw err;
            taskApprovalAvailability = false;
            return one(client.from("tasks").update({ status: patch.status })
              .eq("id", id).select()).then(taskFromRow);
          });
        }
        return Promise.reject(new Error("لا تعديل مهمة معروف في هذا الطلب."));
      },
      decideTaskApproval: function (id, decision, expectedScopeVersion, note) {
        return rpcTask("decide_hq_task_approval", {
          p_task_id: id, p_decision: decision,
          p_expected_scope_version: expectedScopeVersion,
          p_note: note || ""
        }).catch(function (err) {
          if (isMissingTaskApprovalMigration(err)) {
            taskApprovalAvailability = false;
            throw new Error("ترحيل اعتماد المهام غير مطبق بعد، فلم يُسجَّل قرار اعتماد. طبّق supabase/task-approvals.sql أولًا.");
          }
          throw err;
        });
      },
      claimTask: function () {
        return Promise.reject(new Error("استلام مهمة التنفيذ من الجسر الخادمي فقط بسر الكرسي، لا من متصفح Ali."));
      },
      submitTaskArtifact: function () {
        return Promise.reject(new Error("تسليم نتيجة المهمة من الجسر الخادمي فقط بسر كرسي المنفذ."));
      },
      reviewTask: function () {
        return Promise.reject(new Error("مراجعة المهمة من الجسر الخادمي فقط بسر كرسي المراجع المستقل."));
      },
      listResponses: function () {
        return rows(client.from("responses").select("*")
          .order("created_at", { ascending: false })).then(function (rs) {
          return rs.map(responseFromRow);
        });
      },
      createResponse: function () {
        return Promise.reject(new Error(
          "external_response_historical_only: إدخال رد خارجي جديد مقفول؛ السجل التاريخي للقراءة فقط."));
      },
      updateResponse: function (id, patch) {
        var row = {};
        if (patch.status) {
          row.status = patch.status;
          row.reviewed_at = patch.status === "جديد" ? null : new Date().toISOString();
        }
        if ("mergedToChat" in patch) row.merged_to_chat = !!patch.mergedToChat;
        return one(client.from("responses").update(row).eq("id", id).select()).then(responseFromRow);
      },
      listDecisions: function () {
        return rows(client.from("decisions").select("*")
          .order("created_at", { ascending: false })).then(function (rs) {
          return rs.map(decisionFromRow);
        });
      },
      createDecision: function (decision) {
        return one(client.from("decisions").insert({
          project_id: decision.roomId || null,
          response_id: decision.responseId || null, task_id: decision.taskId || null,
          decision: decision.decision, note: decision.note || ""
        }).select()).then(decisionFromRow);
      },
      listActivity: function () {
        return rows(client.from("activity_log").select("*")
          .order("created_at", { ascending: false }).limit(100)).then(function (rs) {
          return rs.map(activityFromRow);
        });
      },
      logActivity: function (actor, action, details, roomId) {
        return one(client.from("activity_log").insert({
          actor: actor, action: action, details: details, project_id: roomId || null
        }).select()).then(activityFromRow);
      },
      listDiscussions: function () {
        return rows(client.from("discussion_sessions").select("*")
          .order("created_at", { ascending: false })).then(function (rs) {
          return rs.map(discussionFromRow);
        }).catch(function (err) {
          // قبل إعادة تشغيل schema المحدث قد يغيب الجدول: لا نعطّل المقر
          // كله، نعرض صفر جلسات، وإنشاء جلسة سيظهر خطأه صراحة حتى يُشغَّل.
          if (/discussion_sessions|42P01|does not exist|schema cache/i.test(String((err && err.message) || err))) return [];
          throw err;
        });
      },
      createDiscussion: function (session) {
        var guard = discussionSeatGuard(session);
        if (guard) return Promise.reject(guard);
        return one(client.from("discussion_sessions").insert(discussionToRow(session)).select())
          .then(discussionFromRow);
      },
      updateDiscussion: function (id, patch) {
        var full = discussionToRow(Object.assign({
          roomId: patch.roomId, title: patch.title, question: patch.question,
          goal: patch.goal, constraints: patch.constraints, criteria: patch.criteria,
          participantIds: patch.participantIds, redTeamSeatId: patch.redTeamSeatId,
          factCheckerSeatId: patch.factCheckerSeatId, roundsTotal: patch.roundsTotal,
          currentRound: patch.currentRound, status: patch.status, skipped: patch.skipped,
          synthesis: patch.synthesis, decision: patch.decision, decisionNote: patch.decisionNote
        }, patch));
        var row = {};
        var map = {
          roomId: "project_id", title: "title", question: "question", goal: "goal",
          constraints: "constraints", criteria: "acceptance_criteria",
          participantIds: "participant_seat_ids", redTeamSeatId: "red_team_seat_id",
          factCheckerSeatId: "fact_checker_seat_id", roundsTotal: "rounds_total",
          currentRound: "current_round", status: "status", skipped: "skipped",
          synthesis: "synthesis", decision: "decision", decisionNote: "decision_note"
        };
        Object.keys(map).forEach(function (key) {
          if (key in patch) row[map[key]] = full[map[key]];
        });
        if ("cancelledAt" in patch) row.cancelled_at = patch.cancelledAt || null;
        return one(client.from("discussion_sessions").update(row).eq("id", id).select())
          .then(discussionFromRow);
      },
      cancelDiscussion: function (id) {
        // RPC ذرية بقفل صف: إلغاء مكرر يرجع الصف نفسه، وفشل الترحيل
        // الغائب يظهر خطأ ولا تتحول الواجهة لملغاة بالادعاء.
        return one(client.rpc("cancel_hq_discussion_session", {
          p_session_id: id
        })).then(discussionFromRow);
      },
      listDiscussionReplies: function () {
        return rows(client.from("discussion_replies").select("*")
          .order("created_at", { ascending: true })).then(function (rs) {
          return rs.map(discussionReplyFromRow);
        }).catch(function (err) {
          if (/discussion_replies|42P01|does not exist|schema cache/i.test(String((err && err.message) || err))) return [];
          throw err;
        });
      },
      createDiscussionReply: function (reply) {
        var guard = activeSeatGuard(reply && reply.seatId, "discussion reply seat", false);
        if (guard) return Promise.reject(guard);
        return one(client.from("discussion_replies").upsert({
          session_id: reply.sessionId, project_id: reply.roomId,
          round: reply.round, seat_id: reply.seatId, body: reply.body
        }, { onConflict: "session_id,round,seat_id" }).select())
          .then(discussionReplyFromRow);
      },
      listRoomMemory: function (roomId) {
        var query = client.from("room_memory").select("*")
          .order("created_at", { ascending: false });
        if (roomId) query = query.eq("project_id", roomId);
        return rows(query).then(function (rs) {
          return rs.map(roomMemoryFromRow);
        }).catch(function (err) {
          // قبل تشغيل room-memory.sql يغيب الجدول: ذاكرة فارغة والمقر
          // يشتغل عاديًا، وإضافة عنصر ستظهر خطأها صراحة حتى يُشغَّل.
          if (/room_memory|42P01|does not exist|schema cache/i.test(String((err && err.message) || err))) return [];
          throw err;
        });
      },
      addRoomMemory: function (item) {
        return one(client.from("room_memory").insert({
          project_id: item.roomId, kind: item.kind, body: item.body,
          source_message_id: item.sourceMessageId || null,
          status: item.status || "proposed",
          proposed_by: item.proposedBy || "",
          decided_at: item.status === "approved" ? new Date().toISOString() : null
        }).select()).then(roomMemoryFromRow);
      },
      updateRoomMemoryStatus: function (id, status) {
        return one(client.from("room_memory").update({
          status: status,
          decided_at: ["approved", "ali_rejected", "president_rejected"]
            .indexOf(status) !== -1 ? new Date().toISOString() : null
        }).eq("id", id).select()).then(roomMemoryFromRow);
      },
      deleteRoomMemory: function (id, roomId) {
        var query = client.from("room_memory").delete().eq("id", id);
        if (roomId) query = query.eq("project_id", roomId);
        return rows(query.select("id,project_id"))
          .then(function (deletedRows) {
            if (!deletedRows || deletedRows.length !== 1) {
              throw new Error(
                "room_memory_delete_count_" +
                (deletedRows ? deletedRows.length : 0) +
                ": لم يُثبت حذف العنصر؛ المتوقع صف واحد بالضبط في الغرفة الحالية، " +
                "والقاعدة رجعت " + (deletedRows ? deletedRows.length : 0) +
                ". غالبًا الصف اتحذف قبل كده أو مش في الغرفة دي أو RLS منع الحذف.");
            }
            return {
              deleted: true, count: 1, id: deletedRows[0].id,
              roomId: deletedRows[0].project_id || roomId || ""
            };
          });
      },
      subscribeRoomMemory: function (onEvent) {
        // يحتاج إضافة الجدول لمنشور Realtime (سطر اختياري في SQL)؛
        // قبلها لا أحداث، والواجهة تعيد التحميل عند فتح التبويب.
        return subscribeTable("room_memory", "hq-room-memory-live", roomMemoryFromRow, onEvent, null);
      },
      subscribeMessages: function (onEvent, onStatus) {
        return subscribeTable("messages", "hq-messages-live", messageFromRow, onEvent, onStatus);
      },
      listDeliveries: function () {
        return rows(client.from("message_deliveries").select("*")
          .order("created_at", { ascending: false }).limit(500)).then(function (rs) {
          return rs.map(deliveryFromRow);
        }).catch(function (err) {
          // قبل إعادة تشغيل schema المحدث قد يغيب الجدول: شرائح التسليم
          // تختفي فقط، والمقر لا يتعطل.
          if (/message_deliveries|42P01|does not exist|schema cache/i.test(String((err && err.message) || err))) return [];
          throw err;
        });
      },
      subscribeDeliveries: function (onEvent, onStatus) {
        return subscribeTable("message_deliveries", "hq-deliveries-live", deliveryFromRow, onEvent, onStatus);
      },
      invokeGeminiDispatch: function (messageId) {
        // تنبيه Gemini الحقيقي يحدث على الخادم: دالة dispatch-gemini
        // تحمل مفتاح Gemini في أسرارها، والمتصفح يطلبها فقط بجلسته.
        // لا مفتاح هنا أبدًا. إن لم تُنشر الدالة بعد يرجع خطأ صريح
        // وتبقى حالة التسليم كما هي في قاعدة البيانات.
        if (!client.functions || typeof client.functions.invoke !== "function") {
          return Promise.reject(new Error("دالة dispatch-gemini غير متاحة في عميل Supabase."));
        }
        return client.functions.invoke("dispatch-gemini", {
          body: { message_id: messageId }
        }).then(function (res) {
          if (res.error) throw res.error;
          return res.data || {};
        });
      },
      stopAgentSessions: function (roomId) {
        return rows(client.from("agent_sessions")
          .update({ status: "stopped" })
          .eq("project_id", roomId).eq("status", "active").select())
          .then(function (rs) { return rs.length; });
      },
      reset: function () {
        return Promise.reject(new Error("إعادة التعيين متاحة في الوضع المحلي التجريبي فقط، لا تمس بيانات Supabase."));
      }
    };
  }

  // وضع خطأ صريح عند نقص الإعداد: لا بيانات محلية متنكرة في زي الخادم.
  function makeUnavailableStore(message) {
    var methods = ["listSeats", "createSeat", "updateSeat", "listProjects",
      "createProject", "listMessages", "createMessage", "uploadVisualEvidence",
      "deleteVisualEvidence", "getAttachmentSignedUrl",
      "listRoomArtifactRegistry", "getArtifactRegistryContent",
      "listTasks", "createTask",
      "updateTask", "getTaskApprovalAvailability", "getTaskEvidenceAvailability",
      "listTaskEvidence", "decideTaskApproval", "listTaskProposals",
      "listTaskProposalEvidence", "decideTaskProposal",
      "listSuggestionRequests", "createSuggestionRequest",
      "linkSuggestionRequestMessage", "submitSuggestionReply",
      "reviewSuggestionRequest", "decideSuggestionRequest",
      "convertSuggestionRequest",
      "claimTask", "submitTaskArtifact", "reviewTask", "listResponses", "createResponse", "updateResponse",
      "listDecisions", "createDecision", "listActivity", "logActivity",
      "listDiscussions", "createDiscussion", "updateDiscussion", "cancelDiscussion",
      "listDiscussionReplies", "createDiscussionReply", "subscribeMessages",
      "listRoomMemory", "addRoomMemory", "updateRoomMemoryStatus",
      "deleteRoomMemory", "subscribeRoomMemory",
      "listDeliveries", "subscribeDeliveries", "invokeGeminiDispatch", "stopAgentSessions", "reset"];
    var store = { mode: "unavailable", modeLabel: message };
    methods.forEach(function (m) {
      store[m] = function () { return Promise.reject(new Error(message)); };
    });
    return store;
  }

  // config.js لا يُخزَّن في كاش PWA أبدًا (فيه المفتاح العام)، ففتح
  // التطبيق المثبت دون اتصال يجعل تحميله يفشل ويبقى HQ_CONFIG غير
  // معرّف أصلًا. هذا يختلف عن config فارغ عمدًا للوضع المحلي التجريبي
  // (الملف يُحمَّل ويعرّف HQ_CONFIG بقيم فارغة): الغياب الكلي يعني
  // «غير متاح دون اتصال» مقفلًا، لا سقوطًا صامتًا لبيانات تجريبية
  // قد تظنها بيانات المقر.
  var configLoaded = typeof window.HQ_CONFIG !== "undefined";
  var cfg = window.HQ_CONFIG || {};
  var supabaseUrl = String(cfg.supabaseUrl || "").trim();
  var supabaseAnonKey = String(cfg.supabaseAnonKey || "").trim();
  var store;
  var auth = { mode: "local", client: null, configError: "" };

  if (!configLoaded) {
    auth.mode = "misconfigured";
    auth.configError = "تعذر تحميل إعداد المقر (config.js)، غالبًا لأنك دون اتصال. بيانات المقر لا تُحفظ على الجهاز، فارجع للاتصال ثم حدّث الصفحة. لن تُعرض بيانات تجريبية بدل بياناتك.";
    store = makeUnavailableStore(auth.configError);
  } else if (!supabaseUrl && !supabaseAnonKey) {
    store = LocalStore;
  } else if (!supabaseUrl || !supabaseAnonKey) {
    auth.mode = "misconfigured";
    auth.configError = "إعداد Supabase ناقص في config.js: يلزم supabaseUrl وsupabaseAnonKey معًا، أو تركهما فارغين معًا للوضع المحلي التجريبي.";
    store = makeUnavailableStore(auth.configError);
  } else if (!window.supabase || typeof window.supabase.createClient !== "function") {
    auth.mode = "misconfigured";
    auth.configError = "تعذر تحميل مكتبة supabase-js من CDN. تحقق من الاتصال بالإنترنت ثم حدّث الصفحة، فلن تُعرض أي بيانات قبل تسجيل الدخول.";
    store = makeUnavailableStore(auth.configError);
  } else {
    // عميل واحد للجلسة والبيانات معًا، والجلسة محفوظة بعد التحديث
    // وتُجدَّد تلقائيًا (سلوك supabase-js الافتراضي، مصرّح به هنا).
    var client = window.supabase.createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      }
    });
    auth.mode = "supabase";
    auth.client = client;
    store = makeSupabaseStore(client);
  }

  window.HQStore = store;
  window.HQAuth = auth;
  window.HQ_TASK_STATUSES = TASK_STATUSES;
  window.HQ_RESPONSE_STATUSES = RESPONSE_STATUSES;
  window.HQ_METHODS = METHODS;
})();
