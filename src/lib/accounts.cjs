'use strict';
const crypto = require('node:crypto');
const scrypt = require('node:util').promisify(crypto.scrypt);
const fs = require('node:fs');
const path = require('node:path');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
async function hashPassword(value) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + (await scrypt(value, salt, 32)).toString('hex');
}
async function verifyPassword(value, hash) {
  const [salt, expected] = (hash || '0'.repeat(32) + ':' + '0'.repeat(64)).split(':');
  const actual = await scrypt(typeof value === 'string' && value.length <= 128 ? value : '', salt, 32);
  return /^[a-f0-9]{64}$/.test(expected || '') && crypto.timingSafeEqual(actual, Buffer.from(expected, 'hex')) && Boolean(hash);
}
function safeEqualDigest(rawValue, expectedHex) {
  const actual = Buffer.from(digest(typeof rawValue === 'string' ? rawValue : ''), 'hex');
  const expected = /^[a-f0-9]{64}$/.test(expectedHex || '') ? Buffer.from(expectedHex, 'hex') : Buffer.alloc(32);
  return crypto.timingSafeEqual(actual, expected) && /^[a-f0-9]{64}$/.test(expectedHex || '');
}
function passwordValue(value, requireCondition) {
  requireCondition(typeof value === 'string' && value.length >= 10 && value.length <= 128, '密码长度应为 10 至 128 个字符。');
  return value;
}
function setupCredential(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, 'setup-token.json');
  let saved;
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  if (!saved || saved.expires <= Date.now()) {
    saved = { token: crypto.randomBytes(32).toString('hex'), expires: Date.now() + 86400000 };
    fs.writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
  }
  fs.chmodSync(file, 0o600);
  return { file, valid(token) {
    return typeof token === 'string' && saved.expires > Date.now() && digest(token) === digest(saved.token);
  }};
}
async function issueToken(db, userId, actor) {
  const token = crypto.randomBytes(32).toString('hex');
  await db.run('UPDATE account_tokens SET used_at=now() WHERE user_id=? AND used_at IS NULL', userId);
  await db.run("INSERT INTO account_tokens(token_hash,user_id,purpose,expires_at,created_by) VALUES (?,?,'password',?,?)", digest(token), userId, new Date(Date.now()+1800000).toISOString(), actor);
  return token;
}
function encryptSecret(payload, keyHex) {
  const key = Buffer.from(keyHex, 'hex');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}
function decryptSecret(box, keyHex) {
  try {
    const [ivHex, tagHex, dataHex] = String(box || '').split(':');
    const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8'));
  } catch {
    return null;
  }
}
module.exports = { hashPassword, verifyPassword, safeEqualDigest, passwordValue, digest, setupCredential, issueToken, encryptSecret, decryptSecret };
