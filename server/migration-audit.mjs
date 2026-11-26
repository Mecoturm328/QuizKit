import { readFile, readdir, stat, lstat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash, createDecipheriv } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const requiredTables = ['users', 'sessions', 'banks', 'questions', 'progress', 'attempts', 'ai_configs'];
const fail = message => {
  throw new Error(message);
};
async function sha(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
async function walk(root, relative = '') {
  const files = [];
  for (const e of await readdir(path.join(root, relative), {
    withFileTypes: true
  })) {
    const name = relative ? `${relative}/${e.name}` : e.name;
    if (e.isSymbolicLink()) fail('备份中存在链接，停止恢复');
    if (e.isDirectory()) files.push(...(await walk(root, name))); else if (e.isFile()) files.push(name); else fail('备份中存在不支持的特殊文件');
  }
  return files.sort();
}
export async function checkBackup(root) {
  const digest = (await readFile(path.join(root, 'manifest.sha256'), 'utf8')).trim().split(/\s+/)[0];
  if (!/^[a-f0-9]{64}$/i.test(digest) || (await sha(path.join(root, 'manifest.json'))) !== digest.toLowerCase()) fail('备份清单校验失败，请重新传输完整备份');
  const m = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8'));
  if (m.format !== 'quizkit-migration-v1' || !Number.isInteger(m.postgresMajor) || m.postgresMajor < 12 || m.postgresMajor > 18) fail('备份格式不支持，或源 PostgreSQL 版本高于目标 18');
  if (!m.counts || !requiredTables.every(t => Object.hasOwn(m.counts, t))) fail('备份缺少 QuizKit 核心数据表');
  for (const [t, n] of Object.entries(m.counts)) if (!t || !Number.isSafeInteger(n) || n < 0) fail('数据数量清单无效');
  if (!Array.isArray(m.files) || m.files.length < 2) fail('备份文件清单无效');
  const seen = new Set();
  for (const f of m.files) {
    if (typeof f.path !== 'string' || f.path.includes('\\') || f.path.startsWith('/') || f.path.split('/').some(p => !p || p === '.' || p === '..') || seen.has(f.path) || ['manifest.json', 'manifest.sha256'].includes(f.path)) fail('备份文件路径无效');
    if (!/^(database\.dump|app-data\/.+|source-config\/.+)$/.test(f.path)) fail('备份含非迁移文件');
    seen.add(f.path);
    const absolute = path.join(root, f.path),
      info = await lstat(absolute);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== f.bytes || (await sha(absolute)) !== f.sha256) fail('备份文件完整性校验失败：' + f.path);
  }
  if (!seen.has('database.dump') || !seen.has('app-data/master.key')) fail('缺少数据库备份或原 AI 加密主密钥');
  if ((await stat(path.join(root, 'app-data/master.key'))).size !== 32) fail('原 AI 加密主密钥长度错误');
  const actual = await walk(root),
    expected = [...seen, 'manifest.json', 'manifest.sha256'].sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) fail('备份目录含未校验的额外文件，请使用原始导出目录');
  return m;
}
export async function verifyDatabase(client, manifest, key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) fail('恢复后的加密主密钥无效');
  const counts = {};
  for (const [table, expected] of Object.entries(manifest.counts)) {
    const identifier = '"' + table.replaceAll('"', '""') + '"';
    const {
      rows: [r]
    } = await client.query(`SELECT count(*)::text AS n FROM public.${identifier}`);
    if (BigInt(r.n) !== BigInt(expected)) fail('恢复后的数据数量不一致：' + table);
    counts[table] = Number(r.n);
  }
  const {
    rows
  } = await client.query('SELECT encrypted_key FROM ai_configs WHERE encrypted_key IS NOT NULL');
  for (const r of rows) {
    try {
      const parts = r.encrypted_key.split('.');
      if (parts.length !== 3) throw new Error();
      const [iv, tag, data] = parts.map(v => Buffer.from(v, 'base64'));
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      decipher.update(data);
      decipher.final();
    } catch {
      fail('AI 密钥解密验证失败，原 master.key 与数据库不匹配；网站尚未启动');
    }
  }
  return {
    counts,
    encryptedKeysVerified: rows.length
  };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let pool;
  try {
    const [mode, root] = process.argv.slice(2);
    if (!['check-backup', 'verify'].includes(mode) || !root) fail('用法：migration-audit.mjs check-backup|verify 备份目录');
    const manifest = await checkBackup(root);
    if (mode === 'check-backup') {
      console.log('备份文件、源版本和校验和检查通过。');
    } else {
      const restoredRoot = process.env.DATA_DIR || '.data';
      for (const f of manifest.files.filter(f => f.path.startsWith('app-data/'))) {
        const restored = path.join(restoredRoot, f.path.slice('app-data/'.length));
        if ((await stat(restored)).size !== f.bytes || (await sha(restored)) !== f.sha256) fail('恢复后的应用数据文件校验失败：' + f.path);
      }
      const db = await import('./db.mjs');
      pool = db.pool;
      await db.migrate();
      const key = await readFile(path.join(process.env.DATA_DIR || '.data', 'master.key'));
      const result = await verifyDatabase(pool, manifest, key);
      console.log(JSON.stringify({
        verified: true,
        ...result
      }));
    }
  } catch (error) {
    console.error('迁移校验未通过：' + error.message);
    process.exitCode = 1;
  } finally {
    await pool?.end();
  }
}
