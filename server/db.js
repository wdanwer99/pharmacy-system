'use strict';
// Database layer: opens the SQLite file, creates the schema and seeds defaults.
// Uses Node's built-in `node:sqlite` module, so there is nothing to compile or download.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword } = require('./security');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','pharmacist')),
  active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS medicines (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  generic_name TEXT,
  barcode TEXT UNIQUE,
  category TEXT,
  form TEXT,
  unit TEXT,
  manufacturer TEXT,
  sell_price REAL NOT NULL DEFAULT 0,
  cost_price REAL NOT NULL DEFAULT 0,
  min_stock INTEGER NOT NULL DEFAULT 0,
  requires_prescription INTEGER NOT NULL DEFAULT 0,
  shelf TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_medicines_name ON medicines(name);

CREATE TABLE IF NOT EXISTS suppliers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  contact_person TEXT,
  phone TEXT,
  email TEXT,
  address TEXT,
  notes TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id INTEGER PRIMARY KEY,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','ordered','received','cancelled')),
  order_date TEXT NOT NULL DEFAULT (date('now','localtime')),
  received_date TEXT,
  supplier_invoice_no TEXT,
  notes TEXT,
  total REAL NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id),
  received_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS purchase_order_items (
  id INTEGER PRIMARY KEY,
  purchase_order_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  medicine_id INTEGER NOT NULL REFERENCES medicines(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  cost_price REAL NOT NULL DEFAULT 0,
  batch_no TEXT,
  expiry_date TEXT
);

CREATE TABLE IF NOT EXISTS batches (
  id INTEGER PRIMARY KEY,
  medicine_id INTEGER NOT NULL REFERENCES medicines(id),
  batch_no TEXT,
  expiry_date TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  initial_quantity INTEGER NOT NULL DEFAULT 0,
  cost_price REAL NOT NULL DEFAULT 0,
  purchase_order_id INTEGER REFERENCES purchase_orders(id),
  received_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_batches_medicine ON batches(medicine_id, expiry_date);

CREATE TABLE IF NOT EXISTS stock_adjustments (
  id INTEGER PRIMARY KEY,
  batch_id INTEGER NOT NULL REFERENCES batches(id),
  medicine_id INTEGER NOT NULL REFERENCES medicines(id),
  quantity_change INTEGER NOT NULL,
  reason TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT,
  address TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS prescriptions (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER REFERENCES customers(id),
  patient_name TEXT,
  doctor_name TEXT,
  clinic TEXT,
  rx_date TEXT NOT NULL DEFAULT (date('now','localtime')),
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','dispensed','cancelled')),
  sale_id INTEGER REFERENCES sales(id),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS prescription_items (
  id INTEGER PRIMARY KEY,
  prescription_id INTEGER NOT NULL REFERENCES prescriptions(id) ON DELETE CASCADE,
  medicine_id INTEGER NOT NULL REFERENCES medicines(id),
  quantity INTEGER NOT NULL DEFAULT 1,
  dosage TEXT
);

CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY,
  invoice_no TEXT UNIQUE,
  customer_id INTEGER REFERENCES customers(id),
  prescription_id INTEGER REFERENCES prescriptions(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  subtotal REAL NOT NULL,
  discount REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL,
  cost_total REAL NOT NULL DEFAULT 0,
  paid REAL NOT NULL DEFAULT 0,
  change_due REAL NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL DEFAULT 'cash',
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed','returned')),
  returned_at TEXT,
  returned_by INTEGER REFERENCES users(id),
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_sales_created ON sales(created_at);

CREATE TABLE IF NOT EXISTS sale_items (
  id INTEGER PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  medicine_id INTEGER NOT NULL REFERENCES medicines(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price REAL NOT NULL,
  line_total REAL NOT NULL,
  cost_total REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sale_item_batches (
  sale_item_id INTEGER NOT NULL REFERENCES sale_items(id) ON DELETE CASCADE,
  batch_id INTEGER NOT NULL REFERENCES batches(id),
  quantity INTEGER NOT NULL
);

-- Items given back from an invoice (part of it or all of it). The invoice's total and cost_total go down by
-- amount and cost; reports count the sale on its own day at its full value and take a return off on the day
-- it happened (see sales-ledger.js). amount is the money value after the invoice discount, shared by line value.
-- refunded: money given back by refund_method; debt_reduced: taken off what the customer still owed.
CREATE TABLE IF NOT EXISTS sale_returns (
  id INTEGER PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  shift_id INTEGER REFERENCES shifts(id),
  amount REAL NOT NULL,
  cost REAL NOT NULL DEFAULT 0,
  refunded REAL NOT NULL DEFAULT 0,
  refund_method TEXT,
  debt_reduced REAL NOT NULL DEFAULT 0,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_sale_returns_sale ON sale_returns(sale_id);
CREATE INDEX IF NOT EXISTS idx_sale_returns_created ON sale_returns(created_at);

-- quantity is in strips, like sale_items.quantity.
CREATE TABLE IF NOT EXISTS sale_return_items (
  id INTEGER PRIMARY KEY,
  return_id INTEGER NOT NULL REFERENCES sale_returns(id) ON DELETE CASCADE,
  sale_item_id INTEGER NOT NULL REFERENCES sale_items(id) ON DELETE CASCADE,
  medicine_id INTEGER NOT NULL REFERENCES medicines(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  amount REAL NOT NULL,
  cost REAL NOT NULL DEFAULT 0
);

-- Cash drawer session. Only one is open at a time (closed_at IS NULL). Cash can stay in the drawer
-- for many shifts: what one shift leaves (left_in_drawer) is what the next one should find (carried_cash).
CREATE TABLE IF NOT EXISTS shifts (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  opened_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  opening_cash REAL NOT NULL DEFAULT 0,      -- counted when the shift opened
  carried_cash REAL,                         -- left by the previous shift (NULL: unknown)
  opening_difference REAL,                   -- opening_cash - carried_cash
  closed_at TEXT,
  closed_by INTEGER REFERENCES users(id),
  expected_cash REAL,
  counted_cash REAL,
  difference REAL,
  taken_out REAL NOT NULL DEFAULT 0,         -- cash taken out of the drawer at closing
  taken_out_note TEXT,                       -- where it went (owner, safe, bank)
  left_in_drawer REAL,                       -- counted_cash - taken_out
  notes TEXT
);

-- Money received from customers. Negative amounts are refunds (returned invoices).
CREATE TABLE IF NOT EXISTS sale_payments (
  id INTEGER PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  amount REAL NOT NULL,
  method TEXT NOT NULL DEFAULT 'cash' CHECK (method IN ('cash','bank','card')),
  user_id INTEGER NOT NULL REFERENCES users(id),
  shift_id INTEGER REFERENCES shifts(id),
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_sale_payments_sale ON sale_payments(sale_id);
CREATE INDEX IF NOT EXISTS idx_sale_payments_shift ON sale_payments(shift_id);

-- Running costs (rent, salaries, ...). method: 'drawer' = cash taken from the till, 'cash' = other cash, 'bank'.
CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY,
  expense_date TEXT NOT NULL DEFAULT (date('now','localtime')),
  category TEXT NOT NULL,
  description TEXT,
  amount REAL NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL CHECK (method IN ('drawer','cash','bank')),
  shift_id INTEGER REFERENCES shifts(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(expense_date);

-- Money paid to suppliers against received purchase orders.
CREATE TABLE IF NOT EXISTS supplier_payments (
  id INTEGER PRIMARY KEY,
  purchase_order_id INTEGER NOT NULL REFERENCES purchase_orders(id),
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  amount REAL NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL CHECK (method IN ('drawer','cash','bank')),
  shift_id INTEGER REFERENCES shifts(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_supplier_payments_po ON supplier_payments(purchase_order_id);

-- Every change of a medicine's sell price: who, when, old -> new.
CREATE TABLE IF NOT EXISTS price_changes (
  id INTEGER PRIMARY KEY,
  medicine_id INTEGER NOT NULL REFERENCES medicines(id) ON DELETE CASCADE,
  old_price REAL NOT NULL,
  new_price REAL NOT NULL,
  user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_price_changes_medicine ON price_changes(medicine_id, id);

-- One change of the default profit percentage that repriced many medicines at once; its price_changes rows
-- carry its id (batch_id) so the whole change can be undone. undone_at is set once it has been undone.
CREATE TABLE IF NOT EXISTS price_batches (
  id INTEGER PRIMARY KEY,
  old_percent REAL,
  new_percent REAL,
  user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  undone_at TEXT,
  undone_by INTEGER REFERENCES users(id)
);

-- Items to buy in the next supplier order. Either a medicine in the system or a new item typed by name.
-- status: 'open' (still needed) -> 'ordered' (the admin ordered it).
CREATE TABLE IF NOT EXISTS order_needs (
  id INTEGER PRIMARY KEY,
  medicine_id INTEGER REFERENCES medicines(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  note TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','ordered')),
  requested_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  ordered_by INTEGER REFERENCES users(id),
  ordered_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_order_needs_status ON order_needs(status, id);

-- Staff on the payroll (not the same as login users: a cleaner or a driver can be paid too).
CREATE TABLE IF NOT EXISTS employees (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  job_title TEXT,
  phone TEXT,
  base_salary REAL NOT NULL DEFAULT 0 CHECK (base_salary >= 0),
  hired_at TEXT,
  notes TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- One salary paid for one month. net_paid = base_salary + bonus - deduction - advances_deducted.
-- The money that actually left (net_paid) is also an expense row (expense_id), so it hits net profit and the drawer.
CREATE TABLE IF NOT EXISTS salary_payments (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  period TEXT NOT NULL,
  pay_date TEXT NOT NULL,
  base_salary REAL NOT NULL,
  bonus REAL NOT NULL DEFAULT 0,
  deduction REAL NOT NULL DEFAULT 0,
  advances_deducted REAL NOT NULL DEFAULT 0,
  net_paid REAL NOT NULL CHECK (net_paid >= 0),
  method TEXT NOT NULL CHECK (method IN ('drawer','cash','bank')),
  expense_id INTEGER REFERENCES expenses(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE (employee_id, period)
);

-- Money given before payday. It is an expense when given (expense_id) and is taken off the next salary
-- (salary_payment_id). When the advances are more than a salary, the rest is carried to the next one as a
-- 'carry' row (no expense: that money already left) made by that payment (carried_by_payment_id).
CREATE TABLE IF NOT EXISTS salary_advances (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  advance_date TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL CHECK (method IN ('drawer','cash','bank','carry')),
  expense_id INTEGER REFERENCES expenses(id),
  salary_payment_id INTEGER REFERENCES salary_payments(id),
  carried_by_payment_id INTEGER REFERENCES salary_payments(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_salary_advances_emp ON salary_advances(employee_id, salary_payment_id);

-- Cash for Bankak: the customer takes cash from the drawer and sends the same amount by Bankak (no fee).
-- On its own (sale_id NULL), or with a sale paid by Bankak: the customer then transfers the sale total plus
-- this amount in one transfer (the sale's bank payment row + this row). The cash leaves the drawer (shift_id).
-- matched_at/by: ticked on the Bankak transfers page (a transfer with a sale is ticked on its sale payment).
CREATE TABLE IF NOT EXISTS cash_exchanges (
  id INTEGER PRIMARY KEY,
  amount REAL NOT NULL CHECK (amount > 0),
  bank_ref TEXT NOT NULL,
  sale_id INTEGER REFERENCES sales(id),
  shift_id INTEGER NOT NULL REFERENCES shifts(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  note TEXT,
  matched_at TEXT,
  matched_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_cash_exchanges_shift ON cash_exchanges(shift_id);
CREATE INDEX IF NOT EXISTS idx_cash_exchanges_sale ON cash_exchanges(sale_id);

-- Owners' debts (مديونية): money an admin takes from the pharmacy ('withdrawal') and pays back ('repayment').
-- Not an expense: it does not touch profit. method 'drawer' = cash out of (or back into) the till during a shift
-- (shift_id), 'bank' = a Bankak transfer. at_close = 1: the cash taken out when the shift was closed (the
-- shift's taken_out): it was counted before it left, so it does not change the shift's expected cash.
CREATE TABLE IF NOT EXISTS owner_debts (
  id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('withdrawal','repayment')),
  amount REAL NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL CHECK (method IN ('drawer','bank')),
  entry_date TEXT NOT NULL,
  shift_id INTEGER REFERENCES shifts(id),
  at_close INTEGER NOT NULL DEFAULT 0,
  bank_ref TEXT,
  note TEXT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT,
  updated_by INTEGER REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_owner_debts_owner ON owner_debts(owner_id);
CREATE INDEX IF NOT EXISTS idx_owner_debts_shift ON owner_debts(shift_id);
CREATE INDEX IF NOT EXISTS idx_owner_debts_date ON owner_debts(entry_date);

-- Manual customer debts (دين يدوي): owed without an invoice ('debt'), and what was paid back ('payment').
-- method of a debt: 'none' = an old balance, no money moves; 'drawer' = cash lent from the till (shift_id).
-- method of a payment: how it was received. matched_at/by: ticked on the Bankak transfers page.
CREATE TABLE IF NOT EXISTS customer_debts (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  kind TEXT NOT NULL CHECK (kind IN ('debt','payment')),
  amount REAL NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL,
  entry_date TEXT NOT NULL,
  shift_id INTEGER REFERENCES shifts(id),
  bank_ref TEXT,
  note TEXT,
  matched_at TEXT,
  matched_by INTEGER REFERENCES users(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  CHECK ((kind = 'debt' AND method IN ('none','drawer')) OR (kind = 'payment' AND method IN ('cash','bank','card')))
);
CREATE INDEX IF NOT EXISTS idx_customer_debts_customer ON customer_debts(customer_id);
CREATE INDEX IF NOT EXISTS idx_customer_debts_shift ON customer_debts(shift_id);
`;

const DEFAULT_SETTINGS = {
  pharmacy_name: 'صيدلية كوالالمبور',
  pharmacy_address: '',
  pharmacy_phone: '',
  currency: 'ج.س',
  receipt_footer: 'شكراً لزيارتكم — نتمنى لكم الشفاء العاجل',
  expiry_alert_days: '90',
  critical_expiry_days: '7',
  receipt_width_mm: '80',
  tax_number: '',
  // Sidebar pages the admin hides from pharmacists: comma-separated page keys (see PHARMACIST_PAGES in api/auth.js).
  pharmacist_hidden_pages: '',
  // Profit percentage over the purchase price for medicines without their own (see pricing.js). Empty = off.
  default_markup_percent: '',
  // Sale prices are rounded up to the next multiple of this (see pricing.js). Empty = no rounding.
  price_round_to: '1000',
};

function openDatabase(file, { backupDir = null } = {}) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  db.exec(SCHEMA);

  // v1: session tokens are stored hashed. Older rows hold usable plain tokens, so drop them (users log in again).
  if (db.prepare('PRAGMA user_version').get().user_version < 1) {
    db.exec('DELETE FROM sessions; PRAGMA user_version = 1;');
  }

  // v2: money tracking. Sales belong to a cash-drawer shift, purchase orders track what was paid,
  // and every receipt is a row in sale_payments. Invoices made before this version get their
  // payment (and refund, if returned) rows created once, so reports cover the old data too.
  addColumn(db, 'sales', 'shift_id', 'INTEGER REFERENCES shifts(id)');
  addColumn(db, 'purchase_orders', 'paid', 'REAL NOT NULL DEFAULT 0');
  // Bank transfers: the customer's transaction number (last 4 digits or more), and the admin's check against the bank account.
  addColumn(db, 'sale_payments', 'bank_ref', 'TEXT');
  addColumn(db, 'sale_payments', 'matched_at', 'TEXT');
  addColumn(db, 'sale_payments', 'matched_by', 'INTEGER REFERENCES users(id)');
  // Supplier accounts: the agreed date of the next payment, and one payment split over several orders
  // shares a group_id (the id of its first row).
  addColumn(db, 'suppliers', 'next_payment_date', 'TEXT');
  // The supplier's own Bankak account, to transfer payments to.
  addColumn(db, 'suppliers', 'bank_account', 'TEXT');
  addColumn(db, 'suppliers', 'bank_account_name', 'TEXT');
  addColumn(db, 'supplier_payments', 'group_id', 'INTEGER');
  // Boxes of several strips. Stock, cost_price and sell_price stay per strip (the smallest unit sold);
  // pack_size is the number of strips in a box (1 = no boxes) and pack_price the price of a whole box.
  // sale_items.quantity is in strips too; its pack_size says how it was sold (N = by the box, 1 = by the strip).
  // purchase_order_items are entered in boxes: quantity = boxes, cost_price = per box, pack_size = strips per box.
  // A pharmacist the admin allows to change the price of a line at the till (for that sale only, never below cost).
  addColumn(db, 'users', 'can_edit_sale_price', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'medicines', 'pack_size', 'INTEGER NOT NULL DEFAULT 1');
  addColumn(db, 'medicines', 'pack_price', 'REAL NOT NULL DEFAULT 0');
  addColumn(db, 'sale_items', 'pack_size', 'INTEGER NOT NULL DEFAULT 1');
  addColumn(db, 'purchase_order_items', 'pack_size', 'INTEGER NOT NULL DEFAULT 1');
  addColumn(db, 'price_changes', 'old_pack_price', 'REAL');
  addColumn(db, 'price_changes', 'new_pack_price', 'REAL');
  // Profit percentage of one medicine (NULL = the default percentage); price_manual = 1: never priced automatically.
  addColumn(db, 'medicines', 'markup_percent', 'REAL');
  addColumn(db, 'medicines', 'price_manual', 'INTEGER NOT NULL DEFAULT 0');
  // A typed sale price: its difference from the default percentage (56% with -4.8 = 51.2%), see pricing.js.
  addColumn(db, 'medicines', 'markup_offset', 'REAL');
  // How the medicine was priced before a price change that also changed it (JSON), so undo puts it back.
  addColumn(db, 'price_changes', 'old_pricing', 'TEXT');
  addColumn(db, 'price_changes', 'batch_id', 'INTEGER REFERENCES price_batches(id)');
  // A price batch that is not a change of the default percentage (e.g. the one-time rounding below) says what it was.
  addColumn(db, 'price_batches', 'note', 'TEXT');
  // Cash carried from shift to shift (see the shifts table).
  addColumn(db, 'shifts', 'carried_cash', 'REAL');
  addColumn(db, 'shifts', 'opening_difference', 'REAL');
  addColumn(db, 'shifts', 'taken_out', 'REAL NOT NULL DEFAULT 0');
  addColumn(db, 'shifts', 'taken_out_note', 'TEXT');
  addColumn(db, 'shifts', 'left_in_drawer', 'REAL');
  // Cash a pharmacist takes for himself during a shift is a salary advance (self_taken = 1) of the employee
  // his login belongs to (employees.user_id, one employee per login).
  addColumn(db, 'employees', 'user_id', 'INTEGER REFERENCES users(id)');
  addColumn(db, 'salary_advances', 'self_taken', 'INTEGER NOT NULL DEFAULT 0');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_employees_user ON employees(user_id) WHERE user_id IS NOT NULL');
  // Sessions end after an hour without real use (last_active) or once the browser is closed and its page
  // stops checking in (last_seen). Older sessions have 0 in both, so they end and the user logs in again.
  addColumn(db, 'sessions', 'last_active', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'sessions', 'last_seen', 'INTEGER NOT NULL DEFAULT 0');
  // Returns of part of an invoice (sale_returns). sales.total and cost_total are what is left after them;
  // returned_total / returned_cost add up the returns, so total + returned_total is what was first sold.
  // sale_items and sale_item_batches keep what was sold and count how much of it (in strips) came back.
  addColumn(db, 'sales', 'returned_total', 'REAL NOT NULL DEFAULT 0');
  addColumn(db, 'sales', 'returned_cost', 'REAL NOT NULL DEFAULT 0');
  addColumn(db, 'sale_items', 'returned_quantity', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'sale_items', 'returned_total', 'REAL NOT NULL DEFAULT 0');
  addColumn(db, 'sale_items', 'returned_cost', 'REAL NOT NULL DEFAULT 0');
  addColumn(db, 'sale_item_batches', 'returned_quantity', 'INTEGER NOT NULL DEFAULT 0');
  if (db.prepare('PRAGMA user_version').get().user_version < 2) {
    db.exec(`
      BEGIN;
      INSERT INTO sale_payments (sale_id, amount, method, user_id, created_at)
        SELECT id, paid, CASE payment_method WHEN 'bank' THEN 'bank' WHEN 'card' THEN 'card' ELSE 'cash' END, user_id, created_at
        FROM sales WHERE paid > 0 AND NOT EXISTS (SELECT 1 FROM sale_payments p WHERE p.sale_id = sales.id);
      INSERT INTO sale_payments (sale_id, amount, method, user_id, created_at, note)
        SELECT id, -paid, CASE payment_method WHEN 'bank' THEN 'bank' WHEN 'card' THEN 'card' ELSE 'cash' END,
          COALESCE(returned_by, user_id), COALESCE(returned_at, created_at), 'مرتجع'
        FROM sales WHERE status = 'returned' AND paid > 0
          AND NOT EXISTS (SELECT 1 FROM sale_payments p WHERE p.sale_id = sales.id AND p.amount < 0);
      PRAGMA user_version = 2;
      COMMIT;
    `);
  }

  const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) insertSetting.run(k, v);

  // v3: sale prices are rounded up to the next 1,000. Prices saved before are rounded once, as one price
  // batch, so the admin can undo it from the settings page like a percentage change.
  if (db.prepare('PRAGMA user_version').get().user_version < 3) roundSavedPrices(db, backupDir);

  const { n } = db.prepare('SELECT COUNT(*) AS n FROM users').get();
  if (n === 0) {
    db.prepare(
      `INSERT INTO users (username, full_name, password_hash, role, must_change_password)
       VALUES ('admin', 'مدير النظام', ?, 'admin', 1)`
    ).run(hashPassword('admin123'));
  }
  return db;
}

/**
 * Round every saved sale price up to the step (see pricing.roundPrice), logged as one undoable price batch.
 * A backup is taken first when any price changes (if a backup folder is given).
 */
function roundSavedPrices(db, backupDir) {
  const { roundPrice, priceStep } = require('./pricing');
  const step = priceStep(db);
  if (!step) return db.exec('PRAGMA user_version = 3');
  const changes = db
    .prepare('SELECT id, sell_price, pack_size, pack_price FROM medicines')
    .all()
    .map((m) => ({ m, sell: roundPrice(m.sell_price, step), pack: m.pack_size > 1 ? roundPrice(m.pack_price, step) : m.pack_price }))
    .filter(({ m, sell, pack }) => sell !== m.sell_price || pack !== m.pack_price);
  if (changes.length && backupDir) {
    const name = require('./backup').createBackup(db, backupDir, 'rounding');
    console.log(`[rounding] backup before rounding ${changes.length} prices up to ${step}: ${name}`);
  }
  transaction(db, () => {
    if (changes.length) {
      const percent = db.prepare("SELECT value FROM settings WHERE key = 'default_markup_percent'").get()?.value;
      const pct = percent == null || String(percent).trim() === '' ? null : Number(percent);
      // Same percentage before and after: undoing this batch puts the prices back and leaves the percentage alone.
      const batchId = Number(
        db.prepare('INSERT INTO price_batches (old_percent, new_percent, note) VALUES (?,?,?)')
          .run(pct, pct, `تقريب الأسعار لأعلى إلى أقرب ${step}`).lastInsertRowid
      );
      const update = db.prepare('UPDATE medicines SET sell_price = ?, pack_price = ? WHERE id = ?');
      const log = db.prepare(
        `INSERT INTO price_changes (medicine_id, old_price, new_price, old_pack_price, new_pack_price, batch_id)
         VALUES (?,?,?,?,?,?)`
      );
      for (const { m, sell, pack } of changes) {
        update.run(sell, pack, m.id);
        const boxes = m.pack_size > 1;
        log.run(m.id, m.sell_price, sell, boxes ? m.pack_price : null, boxes ? pack : null, batchId);
      }
    }
    db.exec('PRAGMA user_version = 3');
  });
}

/** Add a column to an existing table if it is not there yet (new installs and upgrades take the same path). */
function addColumn(db, table, column, definition) {
  const has = db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
  if (!has) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

/** Run fn inside a transaction; rolls back on any thrown error. */
function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * A handle that always points at the current connection, so restoring a backup (backup.restoreDatabase)
 * can replace the connection while the server runs. `db` is used like the connection itself. Code that
 * kept a prepared statement across requests would keep the old connection, so statements are prepared per use.
 */
function swappableDatabase(initial) {
  let current = initial;
  const db = new Proxy(
    {},
    {
      get(_, prop) {
        const value = current[prop];
        return typeof value === 'function' ? value.bind(current) : value;
      },
    }
  );
  return {
    db,
    swap(next) {
      current = next;
    },
  };
}

module.exports = { openDatabase, transaction, swappableDatabase };
