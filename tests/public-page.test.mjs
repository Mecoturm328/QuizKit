import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { app } from '../server/app.mjs';
import { pool } from '../server/db.mjs';
test('未登录访问首页和静态资源正常，只有数据接口要求登录', async () => {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const path of ['/', '/login']) {
      const r = await fetch(base + path);
      assert.equal(r.status, 200);
      assert.match(r.headers.get('content-type'), /text\/html/);
      const html = await r.text();
      assert.match(html, /<title>QuizKit/);
      assert.match(html, /<div id="root"><\/div>/);
      assert(!r.headers.get('content-security-policy').includes('upgrade-insecure-requests'), '本地 HTTP 不应被 Safari 强制升级为 HTTPS');
    }
    const html = await (await fetch(base)).text();
    const script = html.match(/src="([^"]+\.js)"/)[1];
    assert.equal((await fetch(base + script)).status, 200);
    const auth = await fetch(base + '/api/me');
    assert.equal(auth.status, 401);
    assert.deepEqual(await auth.json(), {
      error: '请先登录'
    });
  } finally {
    await new Promise(resolve => server.close(resolve));
    await pool.end();
  }
});
