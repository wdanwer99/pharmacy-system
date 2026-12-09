'use strict';
// A self-signed HTTPS certificate, made on this computer with no internet and no extra programs.
// Phones only let a web page use the camera over HTTPS, so the phone scanner page needs it. The browser
// warns once that the certificate is not from a known authority; after "Proceed" the page works normally.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// ---------- minimal DER (ASN.1) encoding ----------
function len(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let x = n; x > 0; x >>= 8) bytes.unshift(x & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
const tlv = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), len(body.length), body]);
};
const seq = (...p) => tlv(0x30, ...p);
const set = (...p) => tlv(0x31, ...p);
function oid(dotted) {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  const out = [40 * a + b];
  for (const n of rest) {
    const chunk = [n & 0x7f];
    for (let x = n >> 7; x > 0; x >>= 7) chunk.unshift(0x80 | (x & 0x7f));
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}
function integer(buf) {
  let i = 0;
  while (i < buf.length - 1 && buf[i] === 0) i++;
  buf = buf.subarray(i);
  return tlv(0x02, buf[0] & 0x80 ? Buffer.concat([Buffer.from([0]), buf]) : buf);
}
function time(d) {
  const s = d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z'; // YYYYMMDDHHMMSSZ
  return d.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(s.slice(2))) : tlv(0x18, Buffer.from(s));
}

const ECDSA_SHA256 = seq(oid('1.2.840.10045.4.3.2'));

/** Build a self-signed certificate for `names` (host names and IP addresses). Returns { key, cert } as PEM. */
function createCertificate(names, { days = 800 } = {}) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const name = seq(set(seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from('Pharmacy System (local)')))));
  const now = Date.now();
  const alt = names.map((n) => {
    if (/^\d+\.\d+\.\d+\.\d+$/.test(n)) return tlv(0x87, Buffer.from(n.split('.').map(Number)));
    return tlv(0x82, Buffer.from(n));
  });
  const extensions = tlv(0xa3, seq(
    seq(oid('2.5.29.19'), tlv(0x04, seq())), // basicConstraints: not a CA
    seq(oid('2.5.29.37'), tlv(0x04, seq(oid('1.3.6.1.5.5.7.3.1')))), // extKeyUsage: serverAuth
    seq(oid('2.5.29.17'), tlv(0x04, seq(...alt))), // subjectAltName
  ));
  const tbs = seq(
    tlv(0xa0, integer(Buffer.from([2]))), // version 3
    integer(crypto.randomBytes(16)),
    ECDSA_SHA256,
    name,
    seq(time(new Date(now - 24 * 3600 * 1000)), time(new Date(now + days * 24 * 3600 * 1000))),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    extensions,
  );
  const signature = crypto.sign('sha256', tbs, privateKey); // DER-encoded ECDSA signature
  const der = seq(tbs, ECDSA_SHA256, tlv(0x03, Buffer.from([0]), signature));
  const b64 = der.toString('base64').match(/.{1,64}/g).join('\n');
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`,
  };
}

/** This computer's names and IPv4 addresses, for the certificate. */
function localNames() {
  const names = new Set(['localhost', '127.0.0.1', os.hostname()]);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4') names.add(a.address);
  }
  return [...names].filter((n) => /^[A-Za-z0-9.-]+$/.test(n));
}

/**
 * The certificate kept in `dir` (made on first use). A new one is made when it is about to expire or does
 * not cover this computer's current addresses, so phones see the warning again only after a change.
 */
function loadCertificate(dir) {
  const keyFile = path.join(dir, 'https-key.pem');
  const certFile = path.join(dir, 'https-cert.pem');
  const names = localNames();
  try {
    const key = fs.readFileSync(keyFile, 'utf8');
    const cert = fs.readFileSync(certFile, 'utf8');
    const x = new crypto.X509Certificate(cert);
    const covered = names.every((n) => x.checkHost(n) || x.checkIP(n));
    if (covered && new Date(x.validTo).getTime() > Date.now() + 30 * 24 * 3600 * 1000) return { key, cert };
  } catch {}
  const made = createCertificate(names);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(keyFile, made.key, { mode: 0o600 });
  fs.writeFileSync(certFile, made.cert);
  return made;
}

module.exports = { createCertificate, loadCertificate };
