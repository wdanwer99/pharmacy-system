# نظام إدارة الصيدلية

نظام متكامل لإدارة صيدلية واحدة، يعمل **بدون إنترنت** على كمبيوتر الصيدلية ويُستخدم من المتصفح. الواجهة بالعربية والعملة الجنيه السوداني (ج.س).

*English summary at the end.*

## المميزات

| القسم | ماذا يفعل |
|---|---|
| **نقطة البيع** | مسح الباركود أو البحث بالاسم، سلة مشتريات، خصم، الدفع نقداً / تحويل بنكي (بنكك) / بطاقة / آجل، حساب الباقي، طباعة فاتورة حرارية تلقائياً. اختصارات: `F2` نقطة البيع، `F9` إتمام البيع، `F4` المبلغ المدفوع |
| **الأدوية والمخزون** | بيانات كل دواء (الاسم التجاري والعلمي، الباركود، التصنيف، السعر، الحد الأدنى، بوصفة أم لا). المخزون مقسم إلى تشغيلات (Batch) لكل منها تاريخ انتهاء، والبيع يتم تلقائياً من **الأقرب انتهاءً** (FEFO). تعديل الكميات (تالف، إتلاف منتهي، جرد) مع سجل حركة. استيراد من Excel (xlsx أو CSV) وتصدير CSV. الأصناف المستوردة بدون سعر لا تُباع حتى يُحدد سعرها (فلتر "بدون سعر")، والكمية بدون تاريخ انتهاء تُضاف بتاريخ مؤقت بعد سنة يجب تصحيحه |
| **التنبيهات** | الأصناف المنتهية، التي ستنتهي خلال 90 يوماً (قابلة للتغيير)، والمخزون المنخفض أو النافد. الأصناف المنتهية لا يمكن بيعها |
| **الوصفات الطبية** | تسجيل الوصفة (المريض، الطبيب، الأدوية، الجرعة) ثم صرفها من نقطة البيع بضغطة واحدة. تنبيه عند بيع دواء يحتاج وصفة |
| **العملاء** | بيانات العميل، ملاحظات (حساسية…)، سجل الفواتير والوصفات، الديون وتسجيل الدفعات |
| **الموردون وأوامر الشراء** | إنشاء أمر شراء (مع زر لإضافة كل الأصناف المنخفضة)، ثم استلام البضاعة بإدخال رقم التشغيلة وتاريخ الانتهاء فتُضاف للمخزون تلقائياً |
| **الفواتير** | البحث في الفواتير، إعادة الطباعة، إرجاع فاتورة كاملة (تعود الكميات لنفس التشغيلات) |
| **التقارير** (للمدير) | المبيعات اليومية، التكلفة، **الربح** وهامش الربح، حسب طريقة الدفع وحسب المستخدم، الأكثر مبيعاً، الديون، المرتجعات، التالف، قيمة المخزون |
| **المستخدمون والصلاحيات** | **مدير**: كل شيء. **صيدلي**: البيع والمخزون والوصفات والعملاء والمشتريات، بدون رؤية الأرباح والتقارير والإعدادات |
| **النسخ الاحتياطي** | نسخة تلقائية عند التشغيل وكل 12 ساعة (آخر 30 نسخة)، ونسخة يدوية بزر، وتنزيل النسخ من المتصفح |

## التثبيت (مرة واحدة)

> 📘 **الدليل الكامل خطوة بخطوة** (تثبيت جديد، نقل البيانات لكمبيوتر جديد، إضافة أجهزة على الشبكة، حل المشاكل): [INSTALL.md](INSTALL.md) — *Full installation guide (Arabic + English).*

