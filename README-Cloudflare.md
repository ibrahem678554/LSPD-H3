# نشر موقع LSPD على Cloudflare (Workers + R2)

## الطريقة 1 — من الجهاز (الأسهل)
```bash
npm install
npx wrangler login
npx wrangler r2 bucket create lspd-site-data
npx wrangler secret put ADMIN_PASSWORD     # اكتب كلمة سر الأدمن
npx wrangler deploy
```
يعطيك رابط مثل `https://lspd-site.<حسابك>.workers.dev`

## الطريقة 2 — GitHub
1. ارفع المجلد على GitHub.
2. Cloudflare Dashboard ← Workers & Pages ← Create ← Import a repository.
3. أنشئ الـ bucket: R2 ← Create bucket باسم `lspd-site-data`.
4. Settings ← Variables and Secrets ← أضف Secret باسم `ADMIN_PASSWORD`.

## ملاحظات
- R2 قد يطلب إضافة بطاقة لتفعيله، ولا يُخصم منك شيء ضمن الحد المجاني (10GB).
- `SCRYPT_N` (في wrangler.jsonc) خفّضته لـ 2048 عشان تسجيل دخول الحسابات ما يتجاوز حد المعالج في الخطة المجانية. غيّره قبل إنشاء أي حساب فقط، لأن تغييره بعدها يبطل كلمات السر المحفوظة.
- التحديث التلقائي كل 5 دقائق (بدل 12 ثانية) عشان يقل استهلاك الطلبات؛ ويتحدث أيضاً أول ما يرجع المستخدم للتبويب.
- البيانات في Netlify ما تنتقل تلقائياً. المحتوى تنقله بـ «نسخة احتياطية/استيراد» من ⚙ إعدادات الموقع؛ الحسابات والتقارير تنبدأ من جديد.
