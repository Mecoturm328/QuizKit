import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// The service worker runs in a worker global the browser provides, so it is
// loaded here against a stub of that global. This checks the routing decisions
// that matter: answers and progress must never be served from a cache, and the
// app has to stay installable, which requires a fetch handler that can answer a
// navigation offline.
async function loadWorker({
  offline = false
} = {}) {
  let isOffline = offline;
  const source = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
  const listeners = {};
  const caches = new Map();
  const puts = [];
  const deleted = [];
  let fetchCalls = 0;
  const cacheFor = name => {
    if (!caches.has(name)) caches.set(name, new Map());
    return caches.get(name);
  };
  // content-type matters: the worker only stores a navigation response as the
  // app shell when it is actually HTML.
  const typeFor = url => url.endsWith('.js') ? 'text/javascript' : url.endsWith('.css') ? 'text/css' : url.endsWith('.csv') ? 'text/csv' : url.endsWith('.json') || url.endsWith('.webmanifest') ? 'application/json' : url.endsWith('.svg') ? 'image/svg+xml' : 'text/html; charset=utf-8';
  const response = (body, ok = true, contentType = 'text/html; charset=utf-8') => ({
    body,
    ok,
    headers: {
      get: name => name.toLowerCase() === 'content-type' ? contentType : null
    },
    clone: () => response(body, ok, contentType)
  });
  const context = {
    console,
    URL,
    Response: {
      error: () => response('network-error', false)
    },
    fetch: async request => {
      fetchCalls++;
      if (isOffline) throw new Error('offline');
      const url = typeof request === 'string' ? request : request.url;
      return response('network:' + url, true, typeFor(url));
    },
    caches: {
      open: async name => ({
        put: async (request, value) => {
          const key = typeof request === 'string' ? request : request.url;
          puts.push(key);
          cacheFor(name).set(key, value);
        },
        add: async url => cacheFor(name).set(url, await context.fetch(url))
      }),
      match: async request => {
        const key = typeof request === 'string' ? request : request.url;
        for (const cache of caches.values()) if (cache.has(key)) return cache.get(key);
        return undefined;
      },
      keys: async () => [...caches.keys()],
      delete: async name => {
        deleted.push(name);
        return caches.delete(name);
      }
    },
    self: {
      location: {
        origin: 'https://quiz.example'
      },
      addEventListener: (type, handler) => {
        listeners[type] = handler;
      },
      skipWaiting: () => {},
      clients: {
        claim: () => {}
      }
    }
  };
  context.self.caches = context.caches;
  vm.createContext(context);
  new vm.Script(source).runInContext(context);

  // Returns what the worker answered with, or null when it did not intercept.
  const handleFetch = async request => {
    let answered = null;
    await listeners.fetch({
      request,
      respondWith: promise => answered = promise
    });
    return answered ? await answered : null;
  };
  const run = async type => {
    let waited;
    await listeners[type]({
      waitUntil: promise => waited = promise
    });
    await waited;
  };
  return {
    listeners,
    handleFetch,
    run,
    caches,
    puts,
    deleted,
    fetchCount: () => fetchCalls,
    setOffline: flag => {
      isOffline = flag;
    }
  };
}
const request = (url, {
  method = 'GET',
  mode = 'no-cors'
} = {}) => ({
  url,
  method,
  mode
});
test('API 请求永远不被缓存接管，答题结果必须来自服务器', async () => {
  const sw = await loadWorker();
  // 这些请求都会落进 navigate 或 /assets 分支：只有 /api 守卫把它们挡住，
  // 删掉守卫这条用例就会失败。
  const wouldBeHandled = [request('https://quiz.example/api/banks', {
    mode: 'navigate'
  }), request('https://quiz.example/api/questions?mode=all', {
    mode: 'navigate'
  }), request('https://quiz.example/assets/../api/ai/analyze', {
    mode: 'navigate'
  })];
  for (const api of wouldBeHandled) {
    assert.equal(await sw.handleFetch(api), null, api.url);
  }
  assert.equal(sw.fetchCount(), 0, 'Service Worker 不该替 API 请求发起网络请求');
  assert.deepEqual(sw.puts, [], 'API 响应一个字节都不能进缓存');

  // 非 GET 与跨域同样放行；跨域那条同时覆盖 origin 守卫
  assert.equal(await sw.handleFetch(request('https://quiz.example/index.html', {
    method: 'POST',
    mode: 'navigate'
  })), null, '非 GET 导航不接管');
  assert.equal(await sw.handleFetch(request('https://other.example/assets/index-abc.js')), null, '跨域资源不接管');
});
test('指纹化的 /assets 走缓存优先，命中后不再请求网络', async () => {
  const sw = await loadWorker();
  const asset = request('https://quiz.example/assets/index-CWfPWCIg.js');
  const first = await sw.handleFetch(asset);
  assert.equal(first.body, 'network:https://quiz.example/assets/index-CWfPWCIg.js');
  assert.equal(sw.fetchCount(), 1, '首次必须走网络');
  assert.ok(sw.puts.includes(asset.url), '首次请求应写入缓存');
  const second = await sw.handleFetch(asset);
  assert.equal(second.body, 'network:' + asset.url);
  assert.equal(sw.fetchCount(), 1, '第二次应由缓存返回，不得再请求网络');

  // 缓存里有了指纹文件，离线也能拿到
  const third = await sw.handleFetch(request(asset.url));
  assert.ok(third, '缓存命中应始终有响应');
});
test('导航请求网络优先，离线时回退到缓存的应用外壳', async () => {
  const sw = await loadWorker();
  const navigation = request('https://quiz.example/', {
    mode: 'navigate'
  });
  const online = await sw.handleFetch(navigation);
  assert.equal(online.body, 'network:https://quiz.example/');
  assert.ok(sw.puts.includes('/index.html'), '联网时应刷新缓存的外壳');

  // 先联网安装把外壳放进缓存，再断网
  const sw2 = await loadWorker();
  await sw2.run('install');
  sw2.setOffline(true);
  const fallback = await sw2.handleFetch(navigation);
  assert.equal(fallback.body, 'network:/index.html', '离线导航必须返回缓存的外壳本身');
  assert.equal(fallback.ok, true, '不能是 Response.error()，否则浏览器不认为可离线');

  // 从未联网安装过时没有外壳可用，只能返回错误响应——确认上面的断言不是恒真
  const never = await loadWorker({
    offline: true
  });
  await never.run('install');
  const nothing = await never.handleFetch(navigation);
  assert.equal(nothing.ok, false, '没有缓存外壳时应是错误响应');
});
test('直接导航到静态文件不会顶替应用外壳', async () => {
  const sw = await loadWorker();
  await sw.run('install');
  const shell = await sw.caches.get('quizkit-shell-v1').get('/index.html');
  // 顶级导航到 csv / manifest / svg 同样是 mode === 'navigate' 且返回 200
  for (const path of ['/examples/template.csv', '/manifest.webmanifest', '/favicon.svg']) {
    await sw.handleFetch(request('https://quiz.example' + path, {
      mode: 'navigate'
    }));
  }
  assert.equal(await sw.caches.get('quizkit-shell-v1').get('/index.html'), shell, '静态文件不得写进外壳缓存');
  sw.setOffline(true);
  const fallback = await sw.handleFetch(request('https://quiz.example/', {
    mode: 'navigate'
  }));
  assert.equal(fallback.body, 'network:/index.html', '离线时仍应拿到真正的应用外壳');
});
test('安装会预缓存外壳，激活会清掉旧版本缓存', async () => {
  const sw = await loadWorker();
  await sw.run('install');
  const shell = await sw.caches.get('quizkit-shell-v1');
  assert.ok(shell.has('/index.html'));
  assert.ok(shell.has('/manifest.webmanifest'));
  sw.caches.set('quizkit-shell-v0', new Map());
  await sw.run('activate');
  assert.deepEqual(sw.deleted, ['quizkit-shell-v0']);
});
test('manifest 声明了安装所需的名称、入口与图标', async () => {
  const manifest = JSON.parse(await readFile(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'));
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/');
  assert.ok(manifest.name && manifest.short_name);
  const sizes = manifest.icons.map(i => i.sizes);
  assert.ok(sizes.includes('192x192'), '缺少 192 图标，Chrome 不会提示安装');
  assert.ok(sizes.includes('512x512'));
  assert.ok(manifest.icons.some(i => i.purpose === 'maskable'), '缺少 maskable 图标，Android 图标会被裁切');
});
