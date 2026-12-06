import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { validateEndpoint } from '../server/ai-endpoint.mjs';
import { postAIJson } from '../server/ai-transport.mjs';
test('本地 HTTP 模型支持自定义端口、无密钥和可选 Bearer 鉴权', async () => {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({
      url: req.url,
      host: req.headers.host,
      authorization: req.headers.authorization,
      body: JSON.parse(body)
    });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      choices: [{
        message: {
          content: '连接成功'
        }
      }]
    }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const port = server.address().port;
    const {
      url,
      address
    } = await validateEndpoint(`http://local-model.test:${port}/v1`, async () => [{
      address: '127.0.0.1',
      family: 4
    }]);
    url.pathname += '/chat/completions';
    for (const apiKey of [undefined, 'local-test-key']) {
      const result = await postAIJson(url, address, JSON.stringify({
        model: 'local-model',
        messages: [{
          role: 'user',
          content: 'test'
        }]
      }), {
        apiKey
      });
      assert.equal(result.choices[0].message.content, '连接成功');
    }
    assert.equal(requests[0].authorization, undefined);
    assert.equal(requests[1].authorization, 'Bearer local-test-key');
    assert.equal(requests[0].url, '/v1/chat/completions');
    assert.equal(requests[0].host, `local-model.test:${port}`);
    assert.equal(requests[0].body.model, 'local-model');
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
test('拒绝重定向、无效 JSON，并保留超时控制', async () => {
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests++;
    if (req.url === '/redirect') {
      res.writeHead(302, {
        Location: '/target'
      });
      res.end();
    } else if (req.url === '/invalid') res.end('not json'); else if (req.url === '/slow') return; else res.end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const port = server.address().port,
      address = {
        address: '127.0.0.1',
        family: 4
      };
    await assert.rejects(postAIJson(new URL(`http://127.0.0.1:${port}/redirect`), address, '{}', {
      apiKey: 'never-redirect'
    }), {
      status: 502
    });
    assert.equal(requests, 1);
    await assert.rejects(postAIJson(new URL(`http://127.0.0.1:${port}/invalid`), address, '{}'), {
      status: 502
    });
    await assert.rejects(postAIJson(new URL(`http://127.0.0.1:${port}/slow`), address, '{}', {
      timeoutMs: 30
    }), {
      status: 504
    });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
test('非 2xx 带上上游状态码，提示语不变，便于区分「不支持工具」和密钥、额度问题', async () => {
  const server = http.createServer((req, res) => {
    res.statusCode = Number(req.url.slice(1));
    res.setHeader('Content-Type', 'application/json');
    res.end('{"error":{"message":"tools is not supported"}}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const port = server.address().port,
      address = {
        address: '127.0.0.1',
        family: 4
      };
    for (const status of [400, 401, 404, 422, 429, 500]) {
      await assert.rejects(postAIJson(new URL(`http://127.0.0.1:${port}/${status}`), address, '{}'), error => {
        assert.equal(error.status, 502);
        assert.equal(error.upstreamStatus, status);
        assert.equal(error.message, `AI 服务返回 ${status}，请检查地址、密钥、模型名称和额度`);
        assert.doesNotMatch(error.message, /not supported/, '上游返回的内容不进入提示语');
        return true;
      });
    }
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
test('停止生成：signal 一中止就断开上游请求，上游看到连接关闭；已中止的 signal 不发请求', async () => {
  let arrived;
  const reached = new Promise(resolve => arrived = resolve);
  let closed;
  const upstreamClosed = new Promise(resolve => closed = resolve);
  let requests = 0;
  // 模型迟迟不回：只有断开连接才会结束。
  const server = http.createServer((req, res) => {
    requests++;
    req.resume();
    res.on('close', closed);
    arrived();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const port = server.address().port;
    const {
      url,
      address
    } = await validateEndpoint(`http://local-model.test:${port}/v1`, async () => [{
      address: '127.0.0.1',
      family: 4
    }]);
    url.pathname += '/chat/completions';
    const stop = new AbortController();
    const pending = postAIJson(url, address, '{}', {
      signal: stop.signal
    });
    await reached;
    stop.abort();
    await assert.rejects(pending, error => error.status === 499 && error.stopped === true && !('upstreamStatus' in error));
    await upstreamClosed;
    await assert.rejects(postAIJson(url, address, '{}', {
      signal: stop.signal
    }), error => error.stopped === true);
    assert.equal(requests, 1, '已经停止的不再发出请求');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
test('回答传到一半时停止：仍报「已停止」（499），不是 ECONNRESET', async () => {
  let started;
  const streaming = new Promise(resolve => started = resolve);
  const server = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, {
      'Content-Type': 'application/json'
    });
    res.write('{"choices":[');
    started();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const {
      url,
      address
    } = await validateEndpoint(`http://local-model.test:${server.address().port}/v1`, async () => [{
      address: '127.0.0.1',
      family: 4
    }]);
    url.pathname += '/chat/completions';
    const stop = new AbortController();
    const pending = postAIJson(url, address, '{}', {
      signal: stop.signal
    });
    await streaming;
    await new Promise(resolve => setTimeout(resolve, 50));
    stop.abort();
    await assert.rejects(pending, error => error.status === 499 && error.stopped === true);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
