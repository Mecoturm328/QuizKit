import test from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../src/api.js';

// 「停止生成」可能落在响应体还在传的时候：那是中止，不能当成一份「成功」的异常结果交出去。
test('读响应体时被中止：抛出中止错误；没中止时读不出 JSON 仍按服务异常处理', async () => {
  const original = globalThis.fetch;
  try {
    const stop = new AbortController();
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => {
        stop.abort();
        throw new DOMException('aborted', 'AbortError');
      }
    });
    await assert.rejects(api('/ai/chat', {
      method: 'POST',
      body: {},
      signal: stop.signal
    }), error => error.name === 'AbortError');
    globalThis.fetch = async () => ({
      ok: false,
      status: 502,
      json: async () => {
        throw new SyntaxError('bad json');
      }
    });
    await assert.rejects(api('/x'), error => error.status === 502 && /服务返回异常/.test(error.message));
  } finally {
    globalThis.fetch = original;
  }
});
