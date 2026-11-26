import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadMasterKey, encrypt, decrypt, passwordHash, passwordMatches } from '../server/security.mjs';
test('密码使用独立盐，不存明文', async () => {
  const first = await passwordHash('test-password');
  const second = await passwordHash('test-password');
  assert.notEqual(first, second);
  assert.equal(await passwordMatches('test-password', first), true);
  assert.equal(await passwordMatches('wrong-password', first), false);
});
test('AI 密钥加密、随机 nonce、篡改检测和主密钥持久化', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'clarity-key-test-'));
  process.env.DATA_DIR = dir;
  try {
    await loadMasterKey();
    const first = encrypt('test-api-key'),
      second = encrypt('test-api-key');
    assert.notEqual(first, second);
    assert.equal(first.includes('test-api-key'), false);
    assert.equal(decrypt(first), 'test-api-key');
    const parts = first.split('.');
    const cipher = Buffer.from(parts[2], 'base64');
    cipher[0] ^= 1;
    parts[2] = cipher.toString('base64');
    assert.throws(() => decrypt(parts.join('.')));
    await loadMasterKey();
    assert.equal(decrypt(second), 'test-api-key');
    assert.equal((await stat(path.join(dir, 'master.key'))).mode & 0o777, 0o600);
  } finally {
    delete process.env.DATA_DIR;
    await rm(dir, {
      recursive: true,
      force: true
    });
  }
});
