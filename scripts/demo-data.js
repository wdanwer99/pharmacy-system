'use strict';
// Fill an EMPTY database with sample medicines so you can try the system.
// Usage: npm run demo-data   (refuses to run if medicines already exist)
// To start fresh afterwards: stop the server and delete the data folder.
const path = require('node:path');
const { openDatabase, transaction } = require('../server/db');

const db = openDatabase(process.env.DB_FILE || path.join(__dirname, '..', 'data', 'pharmacy.db'));
if (db.prepare('SELECT COUNT(*) AS n FROM medicines').get().n > 0) {
  console.error('توجد أدوية في قاعدة البيانات بالفعل — لن تتم إضافة بيانات تجريبية.');
  process.exit(1);
}

const day = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
};

// name, generic, barcode, category, form, unit, sell, cost, min, rx, qty, expiry offset (days)
const MEDS = [
  ['بنادول 500 ملغ', 'Paracetamol 500mg', '2000000000011', 'مسكنات وخافضات حرارة', 'أقراص', 'علبة', 1500, 1000, 20, 0, 80, 500],
  ['بروفين 400 ملغ', 'Ibuprofen 400mg', '2000000000028', 'مسكنات وخافضات حرارة', 'أقراص', 'علبة', 2000, 1300, 15, 0, 40, 300],
  ['أموكسيل 500 ملغ', 'Amoxicillin 500mg', '2000000000035', 'مضادات حيوية', 'كبسولات', 'علبة', 3500, 2500, 10, 1, 30, 200],
  ['أوجمنتين 1 جم', 'Amoxicillin/Clavulanate 1g', '2000000000042', 'مضادات حيوية', 'أقراص', 'علبة', 9000, 7000, 5, 1, 12, 60],
  ['سيبروفلوكساسين 500', 'Ciprofloxacin 500mg', '2000000000059', 'مضادات حيوية', 'أقراص', 'علبة', 4000, 2800, 5, 1, 3, 400],
  ['كوارتم', 'Artemether/Lumefantrine', '2000000000066', 'مضادات الملاريا', 'أقراص', 'علبة', 6000, 4500, 15, 1, 25, 45],
  ['فلاجيل 500 ملغ', 'Metronidazole 500mg', '2000000000073', 'مضادات حيوية', 'أقراص', 'شريط', 1200, 800, 10, 1, 20, -10],
  ['أوميبرازول 20 ملغ', 'Omeprazole 20mg', '2000000000080', 'الجهاز الهضمي', 'كبسولات', 'علبة', 2500, 1600, 10, 0, 35, 600],
  ['محلول معالجة الجفاف', 'ORS', '2000000000097', 'الجهاز الهضمي', 'أكياس', 'كيس', 300, 150, 50, 0, 200, 700],
  ['ميتفورمين 500 ملغ', 'Metformin 500mg', '2000000000103', 'السكري', 'أقراص', 'علبة', 2200, 1500, 10, 1, 18, 365],
  ['أملوديبين 5 ملغ', 'Amlodipine 5mg', '2000000000110', 'القلب والضغط', 'أقراص', 'علبة', 2800, 1900, 10, 1, 4, 420],
  ['فيتامين سي 1000', 'Vitamin C 1000mg', '2000000000127', 'فيتامينات', 'أقراص فوارة', 'أنبوب', 1800, 1100, 10, 0, 22, 250],
  ['شراب كحة للأطفال', 'Cough syrup (pediatric)', '2000000000134', 'الجهاز التنفسي', 'شراب', 'زجاجة', 2400, 1600, 8, 0, 14, 80],
  ['فنتولين بخاخ', 'Salbutamol inhaler', '2000000000141', 'الجهاز التنفسي', 'بخاخ', 'قطعة', 5500, 4000, 5, 1, 9, 500],
  ['قطرة عين مضاد حيوي', 'Chloramphenicol eye drops', '2000000000158', 'العيون', 'قطرة', 'زجاجة', 1600, 1000, 5, 1, 0, 0],
  ['كريم مضاد للفطريات', 'Clotrimazole 1% cream', '2000000000165', 'الجلدية', 'كريم', 'أنبوب', 1400, 900, 5, 0, 16, 700],
  ['شاش طبي', 'Gauze', '2000000000172', 'مستلزمات طبية', 'مستلزمات طبية', 'علبة', 800, 450, 10, 0, 60, 1500],
  ['حقنة 5 مل', 'Syringe 5ml', '2000000000189', 'مستلزمات طبية', 'مستلزمات طبية', 'قطعة', 100, 50, 100, 0, 500, 1500],
];

transaction(db, () => {
  const admin = db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get();
  const insM = db.prepare(`INSERT INTO medicines (name, generic_name, barcode, category, form, unit, sell_price, cost_price, min_stock, requires_prescription)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  const insB = db.prepare(`INSERT INTO batches (medicine_id, batch_no, expiry_date, quantity, initial_quantity, cost_price) VALUES (?,?,?,?,?,?)`);
  const log = db.prepare(`INSERT INTO stock_adjustments (batch_id, medicine_id, quantity_change, reason, user_id) VALUES (?,?,?,?,?)`);
  MEDS.forEach(([name, gen, bc, cat, form, unit, sell, cost, min, rx, qty, exp], i) => {
    const id = insM.run(name, gen, bc, cat, form, unit, sell, cost, min, rx).lastInsertRowid;
    if (qty > 0) {
      const b = insB.run(id, `DEMO-${100 + i}`, day(exp), qty, qty, cost).lastInsertRowid;
      log.run(b, id, qty, 'بيانات تجريبية', admin.id);
    }
  });
  db.prepare("INSERT INTO suppliers (name, contact_person, phone, address) VALUES ('شركة الإمدادات الطبية', 'أ. عثمان', '0912000000', 'الخرطوم')").run();
  db.prepare("INSERT INTO customers (name, phone, notes) VALUES ('عميل تجريبي', '0999000000', 'حساسية من البنسلين')").run();
});
db.close();
console.log(`تمت إضافة ${MEDS.length} دواء تجريبي ومورد وعميل.`);
