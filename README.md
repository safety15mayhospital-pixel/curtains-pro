# برنامج الستائر الذكي — Cloudflare Edition

مشروع مستقل عن CamTech. الواجهة الحالية محفوظة كما هي، وتعمل كتطبيق PWA على Android وكواجهة ويب على الكمبيوتر. الـ Worker يوفر API، وقاعدة D1 تحفظ بيانات كل معرض بشكل مستقل.

## البنية
- `public/index.html`, `public/manifest.json`, `public/sw.js`, `public/icons/`: واجهة الويب وملفات تثبيت PWA.
- `src/worker.js`: API تسجيل/دخول المعارض، قراءة وحفظ البيانات، النسخ الاحتياطية.
- `migrations/0001_init.sql`: جداول D1.
- `wrangler.toml`: إعداد Worker + Static Assets + D1.

## تجهيز Cloudflare
على Windows ثبت Node.js 20 أو أحدث، ثم افتح PowerShell داخل مجلد المشروع وشغّل `./إعداد_ونشر_Cloudflare.ps1`. السكربت يثبت Wrangler، ويفتح تسجيل الدخول، وينشئ D1، ويطبق الجداول، ويطلب سر التفعيل، ثم ينشر Worker. إذا كانت قاعدة D1 موجودة بالفعل سيطلب منك Database ID.

يمكن تنفيذ الخطوات يدوياً أيضاً: `npm install` ثم `npx wrangler login` ثم `npx wrangler d1 create curtains-pro-db`، وضع Database ID في `wrangler.toml`، ثم `npx wrangler d1 migrations apply curtains-pro-db --remote`، وبعدها `npx wrangler secret put ACTIVATION_SECRET` و`npm run deploy`.

بعد ظهور رابط HTTPS افتحه على Android أو الكمبيوتر. على Android اختر «إضافة إلى الشاشة الرئيسية».

## النشر التلقائي من GitHub
- أنشئ مستودعاً مستقلاً باسم `curtains-pro`، ولا تستخدم مستودع CamTech.
- نفّذ سكربت الإعداد محلياً أولاً حتى يُكتب D1 Database ID الصحيح في `wrangler.toml`.
- ارفع ملفات المشروع إلى الفرع `main`.
- أضف GitHub Actions Secrets: `CLOUDFLARE_API_TOKEN` و`CLOUDFLARE_ACCOUNT_ID`. بعد ذلك كل Push إلى `main` يشغّل الترحيلات وينشر Worker.

## مزامنة الأجهزة
كل جهاز يسجل الدخول بنفس كود المعرض وPIN. يتم تحميل البيانات من D1 وحفظ التعديلات في نفس سجل المعرض. توجد مراجعة revision لتجنب الكتابة فوق تعديل أحدث من جهاز آخر. عند التعارض يحتفظ الجهاز بالتعديلات المحلية المعلقة ولا يستبدلها تلقائياً بنسخة السيرفر؛ يلزم حل التعارض قبل إعادة الحفظ. المزامنة الدورية كل 12 ثانية وليست بثاً لحظياً.

## ملاحظات قبل الإنتاج
- هذا إصدار تأسيسي للـ Cloudflare API وليس اعتماداً نهائياً للنشر التجاري.
- يلزم اختبار جميع شاشات الواجهة والعمليات الفعلية بعد النشر، خصوصاً حالات تعارض التعديل بين جهازين.
- مسار SSE الحالي مجرد إشارة اتصال؛ الاعتماد الأساسي للمزامنة على طلبات API الدورية الموجودة في الواجهة. يمكن إضافة بث حي حقيقي لاحقاً باستخدام Durable Objects أو خدمة Pub/Sub.
- تم نقل الترخيص إلى حساب المعرض بدلاً من بصمة الجهاز: فترة تجريبية 3 أيام لكل حساب، ثم مفتاح تفعيل سحابي. لا تستخدم Secret ضعيفاً أو تضعه في GitHub.
- توليد مفتاح تفعيل: `ACTIVATION_SECRET=your-secret node scripts/generate-activation-key.mjs <store-code>`.
- استيراد بيانات JSON القديمة بعد إنشاء الحساب: `node scripts/make-import-sql.mjs <path-to-curtains_db.json> <store-code>` ثم `npx wrangler d1 execute curtains-pro-db --remote --file=import-data.sql`. احتفظ بملف JSON الأصلي والنسخ الاحتياطية ولا ترفعها للمستودع.
- لا تضع مفاتيح أو كلمات مرور داخل ملفات الواجهة أو GitHub.
- لا ترفع ملفات بيانات العملاء الحقيقية إلى المستودع العام. استيراد البيانات القديمة يحتاج إجراء منفصل ومؤكد بعد أخذ نسخة احتياطية.
