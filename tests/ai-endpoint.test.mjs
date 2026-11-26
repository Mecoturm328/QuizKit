import test from 'node:test';
import assert from 'node:assert/strict';
import { validateEndpoint } from '../server/ai-endpoint.mjs';
test('公网、内网、回环与 IPv6 地址支持 HTTP/HTTPS 和自定义端口', async () => {
  for (const host of ['1.1.1.1', '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '100.64.0.1', '198.18.0.101', '[::1]', '[::ffff:127.0.0.1]', '[fc00::1]', '[2606:4700:4700::1111]']) {
    for (const scheme of ['http', 'https']) {
      const result = await validateEndpoint(`${scheme}://${host}:11434/v1`);
      assert.equal(result.url.port, '11434');
      assert.equal(result.url.pathname, '/v1');
      assert.equal(result.url.protocol, scheme + ':');
    }
  }
});
test('支持本机、Docker 宿主机及服务名，保留原域名并使用解析后的地址', async () => {
  for (const host of ['localhost', 'host.docker.internal', 'ollama', 'api.deepseek.com']) {
    const address = {
      address: '192.168.1.5',
      family: 4
    };
    const result = await validateEndpoint(`http://${host}:8000/v1`, async (name, options) => {
      assert.equal(name, host);
      assert.deepEqual(options, {
        all: true
      });
      return [address];
    });
    assert.equal(result.url.hostname, host);
    assert.deepEqual(result.address, address);
  }
});
test('双栈域名优先 IPv4，只有 IPv6 时仍可用', async () => {
  const v6 = {
      address: '::1',
      family: 6
    },
    v4 = {
      address: '127.0.0.1',
      family: 4
    };
  assert.deepEqual((await validateEndpoint('http://localhost:8000', async () => [v6, v4])).address, v4);
  assert.deepEqual((await validateEndpoint('http://localhost:8000', async () => [v6])).address, v6);
});
test('DNS 失败和空结果分别返回可操作提示', async () => {
  await assert.rejects(validateEndpoint('https://api.example.com', async () => {
    throw new Error('dns failure');
  }), {
    code: 'AI_DNS_FAILED',
    status: 400
  });
  await assert.rejects(validateEndpoint('https://api.example.com', async () => []), {
    code: 'AI_DNS_EMPTY',
    status: 400
  });
});
test('仍拒绝非 HTTP 协议、URL 凭据、查询参数和非法端口', async () => {
  let resolved = false;
  for (const url of ['bad url', 'file:///etc/passwd', 'ftp://localhost', 'https://user:secret@api.example.com', 'https://api.example.com?key=secret', 'https://api.example.com/#x', 'http://localhost:0', 'http://localhost:65536']) await assert.rejects(validateEndpoint(url, async () => {
    resolved = true;
    return [];
  }), {
    code: 'AI_URL_INVALID'
  });
  assert.equal(resolved, false);
});
