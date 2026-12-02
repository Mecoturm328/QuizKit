import http from 'node:http';
import https from 'node:https';
export function postAIJson(url, address, body, {
  apiKey,
  timeoutMs = 90000
} = {}) {
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('不支持的 AI 请求协议');
  const transport = url.protocol === 'http:' ? http : https;
  return new Promise((resolve, reject) => {
    const request = transport.request(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? {
          Authorization: `Bearer ${apiKey}`
        } : {})
      },
      lookup: (_host, options, cb) => options.all ? cb(null, [address]) : cb(null, address.address, address.family)
    }, response => {
      const chunks = [];
      let length = 0;
      response.on('data', chunk => {
        length += chunk.length;
        if (length > 2_000_000) {
          request.destroy(Object.assign(new Error('AI 返回内容过大'), {
            status: 502
          }));
          return;
        }
        chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => {
        // Do not redirect a request carrying API credentials to another endpoint.
        // upstreamStatus lets a caller tell "this request shape was refused"
        // (e.g. a server without function calling) from key/quota/server
        // errors; the client still sees the generic 502.
        if (response.statusCode < 200 || response.statusCode >= 300) return reject(Object.assign(new Error(`AI 服务返回 ${response.statusCode}，请检查地址、密钥、模型名称和额度`), {
          status: 502,
          upstreamStatus: response.statusCode
        }));
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString()));
        } catch {
          reject(Object.assign(new Error('AI 服务返回了无效 JSON'), {
            status: 502
          }));
        }
      });
    });
    const timer = setTimeout(() => request.destroy(Object.assign(new Error('AI 请求超时，请检查服务地址和网络连接'), {
      status: 504
    })), timeoutMs);
    request.on('close', () => clearTimeout(timer));
    request.on('error', error => {
      if (error.code === 'ECONNREFUSED') return reject(Object.assign(new Error('无法连接 AI 服务，请确认服务已启动且端口可访问。Docker 访问宿主机请使用 host.docker.internal'), {
        status: 502
      }));
      reject(error);
    });
    request.end(body);
  });
}
