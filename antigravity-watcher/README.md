# جسر Antigravity المحلي

مراقب PowerShell يصل كرسي Antigravity في مقر فريق AI بـ`agy` على كمبيوتر Ali:

- يسأل جسر المقر كل ٢٠ ثانية عن منشن منتظر لكرسي `antigravity`.
- يحجز التسليم بسر `ANTIGRAVITY_BRIDGE_SECRET` المنفصل، الذي لا يفتح أي كرسي آخر.
- يشغّل `agy` بوضع stream-json headless داخل فولدر المشروع المعتمد في الإعدادات فقط،
  بقالب مهمة يمنع أوامر الشل والخروج من الفولدر والتنفيذ الخارجي وكشف الأسرار.
- ينشر الرد في نفس الغرفة باسم Antigravity، أو يعلّم التسليم فاشلًا بسبب صريح.
- يعمل فقط أثناء تشغيل الجهاز والمراقب؛ التسليمات تنتظر بصدق في الطابور عند الإغلاق.
- السر مشفر DPAPI في `%LOCALAPPDATA%\AI-Team-HQ` خارج الريبو، والسجل بلا محتوى رسائل أو أسرار.

## الإعداد

1. تشغيل الإعداد بوضع توليد السر، وهو يولّد السر ويحفظه مشفرًا DPAPI
   ويضعه في الحافظة وينتظر:

```powershell
powershell -ExecutionPolicy Bypass -File .\Setup-AntigravityBridge.ps1 -GenerateSecret
```

2. لصق السر من الحافظة في Supabase Edge Functions Secrets باسم
   `ANTIGRAVITY_BRIDGE_SECRET` (مشروع `ai-team-hq` فقط) وحفظه، من غير
   مروره بالشات أو أخذ لقطة شاشة قبل إتمام الخطوة، لأن اللقطة قد تكتب
   صورة فوق الحافظة. ثم الرجوع لنافذة الإعداد والضغط Enter لمسح الحافظة.
3. تشغيل `Watch-AntigravityBridge.ps1` للاختبار الظاهر، أو تركيب التشغيل
   التلقائي المخفي مع دخول ويندوز:

```powershell
powershell -ExecutionPolicy Bypass -File .\Install-AntigravityWatcherAutoStart.ps1
```

   الإلغاء بنفس السكريبت مع `-Remove`. السجل في
   `%LOCALAPPDATA%\AI-Team-HQ\antigravity-watcher.log` بلا محتوى أو أسرار،
   وقفل mutex يمنع نسختين من المراقب معًا.
4. قلب الكرسي لمتصل في Supabase SQL بعد نجاح منشن قبول حقيقي فقط:

```sql
update public.seats
set connection_status = 'connected',
    connection_label = 'متصل عبر جسر الجهاز'
where id = 'antigravity'
returning id, connection_status, connection_label, method;
```

فولدر العمل الافتراضي عند أول إعداد هو فولدر الاختبار القابل للمسح. إضافة فولدر
مشروع حقيقي تكون بتعديل `workspaces` في ملف الإعدادات المحلي بقرار Ali لكل غرفة،
لا بتوسيع تلقائي لصلاحيات الوكيل.
