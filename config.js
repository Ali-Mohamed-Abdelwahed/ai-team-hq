// إعدادات مقر فريق AI — مقر عام لكل مشاريع Ali، والشات الجماعي قلبه
// ------------------------------------------------------------------
// اترك القيمتين فارغتين معًا للتشغيل المحلي التجريبي (localStorage)
// مع شارة «وضع محلي تجريبي» في الواجهة.
// عند الربط بمشروع Supabase جديد منفصل خاص بالمقر ضع هنا فقط:
//   supabaseUrl: رابط المشروع (Project URL)
//   supabaseAnonKey: المفتاح العام anon / publishable فقط
// عندها تظهر شاشة تسجيل دخول، ولا تُعرض أي بيانات قبل جلسة Ali،
// وكل البيانات تذهب إلى Supabase خلف RLS لا إلى localStorage.
// خطوات الإعداد بالترتيب في supabase/SETUP.md.
// ممنوع نهائيًا وضع service_role أو مفتاح Gemini أو كلمة مرور بريد أو أي سر هنا:
// أي شيء في الواجهة يراه كل زائر لأن الكود منشور عامًا. الأسرار مكانها
// Edge Function secrets على الخادم فقط.
window.HQ_CONFIG = {
  supabaseUrl: "https://lubapvolggsooicgvndt.supabase.co",
  supabaseAnonKey: "sb_publishable_Gcyipqx8DpCODuToewplWQ_LKbeiBkx"
};