1. ثبّت **Node.js** الإصدار LTS (22.13 أو أحدث، يُفضّل 24) من [nodejs.org](https://nodejs.org). نزّل ملف التثبيت على أي جهاز به إنترنت، ثم انقله بفلاش إلى كمبيوتر الصيدلية وثبّته بالضغط على Next حتى النهاية.
2. انسخ مجلد النظام كاملاً إلى كمبيوتر الصيدلية، مثلاً إلى `C:\pharmacy-system`.
   - من GitHub: زر **Code ← Download ZIP** ثم فك الضغط.
3. لا يحتاج النظام لأي تثبيت إضافي ولا لإنترنت (مكتبة قراءة ملفات Excel مضمّنة في المجلد `public/vendor`).

## التشغيل اليومي

- **ويندوز:** اضغط مرتين على `start.bat`. ستفتح نافذة سوداء (لا تغلقها أثناء العمل) ثم يفتح المتصفح على `http://localhost:3000`.
- **لينكس / ماك:** `./start.sh` ثم افتح `http://localhost:3000`.

**أول دخول:** اسم المستخدم `admin` وكلمة المرور `admin123` — سيُطلب منك تغييرها فوراً. بعدها:
1. من **الإعدادات** أدخل اسم الصيدلية والعنوان والهاتف وعرض ورق الطابعة.
2. من **المستخدمون** أنشئ حساباً للصيدلي الثاني.
3. أضف الأدوية من **الأدوية والمخزون** (يدوياً أو استيراد من Excel)، ثم أضف الموردين.

> لتجربة النظام قبل إدخال بياناتك الحقيقية: `npm run demo-data` على قاعدة بيانات فارغة يضيف 18 دواء تجريبياً. بعد التجربة أوقف النظام واحذف مجلد `data` للبدء من جديد.

### تشغيل تلقائي مع ويندوز (اختياري)
اضغط `Win + R` واكتب `shell:startup` ثم ضع فيه **اختصاراً** (Shortcut) لملف `start.bat`.

### الاستخدام من جهاز ثانٍ
إذا كان هناك كمبيوتر ثانٍ على نفس الشبكة (راوتر/واي فاي محلي، لا يحتاج إنترنت)، تظهر في النافذة السوداء عند التشغيل عبارة مثل `http://192.168.1.10:3000` — افتحها من متصفح الجهاز الثاني. قد يطلب جدار حماية ويندوز السماح لـ Node.js في المرة الأولى: اختر **السماح على الشبكات الخاصة**.

## قارئ الباركود

أي قارئ باركود USB يعمل كلوحة مفاتيح (وهذا الوضع الافتراضي لمعظم القارئات) يعمل مباشرة بدون تعريف:
- في **نقطة البيع**: امسح المنتج في أي وقت، حتى لو لم يكن المؤشر في خانة البحث، فيُضاف للسلة. المسح مرتين يزيد الكمية.
- عند **إضافة دواء**: ضع المؤشر في خانة الباركود وامسح.
- في **الأدوية** و**أوامر الشراء** و**الوصفات**: المسح يبحث عن الصنف.

تأكد أن القارئ مضبوط على إرسال **Enter** بعد الكود (الإعداد الافتراضي غالباً).

## الطابعة الحرارية (الفواتير)

1. ثبّت تعريف الطابعة (58 أو 80 مم) على ويندوز واجعلها **الطابعة الافتراضية**، واضبط حجم الورق في إعدادات الطابعة على عرض الرول.
2. في **الإعدادات** اختر عرض الورق (80 أو 58 مم) واضغط **طباعة فاتورة تجريبية**. في نافذة الطباعة اجعل الهوامش **بلا (None)** وألغِ "الرؤوس والتذييلات".
3. **للطباعة الفورية بدون نافذة الطباعة** (موصى به): أنشئ اختصاراً على سطح المكتب لمتصفح Chrome أو Edge بهذا الهدف (Target):

   ```
   "C:\Program Files\Google\Chrome\Application\chrome.exe" --kiosk-printing --app=http://localhost:3000
   ```
   لـ Edge: `"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --kiosk-printing --app=http://localhost:3000`

   بهذا تُطبع الفاتورة مباشرة على الطابعة الافتراضية فور إتمام البيع. (أغلق كل نوافذ المتصفح قبل فتحه بهذا الاختصار أول مرة.)

يمكن إيقاف الطباعة التلقائية من خانة "طباعة الفاتورة تلقائياً" في نقطة البيع، وإعادة طباعة أي فاتورة من صفحة الفواتير.

## النسخ الاحتياطي والاستعادة

كل البيانات في ملف واحد: `data\pharmacy.db`.

- **تلقائي:** عند كل تشغيل وكل 12 ساعة في مجلد `backups` (يحتفظ بآخر 30 نسخة).
- **يدوي:** من **الإعدادات ← إنشاء نسخة الآن**، أو اضغط مرتين على `backup.bat`.
- **إلى فلاش USB:** اسحب أيقونة الفلاش (مثلاً `E:`) وأفلتها على `backup.bat`، أو نزّل النسخة من صفحة الإعدادات واحفظها على الفلاش.

> ⚠️ **مهم جداً:** انسخ نسخة احتياطية إلى فلاش أو جهاز آخر **مرة أسبوعياً على الأقل**. إذا تعطل قرص الكمبيوتر تضيع النسخ الموجودة عليه أيضاً.

**الاستعادة من نسخة:** أوقف النظام (أغلق النافذة السوداء) ثم من موجّه الأوامر داخل مجلد النظام:
```
npm run restore -- backups\pharmacy-2026-11-15_09-00-00-auto.db
```
يحتفظ الأمر بنسخة من البيانات الحالية قبل الاستبدال. ثم شغّل النظام من جديد.

**نسيت كلمة مرور المدير؟** `npm run reset-admin` يُنشئ كلمة مرور مؤقتة عشوائية ويعرضها في النافذة (يجب تغييرها عند أول دخول).

**النقل إلى كمبيوتر جديد:** انسخ مجلد النظام كاملاً (بما فيه مجلد `data`) وثبّت Node.js على الجهاز الجديد.

## التحديث لإصدار جديد
أوقف النظام، خذ نسخة احتياطية، ثم استبدل كل الملفات **ما عدا** مجلدي `data` و`backups`، وشغّل من جديد. قاعدة البيانات تُحدَّث تلقائياً.

## إعدادات متقدمة (متغيرات البيئة)

| المتغير | الافتراضي | الوصف |
|---|---|---|
| `PORT` | `3000` | المنفذ |
| `HOST` | `127.0.0.1` | هذا الجهاز فقط. اجعله `0.0.0.0` للسماح لأجهزة أخرى على شبكة خاصة موثوقة (الاتصال غير مشفّر) |
| `DB_FILE` | `data/pharmacy.db` | مكان قاعدة البيانات |
| `BACKUP_DIR` | `backups` | مكان النسخ الاحتياطية |

---

## English summary

Offline pharmacy management system for a single branch, Arabic RTL UI, Sudanese pound.

- **Stack:** Node.js ≥ 22.13 with **zero npm dependencies** (built-in `node:http` + `node:sqlite`), vanilla JS single-page app in `public/`. The only third-party code is SheetJS 0.20.3 (`public/vendor/xlsx.full.min.js`, Apache-2.0, loaded on demand for .xlsx import). Nothing to compile or download, which keeps installation on an offline PC trivial.
- **Run:** `start.bat` (Windows) / `./start.sh`, then open `http://localhost:3000`. First login `admin` / `admin123` (forced change).
- **Features:** POS with USB barcode scanner (keyboard wedge, global scan capture) and 58/80 mm thermal receipts; medicines with batch/expiry tracking and FEFO stock deduction; expiry & low-stock alerts; prescriptions dispensed through the POS; customers with credit balances; suppliers and purchase orders (receiving creates batches); invoices with full returns; admin reports (daily sales, cost, profit, top sellers, inventory value); two roles (admin / pharmacist); automatic and manual SQLite backups (`VACUUM INTO`), restore script.
- **Security:** listens on `127.0.0.1` only by default; scrypt password hashes; HttpOnly SameSite=Strict session cookies (12 h, stored hashed, revoked on password change); temporary passwords must be changed before anything else works; JSON-only writes; login throttling; backups carry no sessions.
- **Roles:** an admin does everything. A pharmacist sells at list price (no discounts or price overrides), manages customers and prescriptions, and receives purchase orders (ordered items and quantities only) — but cannot edit medicines, prices, stock or expiry dates, and cannot see costs, profit or other users' invoices.
- **Tests:** `npm test` (API tests with `node:test`).

### Project layout
```
server/
  index.js        entry point, auto-backup timer
  app.js          request handling, auth/role checks
  db.js           schema + defaults
  api/            auth & settings, inventory, sales, partners (customers, prescriptions, suppliers, purchase orders), reports & backups
public/           browser app (index.html, css/, js/core.js, js/pages/*)
scripts/          backup, restore, reset-admin, demo-data
test/             API tests
```
#   p h a r m a c y - s y s t e m  
 