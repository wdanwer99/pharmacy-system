# دليل تثبيت نظام الصيدلية على أجهزة أخرى

*English version below.*

## قبل أن تبدأ: كيف يعمل النظام

- النظام يعمل على **كمبيوتر واحد فقط** نسميه **الجهاز الرئيسي (الخادم)**. عليه تُحفظ كل البيانات في ملف واحد: `data\pharmacy.db`.
- أي جهاز آخر (كمبيوتر، لابتوب، تابلت، موبايل) يستخدم النظام **من المتصفح فقط** عبر الشبكة المحلية، ولا يحتاج أي تثبيت.
- ⚠️ **لا تشغّل `start.bat` على أكثر من جهاز.** كل جهاز يشغّله سيبدأ قاعدة بيانات منفصلة، فتتوزع المبيعات والمخزون بين الأجهزة ولا يمكن دمجها.

### اختر حالتك

| الحالة | اذهب إلى |
|---|---|
| كمبيوتر جديد، صيدلية جديدة، بدون بيانات سابقة | [الحالة 1](#الحالة-1-تثبيت-جديد-على-كمبيوتر-الصيدلية) |
| نقل النظام وبياناته إلى كمبيوتر جديد (استبدال الجهاز القديم) | [الحالة 2](#الحالة-2-نقل-النظام-مع-البيانات-إلى-كمبيوتر-جديد) |
| إضافة جهاز ثانٍ يستخدم نفس النظام (كاشير ثانٍ، تابلت، موبايل) | [الحالة 3](#الحالة-3-إضافة-جهاز-ثانٍ-على-نفس-الشبكة) |
| تحديث النظام إلى آخر إصدار من GitHub | [الحالة 4](#الحالة-4-تحديث-النظام-من-github) |

### المتطلبات

| | الجهاز الرئيسي | الأجهزة الإضافية |
|---|---|---|
| النظام | ويندوز 10 أو 11 (64-bit)، أو لينكس، أو ماك | أي جهاز به متصفح حديث (Chrome / Edge / Firefox / Safari) |
| البرامج | **Node.js** الإصدار 22.13 أو أحدث (يُفضّل 24 LTS) | لا شيء |
| الإنترنت | غير مطلوب (فقط لتنزيل ملف Node.js مرة واحدة على أي جهاز) | غير مطلوب |
| الشبكة | — | نفس الراوتر / الواي فاي الخاص بالجهاز الرئيسي |

---

## الحالة 1: تثبيت جديد على كمبيوتر الصيدلية

### الخطوة 1 — جهّز الملفات على فلاش USB (من أي جهاز به إنترنت)

1. من [nodejs.org](https://nodejs.org) نزّل **Windows Installer (.msi)** لإصدار **LTS**.
2. نزّل مجلد النظام:
   - من GitHub: زر **Code ← Download ZIP**، أو
   - انسخ المجلد من جهاز يعمل عليه النظام، **بدون** مجلدي `data` و`backups` (هذان يخصان ذلك الجهاز).
3. ضع الملفين على الفلاش.

### الخطوة 2 — ثبّت Node.js

1. على كمبيوتر الصيدلية، اضغط مرتين على ملف `.msi`.
2. اضغط **Next** في كل الشاشات ثم **Install** ثم **Finish**. اترك كل الخيارات كما هي (لا تحتاج "Tools for Native Modules").
3. للتأكد: اضغط `Win + R`، اكتب `cmd` واضغط Enter، ثم اكتب:
   ```
   node -v
   ```
   يجب أن يظهر رقم مثل `v24.11.0` أو `v22.13.0` أو أحدث. إذا ظهر رقم أقدم من 22.13، ثبّت الإصدار الأحدث.

### الخطوة 3 — انسخ مجلد النظام

1. انسخ المجلد (أو فك ضغط ملف ZIP) إلى `C:\pharmacy-system`.
   - تجنّب سطح المكتب ومجلد التنزيلات، وتجنّب مجلداً يتزامن مع OneDrive.
2. تأكد أن الملف `C:\pharmacy-system\start.bat` موجود مباشرة داخل المجلد (وليس داخل مجلد فرعي مثل `pharmacy-system-main\pharmacy-system-main`).

لا يحتاج النظام لأمر `npm install` ولا لأي مكتبات إضافية.

### الخطوة 4 — التشغيل الأول

1. اضغط مرتين على `start.bat`. تفتح نافذة سوداء ثم يفتح المتصفح على `http://localhost:3000`.
   - إذا ظهرت رسالة **جدار حماية ويندوز** عن Node.js: ضع علامة على **الشبكات الخاصة (Private)** واضغط **السماح**. هذا ضروري لكي تتصل الأجهزة الأخرى.
2. ادخل باسم المستخدم `admin` وكلمة المرور `admin123`، وغيّر كلمة المرور فوراً عندما يُطلب منك.
3. من **الإعدادات**: أدخل اسم الصيدلية والعنوان والهاتف وعرض ورق الطابعة.
4. من **المستخدمون**: أنشئ حساباً لكل صيدلي.
5. أضف الأدوية من **الأدوية والمخزون** (يدوياً أو استيراد من Excel)، ثم الموردين.

### الخطوة 5 — اجعل التشغيل سهلاً (موصى به)

- **تشغيل تلقائي مع ويندوز:** اضغط `Win + R`، اكتب `shell:startup`، واضغط Enter. في المجلد الذي يفتح، اضغط بالزر الأيمن ← **جديد ← اختصار**، واختر `C:\pharmacy-system\start.bat`.
- **طابعة الفواتير وقارئ الباركود:** اتبع قسم [إعداد كل جهاز](#إعداد-الطابعة-وقارئ-الباركود-على-كل-جهاز).

---

## الحالة 2: نقل النظام مع البيانات إلى كمبيوتر جديد

الطريقة الآمنة هي نقل **نسخة احتياطية** وليس نسخ ملف قاعدة البيانات مباشرة، لأن النظام أثناء عمله يكتب في ملفات مساعدة (`-wal` و`-shm`) وقد تضيع آخر العمليات إذا نُسخ الملف وحده.

### على الجهاز القديم

1. أوقف البيع، ثم أغلق النافذة السوداء.
2. ضع الفلاش في الجهاز، ثم **اسحب أيقونة الفلاش** (مثلاً `E:`) من "هذا الكمبيوتر" **وأفلتها على `backup.bat`**.
   تظهر رسالة مثل: `وتم نسخها إلى: E:\pharmacy-2026-11-15_18-30-00-manual.db`
3. انسخ أيضاً مجلد النظام إلى الفلاش (بدون `data` و`backups`)، ومعه ملف تثبيت Node.js.

### على الجهاز الجديد

1. نفّذ [الخطوات 2 و3 من الحالة 1](#الخطوة-2--ثبّت-nodejs) (تثبيت Node.js ونسخ المجلد). **لا تشغّل النظام بعد.**
2. افتح موجّه الأوامر داخل مجلد النظام: افتح المجلد `C:\pharmacy-system`، اضغط على شريط العنوان في الأعلى، اكتب `cmd` واضغط Enter.
3. اكتب الأمر مع اسم ملف النسخة الذي على الفلاش:
   ```
   npm run restore -- E:\pharmacy-2026-11-15_18-30-00-manual.db
   ```
   يجب أن تظهر: `تمت الاستعادة بنجاح. شغّل النظام الآن.`
4. شغّل `start.bat` وادخل بنفس أسماء المستخدمين وكلمات المرور القديمة. تأكد أن آخر فاتورة في **الفواتير** هي آخر فاتورة على الجهاز القديم.
5. إذا كانت هناك أجهزة إضافية تتصل بالنظام، أعطها **العنوان الجديد** (انظر الحالة 3)، لأن عنوان IP يتغير مع تغيير الجهاز.
6. لا تحذف شيئاً من الجهاز القديم قبل أن تعمل على الجديد يوماً كاملاً بدون مشاكل، ثم **لا تشغّل النظام عليه مرة أخرى**.

> **الاستعادة من داخل النظام:** بدلاً من الخطوتين 2 و3، يمكن تشغيل النظام ثم الدخول بحساب المدير وفتح **الإعدادات ← النسخ الاحتياطي ← استعادة من ملف** واختيار ملف النسخة. تُستبدل كل البيانات بما في الملف، وتُحفظ البيانات السابقة أولاً كنسخة تنتهي بـ `prerestore`، ثم يُسجَّل خروج الجميع.

> **طريقة بديلة:** بعد إغلاق النافذة السوداء تماماً، انسخ مجلد النظام كاملاً **بما فيه** مجلد `data` بكل ملفاته إلى الجهاز الجديد.

---

## الحالة 3: إضافة جهاز ثانٍ على نفس الشبكة

الجهاز الثاني **لا يحتاج** Node.js ولا مجلد النظام.

> **تنبيه أمني:** النظام يقبل الاتصال من **هذا الجهاز فقط** افتراضياً. الاتصال بين الأجهزة **غير مشفّر**، فلا تفعّل هذه الحالة إلا على شبكة خاصة بالصيدلية لا يستخدمها العملاء أو الغرباء.

### على الجهاز الرئيسي

0. **اسمح للأجهزة الأخرى بالاتصال:** افتح `start.bat` بالمفكرة (Notepad) وأضف السطر التالي قبل السطر الذي يبدأ بـ `node`، ثم احفظ:
   ```
   set HOST=0.0.0.0
   ```
1. شغّل النظام (`start.bat`). في النافذة السوداء ستجد سطراً مثل:
   ```
   من جهاز آخر في الشبكة: http://192.168.1.10:3000
   ```
   هذا هو العنوان الذي ستستخدمه الأجهزة الأخرى.
2. **ثبّت عنوان IP** حتى لا يتغير بعد إعادة تشغيل الراوتر (وإلا ستتوقف الأجهزة الأخرى عن الاتصال):
   - الأسهل: من صفحة إعدادات الراوتر، ابحث عن **DHCP Reservation** (أو "حجز عنوان IP") واحجز العنوان الحالي للجهاز الرئيسي.
   - أو من ويندوز: **الإعدادات ← الشبكة والإنترنت ← خصائص الاتصال ← تعيين IP ← يدوي**.
3. تأكد أن نوع الشبكة **خاصة (Private)**: **الإعدادات ← الشبكة والإنترنت ← Wi-Fi أو Ethernet ← نوع ملف تعريف الشبكة ← خاصة**.

### على الجهاز الثاني

1. وصّله بنفس الراوتر أو الواي فاي.
2. افتح المتصفح واكتب العنوان كما ظهر، مثلاً `http://192.168.1.10:3000`.
3. ادخل بحساب الصيدلي الخاص به.
4. أضف العنوان للمفضلة أو أنشئ اختصاراً على سطح المكتب (أو "إضافة إلى الشاشة الرئيسية" في الموبايل).

**ملاحظات:**
- يجب أن يكون الجهاز الرئيسي **مشغّلاً والنافذة السوداء مفتوحة** طوال وقت العمل.
- كل الأجهزة ترى نفس المخزون والفواتير مباشرة.
- لمنع الأجهزة الأخرى من الدخول مجدداً، احذف سطر `set HOST=0.0.0.0` من `start.bat` (الوضع الافتراضي: هذا الجهاز فقط).

---

## الحالة 4: تحديث النظام من GitHub

آخر إصدار من النظام موجود على: `https://github.com/wdanwer99/pharmacy-system` (الفرع `main`).
التحديث يغيّر **ملفات البرنامج فقط**؛ مجلدا البيانات `data` والنسخ الاحتياطية `backups` لا يُرفعان إلى GitHub ولا يتغيران أبداً.
هذا مطلوب فقط على الجهاز الذي يشغّل `start.bat` (الأجهزة التي تستخدم المتصفح تأخذ التحديث تلقائياً).

### مرة واحدة فقط — ربط الجهاز بـ GitHub

1. ثبّت **Git** من [git-scm.com/download/win](https://git-scm.com/download/win) (اقبل الإعدادات الافتراضية).
2. **جهاز جديد بدون نظام:** افتح `cmd` واكتب:
   ```
   git clone https://github.com/wdanwer99/pharmacy-system.git C:\pharmacy-system
   ```
   ثم أكمل من [الحالة 1](#الحالة-1-تثبيت-جديد-على-كمبيوتر-الصيدلية) الخطوة 4.
3. **جهاز يعمل عليه النظام ببياناته:** أغلق النافذة السوداء، ثم شغّل `backup.bat` احتياطاً. افتح `cmd` داخل مجلد النظام (اكتب `cmd` في شريط العنوان في المستكشف ثم Enter) واكتب:
   ```
   git init
   git remote add origin https://github.com/wdanwer99/pharmacy-system.git
   git fetch origin
   git checkout -f -B main origin/main
   ```
   هذا يستبدل ملفات البرنامج بآخر إصدار ويُبقي `data` و`backups` كما هما.

### كل تحديث بعد ذلك

1. أغلق النافذة السوداء (الخادم).
2. انقر مرتين على **`update.bat`**: يأخذ نسخة احتياطية من البيانات ثم ينزّل التحديث.
3. شغّل النظام من جديد بـ `start.bat`.

---

## إعداد الطابعة وقارئ الباركود على كل جهاز

الفاتورة تُطبع من **متصفح الجهاز الذي تم منه البيع**، وقارئ الباركود يعمل على **الجهاز الموصول به**. لذلك كل جهاز بيع يحتاج طابعته وقارئه.

**قارئ الباركود:** صِله بمنفذ USB، يعمل مباشرة بدون تعريف. تأكد أنه يرسل **Enter** بعد الكود (الإعداد الافتراضي غالباً).

**الطابعة الحرارية (58 أو 80 مم):**
1. ثبّت تعريف الطابعة واجعلها **الطابعة الافتراضية**، واضبط حجم الورق على عرض الرول.
2. للطباعة الفورية بدون نافذة الطباعة، أنشئ اختصاراً على سطح المكتب (زر أيمن ← جديد ← اختصار) بهذا الهدف:
   - على **الجهاز الرئيسي**:
     ```
     "C:\Program Files\Google\Chrome\Application\chrome.exe" --kiosk-printing --app=http://localhost:3000
     ```
   - على **جهاز ثانٍ**: استبدل `localhost` بعنوان الجهاز الرئيسي:
     ```
     "C:\Program Files\Google\Chrome\Application\chrome.exe" --kiosk-printing --app=http://192.168.1.10:3000
     ```
   - لـ Edge استخدم: `"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"` بدلاً من مسار Chrome.
3. أغلق كل نوافذ المتصفح ثم افتحه من الاختصار، واطبع فاتورة تجريبية من **الإعدادات**.

---

## الهاتف كقارئ باركود (مجاناً وبدون إنترنت)

كاميرا الهاتف تقرأ الباركود، ويُضاف الصنف إلى سلة **نقطة البيع المفتوحة على الكمبيوتر**. لا يحتاج تطبيقاً ولا إنترنت، فقط أن يصل الهاتف إلى الجهاز الرئيسي:
- **عبر الواي فاي بدون إنترنت:** اربط الهاتف بنفس الراوتر (أو اجعل الكمبيوتر يتصل بنقطة اتصال الهاتف). ملف `start.bat` يحتوي السطر `set "HTTPS_HOST=0.0.0.0"` الذي يفتح **صفحة الماسح المشفّرة فقط** (المنفذ 3443) لأجهزة الواي فاي، ويبقى العنوان العادي (المنفذ 3000) على هذا الكمبيوتر فقط. احذف السطر لإيقاف ذلك.
- **أو عبر Tailscale** بتشغيل `start-phone.bat` (يحتاج Tailscale إلى الإنترنت للاتصال).

**الخطوات:**
1. على الكمبيوتر افتح **نقطة البيع** واضغط زر **ماسح الهاتف** أعلى الصفحة: يظهر العنوان الذي تفتحه على الهاتف، مثل `https://192.168.1.10:3443/#/scanner` (يظهر أيضاً في النافذة السوداء).
2. افتح العنوان في **Chrome** أو **Safari** على الهاتف. في المرة الأولى تظهر رسالة **"الاتصال ليس خاصاً"**: اضغط **متقدم ← المتابعة**. هذا طبيعي؛ النظام يصنع شهادة الأمان بنفسه لأن المتصفح لا يسمح بالكاميرا إلا عبر HTTPS.
3. سجّل الدخول **بنفس الحساب** المفتوح على الكمبيوتر، واسمح باستخدام الكاميرا.
4. وجّه الكاميرا إلى الباركود: يُسمع صوت ويظهر اسم الدواء على الهاتف، ويُضاف إلى سلة الكمبيوتر.

**ملاحظات:**
- يُرسل الهاتف إلى نقطة البيع المفتوحة بنفس الحساب فقط. إن كانت أكثر من شاشة مفتوحة يمكنك اختيار الشاشة من أعلى صفحة الهاتف.
- الباركود غير المسجّل يظهر خطأً على الهاتف ولا يصل للكمبيوتر.
- إذا ظهرت رسالة جدار حماية ويندوز عن Node.js فاسمح له على **الشبكات الخاصة**.
- أضف الصفحة إلى **الشاشة الرئيسية** للهاتف لفتحها بسرعة.

---

## لينكس أو ماك (الجهاز الرئيسي)

1. ثبّت Node.js 22.13 أو أحدث (من [nodejs.org](https://nodejs.org) أو مدير الحزم).
2. انسخ مجلد النظام، ثم من الطرفية داخل المجلد:
   ```
   chmod +x start.sh
   ./start.sh
   ```
3. افتح `http://localhost:3000`.
4. الاستعادة من نسخة: `npm run restore -- /path/to/pharmacy-....db`

---

## قائمة التحقق بعد التثبيت

- [ ] `node -v` يعطي 22.13 أو أحدث (الجهاز الرئيسي فقط)
- [ ] النظام يفتح على `http://localhost:3000`
- [ ] تم تغيير كلمة مرور `admin`
- [ ] بيانات الصيدلية في **الإعدادات** صحيحة
- [ ] فاتورة تجريبية طُبعت على كل جهاز بيع
- [ ] مسح باركود في **نقطة البيع** يضيف الصنف للسلة
- [ ] كل جهاز إضافي يفتح النظام بعنوان الجهاز الرئيسي
- [ ] نسخة احتياطية أُخذت على فلاش (وتُكرَّر أسبوعياً على الأقل)

---

## حل المشاكل

| المشكلة | الحل |
|---|---|
| `Node.js غير مثبت` عند تشغيل `start.bat` | ثبّت Node.js ثم **أعد تشغيل الكمبيوتر** وحاول مرة أخرى |
| `يتطلب النظام Node.js الإصدار 22.13 أو أحدث` | الإصدار المثبت قديم. ثبّت إصدار LTS الأحدث فوقه |
| `المنفذ 3000 مستخدم` | النظام يعمل بالفعل في نافذة أخرى. افتح `http://localhost:3000` مباشرة، أو أغلق النافذة الأخرى |
| النافذة السوداء تفتح وتُغلق فوراً | تأكد أن `start.bat` داخل مجلد النظام مباشرة ومعه مجلدات `server` و`public` |
| الجهاز الثاني لا يفتح النظام | 0) أضفت `set HOST=0.0.0.0` إلى `start.bat` (الحالة 3، الخطوة 0). 1) الجهاز الرئيسي يعمل والنافذة مفتوحة. 2) الجهازان على نفس الراوتر. 3) نوع الشبكة **خاصة**. 4) العنوان مكتوب كما في النافذة السوداء ومعه `:3000`. 5) اسمح لـ Node.js في جدار الحماية (انظر الأمر أدناه) |
| الجهاز الثاني كان يعمل ثم توقف | غالباً تغيّر عنوان IP للجهاز الرئيسي. شاهد العنوان الجديد في النافذة السوداء وثبّته (الحالة 3، الخطوة 2) |
| الفاتورة تفتح نافذة الطباعة بدلاً من الطباعة مباشرة | افتح المتصفح من الاختصار الذي فيه `--kiosk-printing` بعد إغلاق كل نوافذه |
| نسيت كلمة مرور المدير | أوقف النظام، ثم من موجّه الأوامر داخل المجلد: `npm run reset-admin` — تظهر كلمة مرور مؤقتة عشوائية في النافذة، ادخل بها وغيّرها |

**السماح لـ Node.js في جدار الحماية يدوياً:** ابحث في قائمة ابدأ عن `cmd`، اضغط بالزر الأيمن ← **تشغيل كمسؤول**، ثم:
```
netsh advfirewall firewall add rule name="Pharmacy System" dir=in action=allow protocol=TCP localport=3000 profile=private
```

---
---

# Installing the Pharmacy System on Other Devices (English)

## How it works

- The system runs on **one computer only**, the **main computer (server)**. All data lives in one file there: `data\pharmacy.db`.
- Any other device (PC, laptop, tablet, phone) uses the system **through a web browser** over the local network and needs nothing installed.
- ⚠️ **Never run `start.bat` on more than one computer.** Each one would start its own separate database, splitting sales and stock across machines with no way to merge them.

| Your situation | Go to |
|---|---|
| New pharmacy PC, no existing data | Case 1 |
| Replacing the main PC and keeping all data | Case 2 |
| Adding another device that uses the same system | Case 3 |
| Updating to the latest version from GitHub | Case 4 |

**Requirements.** Main computer: Windows 10/11 64-bit (or Linux/macOS) with **Node.js 22.13+** (24 LTS recommended). Other devices: any modern browser, same router/Wi-Fi. No internet needed except to download the Node.js installer once.

## Case 1: Fresh install

1. **On any internet-connected machine**, download the Node.js **LTS Windows Installer (.msi)** from [nodejs.org](https://nodejs.org), and the system folder (GitHub **Code → Download ZIP**, or copy it from another install **without** its `data` and `backups` folders). Put both on a USB drive.
2. **Install Node.js**: run the `.msi`, accept the defaults. Verify in `cmd` with `node -v` (must be 22.13 or newer).
3. **Copy the folder** to `C:\pharmacy-system` (avoid Desktop, Downloads and OneDrive-synced folders). Make sure `start.bat` sits directly inside it, not in a nested `pharmacy-system-main` folder. No `npm install` is needed.
4. **First run**: double-click `start.bat`. If Windows Firewall asks about Node.js, tick **Private networks** and click **Allow**. Log in as `admin` / `admin123` and set a new password. Fill in **Settings**, create pharmacist accounts under **Users**, and add medicines and suppliers.
5. **Optional auto-start**: `Win + R` → `shell:startup` → right-click → **New → Shortcut** → `C:\pharmacy-system\start.bat`.

## Case 2: Move to a new computer with existing data

Move a **backup**, not the live database file. While the server runs it writes to helper files (`-wal`, `-shm`), so copying `pharmacy.db` alone can lose recent transactions.

**Old computer:**
1. Stop selling and close the black server window.
2. Insert a USB drive and **drag the drive icon onto `backup.bat`**. It prints the backup path, e.g. `E:\pharmacy-2026-11-15_18-30-00-manual.db`.
3. Also copy the system folder (without `data`/`backups`) and the Node.js installer to the USB drive.

**New computer:**
1. Install Node.js and copy the folder (Case 1, steps 2–3). **Don't start the system yet.**
2. Open a command prompt in `C:\pharmacy-system`: click the Explorer address bar, type `cmd`, then press Enter.
3. Run:
   ```
   npm run restore -- E:\pharmacy-2026-11-15_18-30-00-manual.db
   ```
4. Start with `start.bat` and log in with the existing accounts. Check that the latest invoice matches the old machine.
5. Give any client devices the **new** address (Case 3), because the IP changes with the machine.
6. Keep the old machine untouched for a day, then **never run the system on it again**.

*Restoring from inside the system:* instead of steps 2–3, start the system, log in as the admin and open **Settings → Backups → Restore from file**, then pick the backup file. All data is replaced by the file's. The previous data is first saved as a backup ending in `prerestore`, then everyone is logged out.

*Alternative:* with the server fully closed, copy the whole folder **including** `data` with all its files.

## Case 3: Add another device on the same network

Client devices need no Node.js and no system folder.

> **Security note:** by default the system accepts connections from **this computer only**. Traffic between devices is **not encrypted**, so only enable this on a private pharmacy network that customers and strangers cannot join.

**Main computer:**
0. **Allow other devices:** open `start.bat` in Notepad, add the line `set HOST=0.0.0.0` before the line starting with `node`, and save.
1. Start the system. The black window shows a line like `http://192.168.1.10:3000`. That's the address for other devices.
2. **Fix that IP address** so it survives router restarts: set a **DHCP reservation** in the router, or assign a manual IP in Windows network settings.
3. Set the network profile to **Private** (Settings → Network & internet → your connection → Network profile type).

**Client device:** connect to the same network, open the address in a browser, log in, and bookmark it (or "Add to Home screen" on a phone).

The main computer must stay on with the black window open during business hours. All devices see the same stock and invoices in real time. To block other devices again, remove the `set HOST=0.0.0.0` line from `start.bat` (the default is this computer only).

## Case 4: Updating from GitHub

The latest version lives at `https://github.com/wdanwer99/pharmacy-system` (branch `main`). Updating changes **program files only**: the `data` and `backups` folders are never uploaded to GitHub and are never touched. Only the computer that runs `start.bat` needs this; browser-only devices get the update automatically.

**Once, to link the computer to GitHub:**
1. Install **Git** from [git-scm.com/download/win](https://git-scm.com/download/win) (accept the defaults).
2. *New computer, no system yet:* `git clone https://github.com/wdanwer99/pharmacy-system.git C:\pharmacy-system`, then continue with Case 1, step 4.
3. *Computer already running the system with data:* close the black window and run `backup.bat` to be safe. Open `cmd` in the system folder and run:
   ```
   git init
   git remote add origin https://github.com/wdanwer99/pharmacy-system.git
   git fetch origin
   git checkout -f -B main origin/main
   ```
   This replaces the program files with the latest version and keeps `data` and `backups` as they are.

**Every update after that:** close the black window, double-click **`update.bat`** (it backs up the data, then downloads the update), and start again with `start.bat`.

## Printer and barcode scanner (per device)

Receipts print from the **browser of the device that made the sale**, and a scanner works on the **device it's plugged into**, so every selling device needs its own printer and scanner.

- **Scanner:** any USB keyboard-wedge scanner works without drivers. It must send **Enter** after each code.
- **Thermal printer (58/80 mm):** install the driver, make it the **default printer**, and set the paper size to the roll width. For silent printing, create a desktop shortcut with this target:
  `"C:\Program Files\Google\Chrome\Application\chrome.exe" --kiosk-printing --app=http://localhost:3000`
  On a client device, replace `localhost` with the main computer's IP. For Edge, use `"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"`. Close every browser window first, then open it from the shortcut and print a test receipt from **Settings**.

## Phone as a barcode scanner (free, offline)

The phone camera reads a barcode and the item is added to the cart of the **POS page open on a PC**. No app, no internet. The phone only has to reach the main computer: over Wi-Fi (works with no internet), or over Tailscale with `start-phone.bat` (Tailscale needs internet to connect). For Wi-Fi, `start.bat` sets `HTTPS_HOST=0.0.0.0`: only the encrypted HTTPS port (3443) is open to the network, and plain http (port 3000) stays on this computer. Delete that line to turn it off.

1. On the PC, open **POS** and click **ماسح الهاتف** (phone scanner). It shows the address to open on the phone, e.g. `https://192.168.1.10:3443/#/scanner`. The black window shows it too.
2. Open it in Chrome or Safari on the phone. The first time, the browser warns **"Your connection is not private"**: tap **Advanced → Proceed**. That's expected: browsers only allow the camera over HTTPS, so the system makes its own certificate (`data\https-*.pem`).
3. Log in with **the same account** as the PC, and allow the camera.
4. Point at a barcode: the phone beeps and shows the medicine name, and the item appears in the PC's cart.

The phone sends only to POS pages of the same account; with several open, pick one at the top of the phone page. Unknown barcodes show an error on the phone and never reach the PC. Android Chrome uses its built-in decoder; other browsers (iPhone) use the bundled one in `public/vendor/zxing`. HTTPS listens on port 3443; set `HTTPS_PORT` to change it, or `HTTPS_PORT=0` to turn it off.

## Linux / macOS (main computer)

Install Node.js 22.13+, copy the folder, then run `chmod +x start.sh && ./start.sh` and open `http://localhost:3000`. Restore with `npm run restore -- /path/to/backup.db`.

## Troubleshooting

| Problem | Fix |
|---|---|
| "Node.js is not installed" | Install Node.js, **restart the PC**, try again |
| "Node.js 22.13 or newer is required" | Install the current LTS over the old version |
| "Port 3000 in use" | The system is already running. Open `http://localhost:3000` or close the other window |
| Black window closes immediately | `start.bat` must sit directly inside the system folder, next to `server` and `public` |
| Client device can't connect | Check that `set HOST=0.0.0.0` was added to `start.bat` (Case 3, step 0), the main PC is running, both devices are on the same router, the network is **Private**, the address includes `:3000`, and the firewall allows Node.js (command below) |
| Client worked, then stopped | The main PC's IP probably changed. Read the new one from the black window and reserve it |
| Print dialog appears every time | Open the browser from the `--kiosk-printing` shortcut after closing all its windows |
| Forgot admin password | Stop the server, then run `npm run reset-admin` in the folder — it prints a random temporary password; log in with it and set a new one |

Manual firewall rule (run `cmd` **as administrator**):
```
netsh advfirewall firewall add rule name="Pharmacy System" dir=in action=allow protocol=TCP localport=3000 profile=private
```
