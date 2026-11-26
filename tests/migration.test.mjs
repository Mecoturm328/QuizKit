import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, readFile, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash, createCipheriv, randomBytes } from 'node:crypto';
import { checkBackup, verifyDatabase } from '../server/migration-audit.mjs';
const hash = value => createHash('sha256').update(value).digest('hex');
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'quizkit-migration-unit-'));
  await mkdir(path.join(root, 'app-data'));
  await mkdir(path.join(root, 'source-config'));
  const data = {
    'database.dump': Buffer.from('PGDMP test fixture'),
    'app-data/master.key': randomBytes(32),
    'source-config/.env': Buffer.from('private-fixture')
  };
  for (const [p, b] of Object.entries(data)) await writeFile(path.join(root, p), b);
  const m = {
    format: 'quizkit-migration-v1',
    postgresMajor: 18,
    counts: Object.fromEntries(['users', 'sessions', 'banks', 'questions', 'progress', 'attempts', 'ai_configs'].map(t => [t, 1])),
    files: Object.entries(data).map(([p, b]) => ({
      path: p,
      bytes: b.length,
      sha256: hash(b)
    }))
  };
  const save = async () => {
    const text = JSON.stringify(m);
    await writeFile(path.join(root, 'manifest.json'), text);
    await writeFile(path.join(root, 'manifest.sha256'), hash(text) + '  manifest.json\n');
  };
  await save();
  return {
    root,
    m,
    save
  };
}
test('迁移备份包括隐藏配置和原主密钥，并逐个验证字节数和校验和', async () => {
  const f = await fixture();
  try {
    assert.deepEqual(await checkBackup(f.root), f.m);
    await writeFile(path.join(f.root, 'database.dump'), 'corrupt');
    await assert.rejects(checkBackup(f.root), /完整性/);
  } finally {
    await rm(f.root, {
      recursive: true,
      force: true
    });
  }
});
test('缺文件、清单损坏、路径越界、重复、额外文件和较新 PostgreSQL 备份停止恢复', async () => {
  for (const change of [async f => {
    await rm(path.join(f.root, 'app-data/master.key'));
  }, async f => {
    await writeFile(path.join(f.root, 'manifest.json'), 'bad');
  }, async f => {
    f.m.files[0].path = '../private';
    await f.save();
  }, async f => {
    f.m.files.push(f.m.files[0]);
    await f.save();
  }, async f => {
    await writeFile(path.join(f.root, 'app-data/extra'), 'unexpected');
  }, async f => {
    f.m.postgresMajor = 19;
    await f.save();
  }, async f => {
    await symlink('master.key', path.join(f.root, 'app-data/link'));
  }]) {
    const f = await fixture();
    try {
      await change(f);
      await assert.rejects(checkBackup(f.root));
    } finally {
      await rm(f.root, {
        recursive: true,
        force: true
      });
    }
  }
});
test('恢复审计检查全部原表和 AI 密钥，数量不符或主密钥错误即失败', async () => {
  const key = randomBytes(32),
    iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key, iv),
    data = Buffer.concat([cipher.update('test-only-ai-key'), cipher.final()]);
  const encrypted = [iv, cipher.getAuthTag(), data].map(b => b.toString('base64')).join('.');
  let count = '2';
  const calls = [];
  const client = {
    query: async sql => {
      calls.push(sql);
      return sql.startsWith('SELECT count') ? {
        rows: [{
          n: count
        }]
      } : {
        rows: [{
          encrypted_key: encrypted
        }]
      };
    }
  };
  assert.deepEqual(await verifyDatabase(client, {
    counts: {
      users: 2,
      attempts: 2
    }
  }, key), {
    counts: {
      users: 2,
      attempts: 2
    },
    encryptedKeysVerified: 1
  });
  assert.equal(calls.length, 3);
  await assert.rejects(verifyDatabase(client, {
    counts: {
      users: 2
    }
  }, randomBytes(32)), /密钥解密验证失败/);
  count = '1';
  await assert.rejects(verifyDatabase(client, {
    counts: {
      users: 2
    }
  }, key), /数量不一致/);
});
