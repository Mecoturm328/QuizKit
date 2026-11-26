import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { newAttemptId } from '../src/uuid.mjs';
test('HTTP 下仅有 getRandomValues 时仍生成有效且不同的 UUID v4', () => {
  const httpCrypto = {
    getRandomValues: array => webcrypto.getRandomValues(array)
  };
  const ids = new Set(Array.from({
    length: 1000
  }, () => newAttemptId(httpCrypto)));
  assert.equal(ids.size, 1000);
  for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});
test('HTTPS 保留原生 UUID；缺少随机数功能时给出可读错误', () => {
  assert.equal(newAttemptId({
    randomUUID: () => 'native-id'
  }), 'native-id');
  assert.throws(() => newAttemptId({}), /浏览器不支持/);
});
