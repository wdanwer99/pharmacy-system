'use strict';
// Forgot the admin password? Run `npm run reset-admin` (server can stay running).
// Resets user "admin" to password "admin123" and activates it; it must be changed at next login.
const path = require('node:path');
const { openDatabase } = require('../server/db');
const { hashPassword } = require('../server/security');

const db = openDatabase(process.env.DB_FILE || path.join(__dirname, '..', 'data', 'pharmacy.db'));
const existing = db.prepare("SELECT id FROM users WHERE username = 'admin'").get();
if (existing) {
  db.prepare("UPDATE users SET password_hash = ?, active = 1, role = 'admin', must_change_password = 1 WHERE id = ?")
    .run(hashPassword('admin123'), existing.id);
} else {
  db.prepare("INSERT INTO users (username, full_name, password_hash, role, must_change_password) VALUES ('admin', 'مدير النظام', ?, 'admin', 1)")
    .run(hashPassword('admin123'));
}
db.prepare('DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE username = ?)').run('admin');
db.close();
console.log('تمت إعادة تعيين المستخدم admin — كلمة المرور: admin123 (سيُطلب تغييرها عند الدخول)');
