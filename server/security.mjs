import { randomBytes, scrypt as scryptCb, timingSafeEqual, createHash, createCipheriv, createDecipheriv, createHmac } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
const scrypt = promisify(scryptCb);
export async function passwordHash(password) {
  const salt = randomBytes(16).toString('hex');
  return salt + ':' + (await scrypt(password, salt, 64)).toString('hex');
}
export async function passwordMatches(password, hash) {
  const [salt, value] = hash.split(':');
  const actual = await scrypt(password, salt, 64);
  return timingSafeEqual(Buffer.from(value, 'hex'), actual);
}
export const hashToken = value => createHash('sha256').update(value).digest('hex');
let masterKey;
export async function loadMasterKey() {
  const dir = process.env.DATA_DIR ?? '.data';
  await mkdir(dir, {
    recursive: true,
    mode: 0o700
  });
  const file = path.join(dir, 'master.key');
  try {
    masterKey = await readFile(file);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    const key = randomBytes(32);
    try {
      await writeFile(file, key, {
        mode: 0o600,
        flag: 'wx'
      });
      masterKey = key;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      masterKey = await readFile(file);
    }
  }
  if (masterKey.length !== 32) throw new Error('加密主密钥损坏');
}
// A separate key for sealing exported answer records (bank-records.mjs), derived
// so the encryption key itself is never used for anything else.
export function recordsSealKey() {
  if (!masterKey) throw new Error('加密主密钥尚未加载');
  return createHmac('sha256', masterKey).update('quizkit-records-seal').digest();
}
export function encrypt(value) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', masterKey, iv);
  const data = Buffer.concat([c.update(value, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), data].map(b => b.toString('base64')).join('.');
}
export function decrypt(value) {
  const [iv, tag, data] = value.split('.').map(s => Buffer.from(s, 'base64'));
  const c = createDecipheriv('aes-256-gcm', masterKey, iv);
  c.setAuthTag(tag);
  return Buffer.concat([c.update(data), c.final()]).toString('utf8');
}
