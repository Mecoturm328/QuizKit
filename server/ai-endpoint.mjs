import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
const fail = (message, code) => Object.assign(new Error(message), {
  status: 400,
  code
});

// The resolver argument is for deterministic tests; requests always use the system resolver.
export async function validateEndpoint(base, resolveHost = lookup) {
  let url;
  try {
    url = new URL(base);
  } catch {
    throw fail('请输入有效的 HTTP 或 HTTPS API 地址', 'AI_URL_INVALID');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.port === '0') throw fail('API 地址须为 HTTP 或 HTTPS，不能包含账号、查询参数或片段，端口须为 1–65535', 'AI_URL_INVALID');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addresses;
  try {
    addresses = isIP(host) ? [{
      address: host,
      family: isIP(host)
    }] : await resolveHost(host, {
      all: true
    });
  } catch {
    throw fail(`服务器无法解析 AI 服务域名 ${host}，请检查服务器的 DNS 或代理设置后重试`, 'AI_DNS_FAILED');
  }
  if (!addresses.length) throw fail(`AI 服务域名 ${host} 没有返回可用地址，请检查服务器的 DNS 设置`, 'AI_DNS_EMPTY');
  // Self-hosted deployments may connect to loopback, LAN, Docker service names and proxy addresses.
  // Pin the resolved IP while preserving the original hostname and HTTPS certificate checks.
  return {
    url,
    address: addresses.find(a => a.family === 4) ?? addresses[0]
  };
}
