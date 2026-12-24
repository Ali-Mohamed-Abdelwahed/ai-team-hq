# مكتبات خارجية مثبتة محليًا — Markdown آمن

تحقق حي من المصادر الرسمية وحزم npm بتاريخ 2026-12-24. لا CDN متغير:
الملفات دي نسخ مثبتة بإصدارات محددة داخل الريبو، وتُحدَّث يدويًا فقط
بعد إعادة التحقق من الإصدار والترخيص وتشغيل اختبارات `tests/markdown.test.mjs`.

| المكتبة | الإصدار المثبت | الترخيص المختار | المصدر |
|---|---|---|---|
| marked | 18.4.4 | MIT — انظر `LICENSE-marked.txt` | https://github.com/markedjs/marked — حزمة npm `marked@18.4.4`، ملف `lib/marked.umd.js` |
| DOMPurify | 3.5.2 | Apache-2.0 (الحزمة تعرض MPL-2.0 OR Apache-2.0 واخترنا Apache-2.0) — انظر `LICENSE-dompurify-apache-2.0.txt` | https://github.com/cure53/DOMPurify — حزمة npm `dompurify@3.5.2`، ملف `dist/purify.min.js` |

النسبة: marked © 2018+ MarkedJS و© 2011-2018 Christopher Jeffrey.
DOMPurify © Cure53 ومساهمون آخرون.

التعديل الوحيد على الملفين المنسوخين: حذف سطر تعليق `sourceMappingURL`
الأخير لأن ملفات الخرائط غير مضمنة، حتى لا يطلب المتصفح ملفًا غير موجود.
لا تعديل على أي كود.

بصمات SHA-256 للملفات كما هي في الريبو:

```
93e8c855bf5b7b1b46bc4f8936ccb3f553c7b0c8580014f7f480da66051ead3f  marked-18.4.4.umd.js
6b13bcb34954fac7b2af5ffbe412185c55df54e651eaab2d47a5f9e79e5fa42a  dompurify-3.5.2.min.js
8e3a3f82f59a60958f56ca08f445647c32a4733dc7ca6c2c46f6eb898471ab9c  LICENSE-marked.txt
cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30  LICENSE-dompurify-apache-2.0.txt
```

الاستخدام والتنقية في `../markdown.js`: marked يحوّل، وDOMPurify ينقّي
بقائمة وسوم وخصائص ضيقة. marked وحده لا ينقّي المخرجات، فلا يُستخدم
أبدًا من غير DOMPurify بعده.
