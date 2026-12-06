'use strict';
const crypto = require('node:crypto');

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  const [scheme, saltHex, hashHex] = String(stored).split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

function newToken() {
  return crypto.randomBytes(32).toString('hex');
}

/** Sessions are stored by hash, so a copy of the database (or a backup) cannot be used to hijack a login. */
function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/** Short random password for first-time / reset logins (must be changed at next login). */
function randomPassword() {
  return crypto.randomBytes(6).toString('base64url');
}

const isAdmin = (user) => user?.role === 'admin';

/** Purchase costs and profit are for admins only: strip them from rows sent to other users. */
function hideCosts(user, data) {
  if (isAdmin(user) || data == null) return data;
  for (const row of Array.isArray(data) ? data : [data]) {
    if (row && typeof row === 'object') {
      delete row.cost_price;
      delete row.cost_total;
      delete row.markup_percent; // with the sale price it would give the purchase price away
      delete row.markup_offset; // so would this, with the default percentage
    }
  }
  return data;
}

module.exports = { hashPassword, verifyPassword, newToken, hashToken, randomPassword, isAdmin, hideCosts };
