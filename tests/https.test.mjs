// enable-https.sh、compose.https.yaml、Caddyfile 和服务端 TRUST_PROXY。
// 脚本用伪造的 docker / curl / ss 驱动：本机没有 Docker，也不能真的去申请证书，
// 但切换顺序、.env 的改写与还原、各种拒绝条件都在这里验证。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = name => readFileSync(path.join(ROOT, name), 'utf8');
const ORIGINAL_ENV = 'APP_PORT=8088\nBIND_ADDRESS=0.0.0.0\nPOSTGRES_PASSWORD=secret-db-password\nCOOKIE_SECURE=false\n';

// 每次调用记一行：参数，以及调用那一刻 .env 里的 BIND_ADDRESS / COMPOSE_FILE / SITE_DOMAIN。
const FAKE_DOCKER = `#!/bin/sh
envval() { [ -f .env ] && awk -v k="$1" 'index($0, k "=") == 1 { v = substr($0, length(k) + 2) } END { print v }' .env; }
echo "docker $* | bind=$(envval BIND_ADDRESS) files=$(envval COMPOSE_FILE) domain=$(envval SITE_DOMAIN)" >> "$FAKE_LOG"
case " $* " in
  *" ps -q caddy "*) [ -n "\${FAKE_CADDY_RUNNING:-}" ] && echo caddy-container-id; exit 0 ;;
  *" config --quiet "*) [ -z "\${FAKE_CONFIG_FAIL:-}" ] || exit 1; exit 0 ;;
  *" logs "*) echo "caddy: obtaining certificate failed (fake)"; exit 0 ;;
  *" up "*)
    if [ -n "\${FAKE_UP_FAIL:-}" ]; then case " $* " in *" $FAKE_UP_FAIL "*) exit 1 ;; esac; fi
    exit 0 ;;
  *" port web 3001 "*) echo 0.0.0.0:8088; exit 0 ;;
  *" config --environment "*) echo APP_PORT=8088; exit 0 ;;
esac
exit 0
`;
const FAKE_CURL = `#!/bin/sh
bind=$(awk 'index($0, "BIND_ADDRESS=") == 1 { v = substr($0, 14) } END { print v }' .env 2>/dev/null)
echo "curl $* | bind=$bind" >> "$FAKE_LOG"
case "$*" in
  *checkip*|*ipify*) [ -n "\${FAKE_IP:-}" ] || exit 7; echo "$FAKE_IP"; exit 0 ;;
  *api/health*)
    case "$*" in *--resolve*) ;; *) [ "\${FAKE_PUBLIC:-ok}" = ok ] || exit 28 ;; esac
    case "\${FAKE_HEALTH:-ok}" in
      ok) exit 0 ;;
      phase1) [ "$bind" != 127.0.0.1 ] && exit 0; exit 22 ;;
      *) exit 22 ;;
    esac ;;
esac
exit 0
`;
const FAKE_SS = `#!/bin/sh
for port in \${FAKE_LISTEN:-}; do echo "LISTEN 0 4096 0.0.0.0:$port 0.0.0.0:*"; done
echo "LISTEN 0 4096 0.0.0.0:8080 0.0.0.0:*"
echo "LISTEN 0 4096 [::]:4430 [::]:*"
`;
function deployment({
  env = ORIGINAL_ENV,
  files = {},
  skip = []
} = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'quizkit-https-'));
  const bin = path.join(dir, '.fakebin');
  // compose.yaml 在项目根目录，其余的在 deploy/，和真实部署一样。
  mkdirSync(path.join(dir, 'deploy'));
  for (const name of ['deploy/enable-https.sh', 'deploy/start.sh', 'compose.yaml', 'deploy/compose.https.yaml', 'deploy/Caddyfile']) {
    if (!skip.includes(name)) copyFileSync(path.join(ROOT, name), path.join(dir, name));
  }
  writeFileSync(path.join(dir, '.env'), env, {
    mode: 0o600
  });
  chmodSync(path.join(dir, '.env'), 0o600);
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
  spawnSync('mkdir', [bin]);
  for (const [name, text] of [['docker', FAKE_DOCKER], ['curl', FAKE_CURL], ['ss', FAKE_SS]]) {
    writeFileSync(path.join(bin, name), text, {
      mode: 0o755
    });
  }
  return dir;
}
function run(dir, args = [], extraEnv = {}, shell = 'sh') {
  const log = path.join(dir, '.fake.log');
  const result = spawnSync(shell, ['deploy/enable-https.sh', ...args], {
    cwd: dir,
    input: '',
    encoding: 'utf8',
    env: {
      PATH: `${path.join(dir, '.fakebin')}:/usr/bin:/bin:/usr/sbin:/sbin`,
      FAKE_LOG: log,
      HTTPS_WAIT_SECONDS: '0',
      LANG: 'C.UTF-8',
      ...extraEnv
    },
    timeout: 20000
  });
  const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [];
  writeFileSync(log, '');
  return {
    ...result,
    out: result.stdout + result.stderr,
    calls,
    env: readFileSync(path.join(dir, '.env'), 'utf8')
  };
}
const envMap = text => Object.fromEntries(text.trim().split('\n').map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
const dockerCalls = calls => calls.filter(c => c.startsWith('docker '));
const ups = calls => dockerCalls(calls).filter(c => / up /.test(c));
function assertNeverDestructive(calls) {
  for (const call of dockerCalls(calls)) {
    const args = call.split(' | ')[0];
    assert.doesNotMatch(args, / down\b| -v\b|--volumes| volume | db\b|--build/, `不该出现：${call}`);
  }
}
const shells = existsSync('/bin/dash') ? ['sh', '/bin/dash'] : ['sh'];
for (const shell of shells) {
  test(`启用：先只启动 Caddy，证书到手后才改 web（${shell}）`, () => {
    const dir = deployment();
    try {
      const r = run(dir, ['-y', '203.0.113.5'], {}, shell);
      assert.equal(r.status, 0, r.out);
      const env = envMap(r.env);
      assert.equal(env.COMPOSE_FILE, 'compose.yaml:deploy/compose.https.yaml');
      assert.equal(env.SITE_DOMAIN, '203.0.113.5.sslip.io');
      assert.equal(env.BIND_ADDRESS, '127.0.0.1');
      assert.equal(env.BIND_ADDRESS_BEFORE_HTTPS, '0.0.0.0');
      assert.equal(env.POSTGRES_PASSWORD, 'secret-db-password');
      assert.equal(env.APP_PORT, '8088');
      // 原有的行保持原来的顺序，新键追加在后面。
      assert.deepEqual(r.env.split('\n').slice(0, 4), ORIGINAL_ENV.split('\n').slice(0, 4).map(l => l.startsWith('BIND_ADDRESS=') ? 'BIND_ADDRESS=127.0.0.1' : l));
      assert.equal(statSync(path.join(dir, '.env')).mode & 0o777, 0o600);
      const up = ups(r.calls);
      assert.equal(up.length, 2, r.calls.join('\n'));
      assert.match(up[0], /compose up -d --no-deps caddy \| bind=0\.0\.0\.0 files=compose\.yaml:deploy\/compose\.https\.yaml domain=203\.0\.113\.5\.sslip\.io/);
      assert.match(up[1], /compose up -d --no-deps web \| bind=127\.0\.0\.1/);
      // 校验在任何 up 之前。
      const config = r.calls.findIndex(c => / config --quiet/.test(c));
      assert.ok(config >= 0 && config < r.calls.findIndex(c => / up /.test(c)));
      // 证书检查直连本机 443 并带上域名校验证书；另有一次不带 --resolve 的公网检查，而且排在改 web 之前。
      const health = r.calls.filter(c => c.startsWith('curl') && c.includes('api/health'));
      const local = health.filter(h => h.includes('--resolve'));
      assert.ok(local.length >= 2);
      for (const h of local) assert.match(h, /--resolve 203\.0\.113\.5\.sslip\.io:443:127\.0\.0\.1 https:\/\/203\.0\.113\.5\.sslip\.io\/api\/health/);
      const publicCheck = r.calls.findIndex(c => c.startsWith('curl') && c.includes('api/health') && !c.includes('--resolve'));
      assert.ok(publicCheck >= 0, '要从公网检查一次 443');
      assert.ok(publicCheck < r.calls.findIndex(c => / up -d --no-deps web/.test(c)));
      assert.match(r.out, /关联一个弹性 IP/);
      assertNeverDestructive(r.calls);
      const backups = readdirSync(path.join(dir, 'backups'));
      assert.equal(backups.length, 1);
      assert.equal(readFileSync(path.join(dir, 'backups', backups[0]), 'utf8'), ORIGINAL_ENV);
      assert.equal(statSync(path.join(dir, 'backups', backups[0])).mode & 0o777, 0o600);
      assert.match(r.out, /HTTPS 已启用：https:\/\/203\.0\.113\.5\.sslip\.io/);
      assert.ok(!r.out.includes('secret-db-password'));
      assert.deepEqual(readdirSync(dir).filter(n => n.startsWith('.env-edit')), [], '临时文件要清掉');
    } finally {
      rmSync(dir, {
        recursive: true,
        force: true
      });
    }
  });
}
test('不写地址时自动查询公网 IP', () => {
  const dir = deployment();
  try {
    const r = run(dir, ['-y'], {
      FAKE_IP: '198.51.100.20'
    });
    assert.equal(r.status, 0, r.out);
    assert.equal(envMap(r.env).SITE_DOMAIN, '198.51.100.20.sslip.io');
    assert.match(r.out, /checkip\.amazonaws\.com/);
    const failed = run(deployment(), ['-y'], {
      FAKE_IP: ''
    });
    assert.equal(failed.status, 1);
    assert.match(failed.out, /查不到本机公网 IP/);
  } finally {
    rmSync(dir, {
      recursive: true,
      force: true
    });
  }
});
test('内网、保留地址和不像地址的输入一律拒绝，且不改 .env、不调用 up', () => {
  const rejected = ['192.168.1.5', '10.0.0.8', '172.16.0.1', '172.31.255.1', '100.64.0.1', '127.0.0.1', '169.254.1.1', '0.1.2.3', '224.0.0.1', 'foo', '1.2.3', '1.2.3.256', '01.2.3.4', '-bad.example.com', 'bad-.example.com', 'a..b.com', 'exa mple.com', 'example.123', '1.2.3.4.5'];
  for (const target of rejected) {
    const dir = deployment();
    try {
      const r = run(dir, ['-y', target]);
      assert.equal(r.status, 1, `${target} 应被拒绝：${r.out}`);
      assert.equal(r.env, ORIGINAL_ENV, target);
      assert.deepEqual(ups(r.calls), [], target);
      assert.equal(existsSync(path.join(dir, 'backups')), false, target);
    } finally {
      rmSync(dir, {
        recursive: true,
        force: true
      });
    }
  }
  // 边界外侧的公网地址照常接受。
  for (const target of ['172.32.0.1', '100.128.0.1', '11.0.0.1', '223.255.255.254']) {
    const dir = deployment();
    try {
      assert.equal(run(dir, ['-y', target]).status, 0, target);
    } finally {
      rmSync(dir, {
        recursive: true,
        force: true
      });
    }
  }
});
test('自己的域名：去掉协议和路径，转成小写', () => {
  const dir = deployment();
  try {
    const r = run(dir, ['-y', 'HTTPS://Quiz.Example.com/login']);
    assert.equal(r.status, 0, r.out);
    assert.equal(envMap(r.env).SITE_DOMAIN, 'quiz.example.com');
  } finally {
    rmSync(dir, {
      recursive: true,
      force: true
    });
  }
});
test('没有终端又没加 -y 时不动手', () => {
  const dir = deployment();
  try {
    const r = run(dir, ['203.0.113.5']);
    assert.equal(r.status, 1);
    assert.match(r.out, /加 -y/);
    assert.equal(r.env, ORIGINAL_ENV);
    assert.deepEqual(ups(r.calls), []);
  } finally {
    rmSync(dir, {
      recursive: true,
      force: true
    });
  }
});
test('80 或 443 被别的程序占着就停；8080、4430 这种不算；Caddy 自己占着不算', () => {
  for (const port of ['80', '443']) {
    const dir = deployment();
    try {
      const r = run(dir, ['-y', '203.0.113.5'], {
        FAKE_LISTEN: port
      });
      assert.equal(r.status, 1, r.out);
      assert.match(r.out, new RegExp(`端口 ${port} 已被其他程序占用`));
      assert.equal(r.env, ORIGINAL_ENV);
      assert.deepEqual(ups(r.calls), []);
    } finally {
      rmSync(dir, {
        recursive: true,
        force: true
      });
    }
  }
  const dir = deployment();
  try {
    assert.equal(run(dir, ['-y', '203.0.113.5'], {
      FAKE_LISTEN: '80 443',
      FAKE_CADDY_RUNNING: '1'
    }).status, 0);
  } finally {
    rmSync(dir, {
      recursive: true,
      force: true
    });
  }
});
test('拿不到证书：撤掉 Caddy、.env 逐字节还原，web 从头到尾没被碰过', () => {
  const dir = deployment();
  try {
    const r = run(dir, ['-y', '203.0.113.5'], {
      FAKE_HEALTH: 'fail'
    });
    assert.equal(r.status, 1);
    assert.equal(r.env, ORIGINAL_ENV);
    assert.match(r.out, /已撤销本次改动/);
    assert.match(r.out, /安全组/);
    assert.match(r.out, /obtaining certificate failed/, '要把 Caddy 的日志给用户看');
    const docker = dockerCalls(r.calls);
    assert.ok(docker.some(c => / logs .*caddy/.test(c)));
    const removal = docker.findIndex(c => / rm -s -f caddy/.test(c));
    assert.ok(removal >= 0, docker.join('\n'));
    // 删 Caddy 时 .env 还带着 HTTPS 配置，否则 compose 不认识 caddy 这个服务。
    assert.match(docker[removal], /files=compose\.yaml:deploy\/compose\.https\.yaml/);
    assert.deepEqual(ups(r.calls).filter(c => / web /.test(c.split(' | ')[0] + ' ')), []);
    assertNeverDestructive(r.calls);
  } finally {
    rmSync(dir, {
      recursive: true,
      force: true
    });
  }
});
test('第 2 步失败：.env 还原，web 按原来的端口重建', () => {
  const dir = deployment();
  try {
    const r = run(dir, ['-y', '203.0.113.5'], {
      FAKE_HEALTH: 'phase1'
    });
    assert.equal(r.status, 1, r.out);
    assert.equal(r.env, ORIGINAL_ENV);
    const up = ups(r.calls);
    assert.match(up.at(-1), /compose up -d --no-deps web \| bind=0\.0\.0\.0 files= domain=$/);
    assert.ok(dockerCalls(r.calls).some(c => / rm -s -f caddy/.test(c)));
  } finally {
    rmSync(dir, {
      recursive: true,
      force: true
    });
  }
});
test('Caddy 启动失败或 compose 校验失败都还原 .env', () => {
  for (const extra of [{
    FAKE_UP_FAIL: 'caddy'
  }, {
    FAKE_CONFIG_FAIL: '1'
  }]) {
    const dir = deployment();
    try {
      const r = run(dir, ['-y', '203.0.113.5'], extra);
      assert.equal(r.status, 1, JSON.stringify(extra));
      assert.equal(r.env, ORIGINAL_ENV, JSON.stringify(extra));
    } finally {
      rmSync(dir, {
        recursive: true,
        force: true
      });
    }
  }
});
test('重复运行和换域名：不重复写 COMPOSE_FILE，记住的是最初的 BIND_ADDRESS', () => {
  const dir = deployment();
  try {
    assert.equal(run(dir, ['-y', '203.0.113.5']).status, 0);
    const again = run(dir, ['-y', 'quiz.example.com'], {
      FAKE_CADDY_RUNNING: '1'
    });
    assert.equal(again.status, 0, again.out);
    const env = envMap(again.env);
    assert.equal(env.COMPOSE_FILE, 'compose.yaml:deploy/compose.https.yaml');
    assert.equal(env.SITE_DOMAIN, 'quiz.example.com');
    assert.equal(env.BIND_ADDRESS_BEFORE_HTTPS, '0.0.0.0');
    assert.equal(again.env.match(/^COMPOSE_FILE=/gm).length, 1);
    // 换域名失败时回到上一个域名，而不是关掉 HTTPS。
    const before = again.env;
    const failed = run(dir, ['-y', 'other.example.com'], {
      FAKE_CADDY_RUNNING: '1',
      FAKE_HEALTH: 'fail'
    });
    assert.equal(failed.status, 1);
    assert.equal(failed.env, before);
    assert.ok(!dockerCalls(failed.calls).some(c => / rm /.test(c)), '原来就有的 Caddy 不该被删');
    assert.match(ups(failed.calls).at(-1), /up -d --no-deps caddy web \| bind=127\.0\.0\.1 .*domain=quiz\.example\.com/);
  } finally {
    rmSync(dir, {
      recursive: true,
      force: true
    });
  }
});
test('设了 COMPOSE_FILE 后 compose 不再自动读 override，所以要显式带上', () => {
  const dir = deployment({
    files: {
      'compose.override.yaml': 'services: {}\n'
    }
  });
  try {
    assert.equal(run(dir, ['-y', '203.0.113.5']).status, 0);
    assert.equal(envMap(readFileSync(path.join(dir, '.env'), 'utf8')).COMPOSE_FILE, 'compose.yaml:compose.override.yaml:deploy/compose.https.yaml');
  } finally {
    rmSync(dir, {
      recursive: true,
      force: true
    });
  }
  const custom = deployment({
    env: ORIGINAL_ENV + 'COMPOSE_FILE=compose.yaml:compose.prod.yaml\n'
  });
  try {
    assert.equal(run(custom, ['-y', '203.0.113.5']).status, 0);
    assert.equal(envMap(readFileSync(path.join(custom, '.env'), 'utf8')).COMPOSE_FILE, 'compose.yaml:compose.prod.yaml:deploy/compose.https.yaml');
    const off = run(custom, ['-y', '--off'], {
      FAKE_CADDY_RUNNING: '1'
    });
    assert.equal(off.status, 0, off.out);
    assert.equal(envMap(off.env).COMPOSE_FILE, 'compose.yaml:compose.prod.yaml', '用户自己的 COMPOSE_FILE 要留着');
  } finally {
    rmSync(custom, {
      recursive: true,
      force: true
    });
  }
});
test('--off：先删 Caddy 再改 .env，最后 .env 回到启用前的样子', () => {
  const dir = deployment();
  try {
    assert.equal(run(dir, ['-y', '203.0.113.5']).status, 0);
    const off = run(dir, ['-y', '--off'], {
      FAKE_CADDY_RUNNING: '1'
    });
    assert.equal(off.status, 0, off.out);
    assert.equal(off.env, ORIGINAL_ENV);
    const docker = dockerCalls(off.calls);
    const removal = docker.findIndex(c => / rm -s -f caddy/.test(c));
    assert.match(docker[removal], /bind=127\.0\.0\.1 files=compose\.yaml:deploy\/compose\.https\.yaml/);
    assert.match(ups(off.calls).at(-1), /up -d --no-deps web \| bind=0\.0\.0\.0 files= domain=$/);
    assertNeverDestructive(off.calls);
    const notEnabled = run(dir, ['-y', '--off']);
    assert.equal(notEnabled.status, 0);
    assert.match(notEnabled.out, /没有启用 HTTPS/);
    assert.deepEqual(dockerCalls(notEnabled.calls), []);
  } finally {
    rmSync(dir, {
      recursive: true,
      force: true
    });
  }
  // AWS 迁移的部署原本就绑在 127.0.0.1，关闭后要回到 127.0.0.1 而不是对外开放。
  const aws = deployment({
    env: ORIGINAL_ENV.replace('BIND_ADDRESS=0.0.0.0', 'BIND_ADDRESS=127.0.0.1') + 'COMPOSE_PROJECT_NAME=quizkitaws\n'
  });
  try {
    const original = readFileSync(path.join(aws, '.env'), 'utf8');
    assert.equal(run(aws, ['-y', '203.0.113.5']).status, 0);
    assert.equal(run(aws, ['-y', '--off'], {
      FAKE_CADDY_RUNNING: '1'
    }).env, original);
  } finally {
    rmSync(aws, {
      recursive: true,
      force: true
    });
  }
});
test('-p 传给每一次 compose 调用；非法项目名直接拒绝', () => {
  const dir = deployment();
  try {
    const r = run(dir, ['-y', '-p', 'quizkitaws', '203.0.113.5']);
    assert.equal(r.status, 0, r.out);
    for (const call of dockerCalls(r.calls)) assert.match(call, /^docker compose -p quizkitaws /);
    assert.equal(run(dir, ['-y', '-p', 'Bad Name', '1.2.3.4']).status, 1);
  } finally {
    rmSync(dir, {
      recursive: true,
      force: true
    });
  }
});
test('缺文件时给出该怎么做', () => {
  const dir = deployment({
    skip: ['deploy/compose.https.yaml']
  });
  try {
    const r = run(dir, ['-y', '203.0.113.5']);
    assert.equal(r.status, 1);
    assert.match(r.out, /缺少 deploy\/compose\.https\.yaml.*deploy\/deploy\.py/);
    assert.doesNotMatch(r.out, /update\.py/, '脚本已改名为 deploy.py');
  } finally {
    rmSync(dir, {
      recursive: true,
      force: true
    });
  }
  const noEnv = deployment();
  try {
    rmSync(path.join(noEnv, '.env'));
    writeFileSync(path.join(noEnv, '.env.keep'), '');
    const r = spawnSync('sh', ['deploy/enable-https.sh', '-y', '1.2.3.4'], {
      cwd: noEnv,
      encoding: 'utf8',
      env: {
        PATH: `${path.join(noEnv, '.fakebin')}:/usr/bin:/bin`,
        FAKE_LOG: '/dev/null'
      }
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /未找到 \.env/);
  } finally {
    rmSync(noEnv, {
      recursive: true,
      force: true
    });
  }
});
test('start.sh 在启用 HTTPS 后报 HTTPS 地址，否则提示可以启用', () => {
  const dir = deployment({
    env: ORIGINAL_ENV + 'COMPOSE_FILE=compose.yaml:deploy/compose.https.yaml\nSITE_DOMAIN=203.0.113.5.sslip.io\n'
  });
  try {
    const opts = extra => ({
      cwd: dir,
      encoding: 'utf8',
      env: {
        PATH: `${path.join(dir, '.fakebin')}:/usr/bin:/bin:/usr/sbin:/sbin`,
        FAKE_LOG: path.join(dir, '.fake.log'),
        ...extra
      }
    });
    const on = spawnSync('sh', ['deploy/start.sh'], opts({
      FAKE_CADDY_RUNNING: '1'
    }));
    assert.equal(on.status, 0, on.stdout + on.stderr);
    assert.match(on.stdout, /QuizKit 地址：https:\/\/203\.0\.113\.5\.sslip\.io/);
    const off = spawnSync('sh', ['deploy/start.sh'], opts({}));
    assert.match(off.stdout, /http:\/\/localhost:8088/);
    assert.match(off.stdout, /enable-https\.sh/);
  } finally {
    rmSync(dir, {
      recursive: true,
      force: true
    });
  }
});
test('compose.https.yaml：只加 Caddy 和 web 的两个环境变量，不碰数据库', () => {
  const overlay = read('deploy/compose.https.yaml');
  const services = [...overlay.matchAll(/^ {2}([a-z_]+):\s*$/gm)].map(m => m[1]);
  assert.deepEqual(services.filter(s => !['caddy_data', 'caddy_config'].includes(s)), ['web', 'caddy']);
  assert.doesNotMatch(overlay, /^\s+db:/m);
  assert.match(overlay, /COOKIE_SECURE: "true"/);
  assert.match(overlay, /TRUST_PROXY: "1"/);
  // web 的端口不在这里改：compose 合并 ports 是追加，收回端口靠 .env 的 BIND_ADDRESS。
  const web = overlay.slice(overlay.indexOf('  web:'), overlay.indexOf('  caddy:'));
  assert.doesNotMatch(web, /ports:/);
  assert.match(overlay, /- "80:80"/);
  assert.match(overlay, /- "443:443"/);
  assert.doesNotMatch(overlay, /udp/);
  // compose 按项目根目录解析叠加层里的相对路径，所以是 ./deploy/Caddyfile 而不是 ./Caddyfile。
  assert.match(overlay, /\.\/deploy\/Caddyfile:\/etc\/caddy\/Caddyfile:ro/);
  assert.match(overlay, /caddy_data:\/data/);
  assert.match(overlay, /SITE_DOMAIN: \$\{SITE_DOMAIN:\?/);
  assert.match(overlay, /no-new-privileges:true/);
  const caddyfile = read('deploy/Caddyfile');
  assert.match(caddyfile, /^\{\$SITE_DOMAIN\} \{/m);
  assert.match(caddyfile, /reverse_proxy web:3001/);
  assert.match(caddyfile, /protocols h1 h2/);
  assert.match(caddyfile, /redir https:\/\/\{\$SITE_DOMAIN\}\{uri\}/);
  // 用的是 Tab 缩进（Caddy 官方格式），不能混进空格缩进。
  assert.doesNotMatch(caddyfile, /^ +\S/m);

  // 原来的 compose.yaml 仍然用 BIND_ADDRESS 控制 web 端口，脚本靠的就是这一点。
  assert.match(read('compose.yaml'), /"\$\{BIND_ADDRESS:-0\.0\.0\.0\}:\$\{APP_PORT:-8088\}:3001"/);
});
test('三种分发包都带上 HTTPS 的三个文件', () => {
  for (const script of ['build-release-package.py', 'build-update-package.py', 'build-migration-package.py']) {
    const text = read(path.join('scripts', script));
    for (const name of ['deploy/compose.https.yaml', 'deploy/Caddyfile', 'deploy/enable-https.sh']) assert.ok(text.includes(`'${name}'`), `${script} 缺 ${name}`);
  }
});
test('三种分发包都带 deploy/deploy.py 且标记为可执行；覆盖更新包不带任何部署配置', () => {
  for (const script of ['build-release-package.py', 'build-update-package.py', 'build-migration-package.py']) {
    const text = read(path.join('scripts', script));
    assert.ok(text.includes("'deploy/deploy.py'"), `${script} 缺 deploy/deploy.py`);
    assert.ok(!text.includes("'deploy/update.py'"), `${script} 还在打包改名前的 deploy/update.py`);
    assert.match(text, /0o100755 if name\.endswith\('\.sh'\) or name\.endswith\('deploy\/deploy\.py'\)/, `${script} 里 deploy.py 要带可执行位`);
  }
  for (const script of ['build-release-package.py', 'build-migration-package.py']) {
    assert.ok(read(path.join('scripts', script)).includes("'deploy/deploy.config.json'"), `${script} 缺 deploy/deploy.config.json`);
  }
  // 覆盖更新包手动合并到部署上：带了空白配置就会盖掉部署里填好的仓库地址和令牌。
  const overlay = read(path.join('scripts', 'build-update-package.py'));
  const topFiles = overlay.match(/TOP_FILES = \[([\s\S]*?)\]/)[1];
  assert.doesNotMatch(topFiles, /config\.json/);
  const protectedNames = overlay.match(/PROTECTED = \{([\s\S]*?)\}/)[1];
  for (const name of ['deploy.config.json', 'update.config.json']) assert.ok(protectedNames.includes(`'${name}'`), `覆盖更新包的 PROTECTED 缺 ${name}`);
  assert.match(overlay, /sentinels = \[[\s\S]*'deploy\/deploy\.config\.json'[\s\S]*\]/, '解压校验要证明部署里的 deploy.config.json 不被覆盖');
});
test('服务端：TRUST_PROXY 是数字时按跳数信任，未设置时不信任，设成 true 时拒绝启动', () => {
  const probe = value => spawnSync(process.execPath, ['--input-type=module', '-e', `const { app } = await import(${JSON.stringify(path.join(ROOT, 'server/app.mjs'))}); console.log(JSON.stringify(app.get('trust proxy'))); process.exit(0);`], {
    encoding: 'utf8',
    env: {
      ...process.env,
      TRUST_PROXY: value
    },
    timeout: 20000
  });
  assert.equal(probe('1').stdout.trim(), '1');
  assert.equal(probe('').stdout.trim(), 'false');
  assert.equal(probe('loopback, uniquelocal').stdout.trim(), '"loopback, uniquelocal"');
  const unsafe = probe('true');
  assert.notEqual(unsafe.status, 0);
  assert.match(unsafe.stderr, /invalid IP address: true/);
});
test('证书拿到了但公网连不上 443（只放行了 80）：撤销，不收回 8088', () => {
  const dir = deployment();
  try {
    const r = run(dir, ['-y', '203.0.113.5'], {
      FAKE_PUBLIC: 'fail'
    });
    assert.equal(r.status, 1, r.out);
    assert.equal(r.env, ORIGINAL_ENV);
    assert.match(r.out, /只放行了 TCP 80/);
    assert.match(r.out, /不加 -y/);
    assert.deepEqual(ups(r.calls).filter(c => / web /.test(c.split(' | ')[0] + ' ')), []);
    assert.ok(dockerCalls(r.calls).some(c => / rm -s -f caddy/.test(c)));
  } finally {
    rmSync(dir, {
      recursive: true,
      force: true
    });
  }
});
test('自己的域名不提示弹性 IP', () => {
  const dir = deployment();
  try {
    const r = run(dir, ['-y', 'quiz.example.com']);
    assert.equal(r.status, 0, r.out);
    assert.doesNotMatch(r.out, /弹性 IP/);
  } finally {
    rmSync(dir, {
      recursive: true,
      force: true
    });
  }
});
for (const [signal, shell] of [['SIGTERM', 'sh'], ['SIGHUP', 'sh'], ['SIGINT', 'sh'], ['SIGTERM', '/bin/dash'], ['SIGHUP', '/bin/dash']]) {
  if (!existsSync(shell === 'sh' ? '/bin/sh' : shell)) continue;
  test(`等证书时被 ${signal} 打断（${shell}）：撤掉 Caddy，.env 逐字节还原`, async () => {
    const dir = deployment();
    const log = path.join(dir, '.fake.log');
    try {
      const child = spawn(shell, ['deploy/enable-https.sh', '-y', '203.0.113.5'], {
        cwd: dir,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: `${path.join(dir, '.fakebin')}:/usr/bin:/bin:/usr/sbin:/sbin`,
          FAKE_LOG: log,
          HTTPS_WAIT_SECONDS: '60',
          FAKE_HEALTH: 'fail',
          LANG: 'C.UTF-8'
        }
      });
      let out = '';
      child.stdout.on('data', d => out += d);
      child.stderr.on('data', d => out += d);
      const exited = new Promise(resolve => child.on('exit', code => resolve(code)));
      const deadline = Date.now() + 10000;
      while (!(existsSync(log) && readFileSync(log, 'utf8').includes('--no-deps caddy'))) {
        assert.ok(Date.now() < deadline, '等不到第 1 步');
        await new Promise(r => setTimeout(r, 50));
      }
      await new Promise(r => setTimeout(r, 300));
      child.kill(signal);
      const code = await Promise.race([exited, new Promise(r => setTimeout(() => r('timeout'), 15000))]);
      if (code === 'timeout') child.kill('SIGKILL');
      assert.equal(code, 130, out);
      assert.equal(readFileSync(path.join(dir, '.env'), 'utf8'), ORIGINAL_ENV);
      assert.match(readFileSync(log, 'utf8'), / rm -s -f caddy/);
      assert.match(out, /已中断/);
    } finally {
      rmSync(dir, {
        recursive: true,
        force: true
      });
    }
  });
}
test('上次启用中途被打断留下的半截状态：重跑时先恢复原状，web 不会带着 HTTPS 配置暴露在公网端口', () => {
  const half = ORIGINAL_ENV + 'COMPOSE_FILE=compose.yaml:deploy/compose.https.yaml\nSITE_DOMAIN=203.0.113.5.sslip.io\n';
  const dir = deployment({
    env: half
  });
  try {
    // 再次启用但证书失败：最后应回到「没有 HTTPS」，而不是回到半截状态并重建 web。
    const failed = run(dir, ['-y', '203.0.113.5'], {
      FAKE_CADDY_RUNNING: '1',
      FAKE_HEALTH: 'fail'
    });
    assert.equal(failed.status, 1, failed.out);
    assert.equal(failed.env, ORIGINAL_ENV);
    const webUps = ups(failed.calls).filter(c => / web\b/.test(c.split(' | ')[0]));
    assert.ok(webUps.length > 0, '要把可能已带着 HTTPS 配置重建过的 web 恢复回来');
    for (const call of webUps) {
      assert.match(call, /files= domain=$/, `web 只能按不含 HTTPS 的配置重建：${call}`);
    }
    writeFileSync(path.join(dir, '.env'), half);
    const ok = run(dir, ['-y', '203.0.113.5'], {
      FAKE_CADDY_RUNNING: '1'
    });
    assert.equal(ok.status, 0, ok.out);
    assert.equal(envMap(ok.env).BIND_ADDRESS_BEFORE_HTTPS, '0.0.0.0');
    assert.equal(envMap(ok.env).COMPOSE_FILE, 'compose.yaml:deploy/compose.https.yaml');
  } finally {
    rmSync(dir, {
      recursive: true,
      force: true
    });
  }
  const off = deployment({
    env: half
  });
  try {
    const r = run(off, ['-y', '--off'], {
      FAKE_CADDY_RUNNING: '1'
    });
    assert.equal(r.status, 0, r.out);
    assert.equal(r.env, ORIGINAL_ENV);
    assert.match(r.out, /没有完成/);
  } finally {
    rmSync(off, {
      recursive: true,
      force: true
    });
  }
});
test('--off 的提示：原来对外开放的要提醒加回安全组规则；原来只对本机开放的照实说', () => {
  const dir = deployment();
  try {
    assert.equal(run(dir, ['-y', '203.0.113.5']).status, 0);
    const r = run(dir, ['-y', '--off'], {
      FAKE_CADDY_RUNNING: '1'
    });
    assert.match(r.out, /加回来/);
    assert.match(r.out, /安全组需放行 TCP 8088/);
  } finally {
    rmSync(dir, {
      recursive: true,
      force: true
    });
  }
  const aws = deployment({
    env: ORIGINAL_ENV.replace('BIND_ADDRESS=0.0.0.0', 'BIND_ADDRESS=127.0.0.1')
  });
  try {
    assert.equal(run(aws, ['-y', '203.0.113.5']).status, 0);
    const r = run(aws, ['-y', '--off'], {
      FAKE_CADDY_RUNNING: '1'
    });
    assert.match(r.out, /只对服务器本机开放：http:\/\/127\.0\.0\.1:8088/);
    assert.doesNotMatch(r.out, /服务器IP:8088/);
  } finally {
    rmSync(aws, {
      recursive: true,
      force: true
    });
  }
});
test('服务端：HTTPS 下会话 Cookie 用 __Host- 前缀，别的 sslip.io 子域种不进来', () => {
  const probe = secure => spawnSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(path.join(ROOT, 'server/app.mjs'))}); console.log(m.SESSION_COOKIE); process.exit(0);`], {
    encoding: 'utf8',
    env: {
      ...process.env,
      COOKIE_SECURE: secure
    },
    timeout: 20000
  }).stdout.trim();
  assert.equal(probe('true'), '__Host-clarity_session');
  assert.equal(probe('false'), 'clarity_session');
  const app = read('server/app.mjs');
  // 设、读、清都用同一个名字；清除时也要带 Secure，否则浏览器不接受 __Host- Cookie 的删除。
  assert.doesNotMatch(app, /res\.(cookie|clearCookie)\('clarity_session'|cookies\.clarity_session/);
  assert.match(app, /res\.clearCookie\(SESSION_COOKIE, \{\s*path: '\/',\s*secure: SECURE_COOKIES/);
  // 自己的反向代理也能设 TRUST_PROXY：compose.yaml 把它传给 web。
  assert.match(read('compose.yaml'), /TRUST_PROXY: \$\{TRUST_PROXY:-\}/);
});
test('V4.3 的旧路径：COMPOSE_FILE 里写的是根目录的 compose.https.yaml，重跑时改成 deploy/ 下的，--off 也认得', () => {
  const legacy = ORIGINAL_ENV + 'COMPOSE_FILE=compose.yaml:compose.https.yaml\nSITE_DOMAIN=203.0.113.5.sslip.io\nBIND_ADDRESS_BEFORE_HTTPS=0.0.0.0\n';
  const dir = deployment({
    env: legacy.replace('BIND_ADDRESS=0.0.0.0', 'BIND_ADDRESS=127.0.0.1')
  });
  try {
    const again = run(dir, ['-y', '203.0.113.5'], {
      FAKE_CADDY_RUNNING: '1'
    });
    assert.equal(again.status, 0, again.out);
    assert.equal(envMap(again.env).COMPOSE_FILE, 'compose.yaml:deploy/compose.https.yaml');
    assert.match(again.out, /改为 deploy\/compose\.https\.yaml/);
    // 第 1 步按新路径重建 Caddy，它才会挂载 deploy/Caddyfile。
    assert.match(ups(again.calls)[0], /up -d --no-deps caddy \| .*files=compose\.yaml:deploy\/compose\.https\.yaml/);
  } finally {
    rmSync(dir, {
      recursive: true,
      force: true
    });
  }
  const off = deployment({
    env: legacy.replace('BIND_ADDRESS=0.0.0.0', 'BIND_ADDRESS=127.0.0.1')
  });
  try {
    const r = run(off, ['-y', '--off'], {
      FAKE_CADDY_RUNNING: '1'
    });
    assert.equal(r.status, 0, r.out);
    assert.equal(r.env, ORIGINAL_ENV);
  } finally {
    rmSync(off, {
      recursive: true,
      force: true
    });
  }
});
test('从任何目录运行都在项目根目录干活（脚本在 deploy/ 里）', () => {
  const dir = deployment();
  try {
    const r = spawnSync('sh', [path.join(dir, 'deploy', 'enable-https.sh'), '-y', '203.0.113.5'], {
      cwd: tmpdir(),
      input: '',
      encoding: 'utf8',
      env: {
        PATH: `${path.join(dir, '.fakebin')}:/usr/bin:/bin:/usr/sbin:/sbin`,
        FAKE_LOG: path.join(dir, '.fake.log'),
        HTTPS_WAIT_SECONDS: '0',
        LANG: 'C.UTF-8'
      }
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(envMap(readFileSync(path.join(dir, '.env'), 'utf8')).SITE_DOMAIN, '203.0.113.5.sslip.io');
    assert.ok(!existsSync(path.join(dir, 'deploy', '.env')), '.env 必须写在项目根目录，不能写进 deploy/');
  } finally {
    rmSync(dir, {
      recursive: true,
      force: true
    });
  }
});
test('已启用时不带参数重跑：自己的域名沿用，sslip.io 的网址重新查 IP', () => {
  const custom = deployment({
    env: ORIGINAL_ENV.replace('BIND_ADDRESS=0.0.0.0', 'BIND_ADDRESS=127.0.0.1') + 'COMPOSE_FILE=compose.yaml:compose.https.yaml\nSITE_DOMAIN=quiz.example.com\nBIND_ADDRESS_BEFORE_HTTPS=0.0.0.0\n'
  });
  try {
    const r = run(custom, ['-y'], {
      FAKE_CADDY_RUNNING: '1',
      FAKE_IP: '198.51.100.9'
    });
    assert.equal(r.status, 0, r.out);
    assert.equal(envMap(r.env).SITE_DOMAIN, 'quiz.example.com', '自己的域名不能被换成 IP.sslip.io');
    assert.equal(envMap(r.env).COMPOSE_FILE, 'compose.yaml:deploy/compose.https.yaml');
    assert.ok(!r.calls.some(c => c.includes('checkip')), '不该去查 IP');
  } finally {
    rmSync(custom, {
      recursive: true,
      force: true
    });
  }
  const sslip = deployment({
    env: ORIGINAL_ENV.replace('BIND_ADDRESS=0.0.0.0', 'BIND_ADDRESS=127.0.0.1') + 'COMPOSE_FILE=compose.yaml:deploy/compose.https.yaml\nSITE_DOMAIN=203.0.113.5.sslip.io\nBIND_ADDRESS_BEFORE_HTTPS=0.0.0.0\n'
  });
  try {
    const r = run(sslip, ['-y'], {
      FAKE_CADDY_RUNNING: '1',
      FAKE_IP: '198.51.100.9'
    });
    assert.equal(r.status, 0, r.out);
    assert.equal(envMap(r.env).SITE_DOMAIN, '198.51.100.9.sslip.io', 'IP 变了要跟着换');
  } finally {
    rmSync(sslip, {
      recursive: true,
      force: true
    });
  }
});
test('AI 编码助手的本地文件（CLAUDE.md、.claude/）不进仓库、镜像和分发包，已部署服务器上的旧副本在更新时清掉', async () => {
  const gitignore = read('.gitignore');
  for (const name of ['CLAUDE.md', 'CLAUDE.local.md', '.claude/']) assert.ok(gitignore.split('\n').includes(name), `.gitignore 缺 ${name}`);
  assert.match(read('.dockerignore'), /^\.claude$/m);
  for (const script of ['build-release-package.py', 'build-update-package.py', 'build-migration-package.py']) {
    assert.doesNotMatch(read(path.join('scripts', script)), /'CLAUDE\.md'/, `${script} 不能再打包 CLAUDE.md`);
  }
  assert.ok(JSON.parse(read('deploy/deploy.config.json')).relocate.obsolete.includes('CLAUDE.md'));
  const tracked = spawnSync('git', ['ls-files', 'CLAUDE.md', '.claude'], {
    cwd: ROOT,
    encoding: 'utf8'
  });
  if (tracked.status === 0) assert.equal(tracked.stdout.trim(), '', 'git 不再跟踪这些文件');
});
