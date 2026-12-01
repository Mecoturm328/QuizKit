import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, copyFile, chmod, readdir, rm, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const REPO = fileURLToPath(new URL('..', import.meta.url));

// update.py only reaches the outside world through `git` and `docker`, so the
// whole tool can be driven against stand-ins that record what they were asked
// to do and fabricate the files the real ones would produce. That makes the
// command sequence, the refusals, the .old snapshot and the rollback testable
// on a machine with neither Docker nor a server.
const FAKE_DOCKER = `#!/usr/bin/env python3
import json, os, sys, pathlib

argv = sys.argv[1:]
log = os.environ.get('FAKE_LOG')
if log:
    with open(log, 'a', encoding='utf-8') as handle:
        handle.write(json.dumps(['docker'] + argv, ensure_ascii=False) + '\\n')

joined = ' '.join(argv)
limit = int(os.environ.get('FAKE_FAIL_TIMES', '0') or 0)
for marker in [part for part in (os.environ.get('FAKE_FAIL') or '').split('|') if part]:
    if marker in joined:
        if limit:
            counter = pathlib.Path((log or 'x') + '.count')
            seen = int(counter.read_text()) if counter.exists() else 0
            if seen >= limit:
                break
            counter.write_text(str(seen + 1))
        sys.stderr.write('fake docker: refusing ' + marker + '\\n')
        sys.exit(1)

def done(text=''):
    if text:
        sys.stdout.write(text)
    sys.exit(0)

if argv[:1] == ['info'] or argv[:2] == ['compose', 'version']:
    done('ok\\n')

rest = argv[1:] if argv[:1] == ['compose'] else None
if rest is not None and rest[:1] == ['-p']:
    rest = rest[2:]
if rest is not None:
    if rest[:2] == ['ps', '-q']:
        service = rest[2]
        if service == os.environ.get('FAKE_DOUBLE', ''):
            done('aaaaaaaaaaaa\\nbbbbbbbbbbbb\\n')
        done({'web': 'aaaaaaaaaaaa', 'db': 'bbbbbbbbbbbb'}.get(service, '') + '\\n')
    done()

if argv[:1] == ['inspect']:
    fmt = argv[2] if len(argv) > 2 and argv[1] == '--format' else ''
    container = argv[-1]
    if 'State.Running' in fmt:
        done('true\\n')
    if 'State.Health' in fmt:
        done((os.environ.get('FAKE_HEALTH') or 'healthy') + '\\n')
    if '.Config.Image' in fmt:
        done('quizkit-web:latest\\n')
    if '.Image' in fmt:
        done('sha256:' + container * 4 + '\\n')
    done('\\n')

if argv[:1] == ['exec']:
    rest = argv[2:]
    if rest[:1] == ['printenv']:
        done({'POSTGRES_USER': 'clarity', 'POSTGRES_DB': 'clarity'}.get(rest[1], '') + '\\n')
    if rest[:1] == ['pg_restore']:
        done('; Archive created\\n')
    done()

if argv[:1] == ['cp']:
    target = pathlib.Path(argv[2])
    target.parent.mkdir(parents=True, exist_ok=True)
    if argv[1].endswith('master.key'):
        target.write_bytes(b'k' * int(os.environ.get('FAKE_KEY_BYTES', '32')))
    else:
        target.write_bytes(b'PGDMP fake dump')
    done()

done()
`;

// Stands in for git: a clone copies a prepared source tree into the stage.
const FAKE_GIT = `#!/usr/bin/env python3
import json, os, shutil, sys, pathlib

argv = sys.argv[1:]
log = os.environ.get('FAKE_LOG')
if log:
    with open(log, 'a', encoding='utf-8') as handle:
        handle.write(json.dumps(['git'] + argv, ensure_ascii=False) + '\\n')

if 'clone' in os.environ.get('FAKE_FAIL', '') and argv[:1] == ['clone']:
    # Real git quotes the URL back in its own error text; the scrub must survive that.
    given = [a for a in argv if '://' in a or a.startswith('git@')]
    sys.stderr.write("fake git: fatal: could not read from '" + (given[0] if given else '?') + "'\\n")
    sys.exit(1)

if argv[:1] == ['clone']:
    stage = pathlib.Path(argv[-1])
    shutil.copytree(os.environ['FAKE_GIT_SOURCE'], stage)
    (stage / '.git').mkdir(exist_ok=True)
    (stage / '.git' / 'HEAD').write_text('ref: refs/heads/master\\n')
    sys.exit(0)
if argv[:1] == ['rev-parse']:
    sys.stdout.write('c0ffee1234567890abcdef1234567890abcdef12\\n')
    sys.exit(0)
if argv[:2] == ['log', '-1']:
    sys.stdout.write('QuizKit V9.9 from the fake repository\\n')
    sys.exit(0)
sys.exit(0)
`;
async function sandbox(t) {
  const base = await mkdtemp(path.join(tmpdir(), 'quizkit-deploy-'));
  t.after(() => rm(base, {
    recursive: true,
    force: true
  }));

  // What the fake `git clone` will deliver — the "new version".
  const repo = path.join(base, 'repo');
  await mkdir(path.join(repo, 'server'), {
    recursive: true
  });
  await writeFile(path.join(repo, 'compose.yaml'), 'services: {}\n# new\n');
  await writeFile(path.join(repo, 'server', 'app.mjs'), '// new version\n');
  await writeFile(path.join(repo, 'start.sh'), '#!/bin/sh\necho started\n');
  await chmod(path.join(repo, 'start.sh'), 0o755);
  await copyFile(path.join(REPO, 'update.py'), path.join(repo, 'update.py'));
  // The repository's own config must never win over the operator's.
  await writeFile(path.join(repo, 'update.config.json'), JSON.stringify({
    name: 'FROM-REPO'
  }));
  const bin = path.join(base, 'fakebin');
  await mkdir(bin);
  for (const [name, body] of [['docker', FAKE_DOCKER], ['git', FAKE_GIT]]) {
    await writeFile(path.join(bin, name), body);
    await chmod(path.join(bin, name), 0o755);
  }
  return {
    base,
    repo,
    bin,
    state: path.join(base, 'state'),
    log: path.join(base, 'calls.log')
  };
}
async function config(place, overrides = {}) {
  const text = await readFile(path.join(REPO, 'update.config.json'), 'utf8');
  const value = JSON.parse(text);
  value.source = {
    url: 'https://git.example.invalid/team/quizkit.git',
    branch: 'master',
    subdirectory: ''
  };
  value.target = {
    directory: 'deploy'
  };
  value.firstDeploy = {
    command: ['sh', './start.sh']
  };
  return JSON.stringify({
    ...value,
    ...overrides
  }, null, 2);
}

// An existing deployment: the script lives inside it, as it does after 归位.
async function existingDeployment(place, overrides = {}) {
  const target = path.join(place.base, 'deploy');
  await mkdir(path.join(target, 'server'), {
    recursive: true
  });
  await mkdir(path.join(target, 'backups'));
  await mkdir(path.join(target, '.data'));
  await writeFile(path.join(target, 'compose.yaml'), 'services: {}\n# old\n');
  await writeFile(path.join(target, 'server', 'app.mjs'), '// old version\n');
  await writeFile(path.join(target, '.env'), 'POSTGRES_PASSWORD=keep-me\n');
  await writeFile(path.join(target, 'backups', 'earlier.txt'), 'previous backup\n');
  await writeFile(path.join(target, '.data', 'master.key'), 'local-key\n');
  await copyFile(path.join(REPO, 'update.py'), path.join(target, 'update.py'));
  await writeFile(path.join(target, 'update.config.json'), await config(place, overrides));
  return target;
}

// A bare machine: only the two files, no deployment yet.
async function bareMachine(place, overrides = {}) {
  await copyFile(path.join(REPO, 'update.py'), path.join(place.base, 'update.py'));
  await writeFile(path.join(place.base, 'update.config.json'), await config(place, overrides));
  return place.base;
}
function run(place, where, {
  args = [],
  env = {},
  stdin
} = {}) {
  return new Promise(resolve => {
    const child = spawn('python3', [path.join(where, 'update.py'), ...args], {
      cwd: where,
      env: {
        ...process.env,
        PATH: place.bin + path.delimiter + process.env.PATH,
        XDG_STATE_HOME: place.state,
        FAKE_LOG: place.log,
        FAKE_GIT_SOURCE: place.repo,
        ...env
      }
    });
    if (stdin !== undefined) child.stdin.end(stdin);
    let out = '';
    child.stdout.on('data', c => out += c);
    child.stderr.on('data', c => out += c);
    child.on('close', code => resolve({
      code,
      output: out
    }));
  });
}
// The first-run flow is defined by there being a real terminal to ask at, so a
// pipe cannot exercise it: node's spawn never gives the child a tty. This runs
// update.py on a pty and types the answers into it.
const PTY_HELPER = `import os, pty, select, subprocess, sys, time

directory, answers = sys.argv[1], sys.argv[2]
master, slave = pty.openpty()
child = subprocess.Popen([sys.executable, 'update.py'] + sys.argv[3:], cwd=directory,
                         stdin=slave, stdout=slave, stderr=slave)
os.close(slave)
os.write(master, answers.encode('utf-8'))
seen = b''
# A program still asking after the answers ran out would otherwise hang the
# whole test run; give up and report instead.
deadline = time.time() + 20
while time.time() < deadline:
    if not select.select([master], [], [], 0.1)[0]:
        if child.poll() is not None:
            break
        continue
    try:
        chunk = os.read(master, 4096)
    except OSError:
        break
    if not chunk:
        break
    seen += chunk
os.close(master)
sys.stdout.write(seen.decode('utf-8', 'replace'))
if child.poll() is None:
    child.kill()
    child.wait()
    sys.exit(98)
sys.exit(child.wait())
`;
function runOnTerminal(place, where, answers, args = []) {
  return new Promise(resolve => {
    const child = spawn('python3', ['-c', PTY_HELPER, where, answers, ...args], {
      cwd: where,
      env: {
        ...process.env,
        PATH: place.bin + path.delimiter + process.env.PATH,
        XDG_STATE_HOME: place.state,
        FAKE_LOG: place.log,
        FAKE_GIT_SOURCE: place.repo,
        // Line prompts, whatever terminal the tests happen to run in.
        TERM: 'dumb'
      }
    });
    let out = '';
    child.stdout.on('data', c => out += c);
    child.stderr.on('data', c => out += c);
    child.on('close', code => resolve({
      code,
      output: out
    }));
  });
}

// Drives the interactive screens: waits for a piece of text to be drawn, then
// types the next keys, the way a person reads before pressing anything.
// steps: [[waitFor, keys], ...]; keys '__STOP__' ends the run there.
const TUI_DRIVER = String.raw`import fcntl, json, os, pty, select, struct, subprocess, sys, termios, time

directory, steps, args = sys.argv[1], json.loads(sys.argv[2]), sys.argv[3:]
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 90, 0, 0))
child = subprocess.Popen([sys.executable, 'update.py'] + args, cwd=directory, stdin=slave, stdout=slave, stderr=slave)
os.close(slave)
seen = b''

def pump(timeout):
    global seen
    if select.select([master], [], [], timeout)[0]:
        try:
            chunk = os.read(master, 65536)
        except OSError:
            return False
        if not chunk:
            return False
        seen += chunk
        return True
    return child.poll() is None

def finish(code):
    sys.stdout.write(seen.decode('utf-8', 'replace'))
    sys.exit(code)

cursor = 0
for wait, keys in steps:
    if wait:
        deadline = time.time() + 10
        needle = wait.encode()
        while needle not in seen[cursor:]:
            if time.time() > deadline or (not pump(0.05) and child.poll() is not None):
                child.kill()
                sys.stdout.write('[driver] never saw: ' + wait + chr(10))
                finish(99)
        cursor = seen.index(needle, cursor) + len(needle)
    if keys == '__STOP__':
        settle = time.time() + 0.4
        while time.time() < settle:
            pump(0.05)
        child.kill()
        finish(0)
    os.write(master, keys.encode())
deadline = time.time() + 20
while child.poll() is None and time.time() < deadline:
    pump(0.05)
if child.poll() is None:
    # Still waiting for keys nobody will press: kill it before draining,
    # since pump() keeps returning True while the child is alive.
    child.kill()
    child.wait()
    finish(98)
while pump(0.05):
    pass
finish(child.returncode)
`;
const ESC = '\u001b';
const DOWN = ESC + '[B';
function runTui(place, where, steps, args = []) {
  return new Promise(resolve => {
    const child = spawn('python3', ['-c', TUI_DRIVER, where, JSON.stringify(steps), ...args], {
      cwd: where,
      env: {
        ...process.env,
        PATH: place.bin + path.delimiter + process.env.PATH,
        XDG_STATE_HOME: place.state,
        FAKE_LOG: place.log,
        FAKE_GIT_SOURCE: place.repo,
        TERM: 'xterm-256color'
      }
    });
    let out = '';
    child.stdout.on('data', c => out += c);
    child.stderr.on('data', c => out += c);
    child.on('close', code => resolve({
      code,
      output: out
    }));
  });
}
async function savedSource(target) {
  return JSON.parse(await readFile(path.join(target, 'update.config.json'), 'utf8')).source;
}
async function calls(place) {
  if (!existsSync(place.log)) return [];
  return (await readFile(place.log, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line).join(' '));
}
async function journal(place) {
  const base = path.join(place.state, 'compose-update');
  const entries = await readdir(base);
  return JSON.parse(await readFile(path.join(base, entries[0], 'journal.json'), 'utf8'));
}
test('更新：整个项目先留一份 .old，再合并新版本', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  const result = await run(place, target);
  assert.equal(result.code, 0, result.output);
  const snapshot = path.join(place.base, 'deploy.old');
  assert.ok(existsSync(snapshot), '必须在同级目录留下 deploy.old');
  assert.equal(await readFile(path.join(snapshot, 'server', 'app.mjs'), 'utf8'), '// old version\n', '.old 里必须是旧版本的源码');
  assert.equal(await readFile(path.join(target, 'server', 'app.mjs'), 'utf8'), '// new version\n', '部署目录里必须是新版本');
  assert.equal((await journal(place)).state, 'complete');
});
test('更新：.env、backups 和本地数据目录不被覆盖，也不进 .old', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  await run(place, target);
  assert.equal(await readFile(path.join(target, '.env'), 'utf8'), 'POSTGRES_PASSWORD=keep-me\n', '.env 必须原样保留');
  assert.ok(existsSync(path.join(target, 'backups', 'earlier.txt')), '原有备份不得被清掉');
  assert.equal(await readFile(path.join(target, '.data', 'master.key'), 'utf8'), 'local-key\n', '本地数据目录不得被仓库内容覆盖');
  const snapshot = path.join(place.base, 'deploy.old');
  assert.ok(existsSync(path.join(snapshot, '.env')), '.env 需要进快照，否则快照无法独立回滚');
  assert.ok(!existsSync(path.join(snapshot, 'backups')), 'backups 不必进快照，避免快照无限增大');
  assert.ok(!existsSync(path.join(snapshot, '.data')), '本地数据目录不必进快照');
});
test('更新：已有的 .old 改名保留，不会被悄悄删掉', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  const snapshot = path.join(place.base, 'deploy.old');
  await mkdir(snapshot);
  await writeFile(path.join(snapshot, 'marker.txt'), 'an even older version\n');
  const result = await run(place, target);
  assert.equal(result.code, 0, result.output);
  const siblings = (await readdir(place.base)).filter(name => name.startsWith('deploy.old'));
  assert.ok(siblings.length >= 2, '旧快照应被改名保留：' + siblings.join(', '));
  const retired = siblings.find(name => name !== 'deploy.old');
  assert.equal(await readFile(path.join(place.base, retired, 'marker.txt'), 'utf8'), 'an even older version\n');
});
test('更新：跑完把脚本和“操作者的”配置归位，仓库里的配置不得覆盖它', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  await run(place, target);
  const placed = JSON.parse(await readFile(path.join(target, 'update.config.json'), 'utf8'));
  assert.equal(placed.name, 'QuizKit', '仓库自带的 update.config.json 不能覆盖服务器上的那份');
  assert.ok(placed.source.url.includes('git.example.invalid'), '必须保留操作者填的仓库地址');
  assert.ok(existsSync(path.join(target, 'update.py')));
  const mode = (await stat(path.join(target, 'update.config.json'))).mode & 0o777;
  assert.equal(mode, 0o600, '配置里可能有凭据，权限必须是 600');
});
test('初次部署：只要脚本和配置两个文件，就能建出部署并启动', async t => {
  const place = await sandbox(t);
  const where = await bareMachine(place);
  const result = await run(place, where);
  assert.equal(result.code, 0, result.output);
  const target = path.join(place.base, 'deploy');
  assert.ok(existsSync(path.join(target, 'compose.yaml')), '应当建出部署目录');
  assert.ok(existsSync(path.join(target, 'update.py')), '脚本应当归位到部署目录');
  // 仓库里自带一份 update.config.json；归位必须用操作者那份盖掉它，
  // 否则下次运行就丢了仓库地址和凭据。
  const placed = JSON.parse(await readFile(path.join(target, 'update.config.json'), 'utf8'));
  assert.equal(placed.name, 'QuizKit', '仓库自带的配置不能留在部署目录里');
  assert.ok(placed.source.url.includes('git.example.invalid'), '必须保留操作者填的仓库地址');
  assert.match(result.output, /初次部署/);
  const lines = await calls(place);
  assert.ok(lines.some(line => line.startsWith('git clone')), '必须从仓库拉取源码');
  assert.ok(!lines.some(line => line.includes('pg_dump')), '初次部署没有旧数据库可备份');
  assert.ok(!existsSync(path.join(place.base, 'deploy.old')), '初次部署不该产生 .old');
  assert.equal((await journal(place)).state, 'deployed');
});
test('拉取失败时完全不碰现有部署', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  const result = await run(place, target, {
    env: {
      FAKE_FAIL: 'clone'
    }
  });
  assert.equal(result.code, 1);
  assert.equal(await readFile(path.join(target, 'server', 'app.mjs'), 'utf8'), '// old version\n');
  assert.ok(!existsSync(path.join(place.base, 'deploy.old')), '没取到新版本就不该产生快照');
  const lines = await calls(place);
  assert.ok(!lines.some(line => line.includes('build') || line.includes('up -d')), '不应执行任何构建或切换');
});
test('克隆地址里的凭据不会出现在输出里', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place, {
    source: {
      url: 'https://deploy-bot:s3cr3t-token@git.example.invalid/team/quizkit.git',
      branch: 'master'
    }
  });
  const result = await run(place, target);
  assert.doesNotMatch(result.output, /s3cr3t-token/, '输出里不得出现 token');
  assert.doesNotMatch(result.output, /deploy-bot/, '输出里不得出现用户名');
  assert.match(result.output, /\*\*\*@git\.example\.invalid/);
});
test('只带令牌、没有用户名的私有仓库地址同样被遮掉', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place, {
    source: {
      url: 'https://ghp_PrivateRepoToken123@github.com/team/quizkit.git',
      branch: 'master'
    }
  });
  const result = await run(place, target);
  assert.doesNotMatch(result.output, /ghp_PrivateRepoToken123/, '输出里不得出现令牌');
  assert.match(result.output, /\*\*\*@github\.com/);
});
test('私有仓库拉不到时，直接提示要配 SSH 部署密钥或令牌', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  const result = await run(place, target, {
    env: {
      FAKE_FAIL: 'clone'
    }
  });
  assert.equal(result.code, 1);
  assert.match(result.output, /私有仓库/);
  assert.match(result.output, /--configure/, '拉不到时要告诉人怎么重新设置');
  assert.doesNotMatch(result.output, /https:\/\/<令牌>@/, '不该再教人把令牌拼进地址');
  assert.match(result.output, /SSH 部署密钥|访问令牌/);
  // 不能卡在密码输入上
  assert.doesNotMatch(result.output, /Password for|Username for/);
});
test('没填仓库就运行，直接进入设置，保存后权限是 600', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place, {
    source: {
      url: '',
      branch: 'master'
    }
  });
  const result = await run(place, target, {
    args: ['--configure'],
    stdin: 'git@gitea.example:team/quizkit.git\nmain\n'
  });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /设置代码仓库/);
  const saved = JSON.parse(await readFile(path.join(target, 'update.config.json'), 'utf8'));
  assert.equal(saved.source.url, 'git@gitea.example:team/quizkit.git');
  assert.equal(saved.source.branch, 'main');
  assert.ok(!('token' in saved.source), 'SSH 地址不该存令牌');
  assert.equal((await stat(path.join(target, 'update.config.json'))).mode & 0o777, 0o600);
  assert.deepEqual(await calls(place), [], '设置过程不该执行任何命令');
});
test('没有终端时不停在提问上，而是说清楚怎么设置', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place, {
    source: {
      url: '',
      branch: 'master'
    }
  });
  const result = await run(place, target, {
    stdin: ''
  });
  assert.equal(result.code, 1);
  assert.match(result.output, /--configure/);
  assert.doesNotMatch(result.output, /仓库地址（如/, '无人应答时不该发问');
  assert.deepEqual(await calls(place), [], '没配置好就不该动部署');
});
test('HTTPS 令牌单独存放，克隆时才注入地址', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place, {
    source: {
      url: 'https://gitea.example/team/quizkit.git',
      branch: 'master',
      token: 'tok_SuperSecret42'
    }
  });
  const result = await run(place, target, {
    args: ['--configure'],
    stdin: '\n\n\n'
  });
  assert.equal(result.code, 0, result.output);
  const saved = JSON.parse(await readFile(path.join(target, 'update.config.json'), 'utf8'));
  assert.equal(saved.source.url, 'https://gitea.example/team/quizkit.git', '令牌不该写进地址');
  assert.equal(saved.source.token, 'tok_SuperSecret42', '回车应保留原令牌');
  assert.doesNotMatch(result.output, /tok_SuperSecret42/, '确认信息里不该回显令牌');
  const update = await run(place, target);
  assert.equal(update.code, 0, update.output);
  const cloned = (await calls(place)).find(line => line.startsWith('git clone'));
  assert.ok(cloned.includes('tok_SuperSecret42@gitea.example'), '克隆时才把令牌注入地址');
  assert.doesNotMatch(update.output, /tok_SuperSecret42/, '令牌不得出现在输出里');
});
test('git 把地址回显进报错，令牌仍然被抹掉', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place, {
    source: {
      url: 'https://gitea.example/team/quizkit.git',
      branch: 'master',
      token: 'tok_SuperSecret42'
    }
  });
  const result = await run(place, target, {
    env: {
      FAKE_FAIL: 'clone'
    }
  });
  assert.equal(result.code, 1);
  assert.match(result.output, /could not read from/, '应当带上 git 自己的报错');
  assert.doesNotMatch(result.output, /tok_SuperSecret42/, 'git 回显的地址里也不得漏出令牌');
  assert.match(result.output, /\*\*\*/, '应当看得出这里有东西被遮掉了');
});
test('在终端里首次运行，不带参数也直接进入仓库设置，设置完接着更新', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place, {
    source: {
      url: '',
      branch: 'master'
    }
  });
  const result = await runOnTerminal(place, target, 'git@gitea.example:team/quizkit.git\nmain\n');
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /设置代码仓库/, '首次运行应当直接问仓库，而不是让人去改 JSON');
  const saved = JSON.parse(await readFile(path.join(target, 'update.config.json'), 'utf8'));
  assert.equal(saved.source.url, 'git@gitea.example:team/quizkit.git');
  assert.equal(saved.source.branch, 'main');
  const cloned = (await calls(place)).find(line => line.startsWith('git clone'));
  assert.ok(cloned, '设置完应当继续执行更新，而不是让人再跑一次');
  assert.ok(cloned.includes('git@gitea.example:team/quizkit.git'), cloned);
  assert.ok(cloned.includes('main'), cloned);
  assert.equal(await readFile(path.join(target, 'server', 'app.mjs'), 'utf8'), '// new version\n');
});
test('--dry-run 遇到没设置的仓库时拒绝，而不是问完再把配置写进磁盘', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place, {
    source: {
      url: '',
      branch: 'master'
    }
  });
  const file = path.join(target, 'update.config.json');
  const before = await readFile(file, 'utf8');

  // 必须在真终端上跑：管道的话会被 isatty 挡下，就证明不了是 --dry-run 挡的。
  const result = await runOnTerminal(place, target, 'git@gitea.example:team/quizkit.git\nmain\n', ['--dry-run']);
  assert.equal(result.code, 1);
  assert.match(result.output, /--dry-run 不会写配置文件/);
  assert.doesNotMatch(result.output, /=== 设置代码仓库 ===/, '--dry-run 不该发问');
  assert.equal(await readFile(file, 'utf8'), before, '--dry-run 承诺不改动任何文件');
  assert.deepEqual(await calls(place), [], '--dry-run 这条路径不该执行任何命令');
});
test('--configure 和 --dry-run 一起给会被拒绝，配置不变', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place, {
    source: {
      url: '',
      branch: 'master'
    }
  });
  const file = path.join(target, 'update.config.json');
  const before = await readFile(file, 'utf8');
  const result = await run(place, target, {
    args: ['--configure', '--dry-run'],
    stdin: 'git@gitea.example:team/quizkit.git\nmain\n'
  });
  assert.equal(result.code, 1);
  assert.match(result.output, /相抵/);
  assert.equal(await readFile(file, 'utf8'), before);
});
test('令牌填错了可以用 --configure 换掉，新旧令牌都不进输出', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place, {
    source: {
      url: 'https://gitea.example/team/quizkit.git',
      branch: 'master',
      token: 'tok_WRONG'
    }
  });
  const result = await run(place, target, {
    args: ['--configure'],
    stdin: '\n\ntok_RIGHT\n'
  });
  assert.equal(result.code, 0, result.output);
  const saved = JSON.parse(await readFile(path.join(target, 'update.config.json'), 'utf8'));
  assert.equal(saved.source.token, 'tok_RIGHT');
  assert.doesNotMatch(result.output, /tok_WRONG/, '旧令牌不该被回显出来');
  assert.doesNotMatch(result.output, /tok_RIGHT/, '新令牌也不该被回显出来');
});
test('输入 - 可以清除已存的令牌，改用 SSH 密钥或凭据助手', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place, {
    source: {
      url: 'https://gitea.example/team/quizkit.git',
      branch: 'master',
      token: 'tok_WRONG'
    }
  });
  const result = await run(place, target, {
    args: ['--configure'],
    stdin: '\n\n-\n'
  });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /输入 - 清除/, '要让人知道有这条路');
  const saved = JSON.parse(await readFile(path.join(target, 'update.config.json'), 'utf8'));
  assert.ok(!('token' in saved.source), '令牌应当被彻底删掉，而不是留个空串');
  assert.equal(saved.source.url, 'https://gitea.example/team/quizkit.git');

  // 清掉之后就不该再往地址里注入任何东西
  const update = await run(place, target);
  assert.equal(update.code, 0, update.output);
  const cloned = (await calls(place)).find(line => line.startsWith('git clone'));
  assert.ok(cloned.includes('https://gitea.example/team/quizkit.git'), cloned);
  assert.ok(!cloned.includes('@gitea.example'), cloned);
});
test('把仓库改到另一个 HTTPS 主机时，旧主机的令牌不会被带过去', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place, {
    source: {
      url: 'https://gitea.company.example/team/quizkit.git',
      branch: 'master',
      token: 'tok_GITEA_SECRET'
    }
  });
  // 新地址、分支回车、令牌那一问也回车——修之前这样会把内网令牌发给 github
  const result = await run(place, target, {
    args: ['--configure'],
    stdin: 'https://github.com/someone-else/fork.git\n\n\n'
  });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /仓库主机变了/);
  assert.doesNotMatch(result.output, /tok_GITEA_SECRET/);
  const saved = JSON.parse(await readFile(path.join(target, 'update.config.json'), 'utf8'));
  assert.equal(saved.source.url, 'https://github.com/someone-else/fork.git');
  assert.ok(!('token' in saved.source), '旧令牌必须被丢掉');
  const update = await run(place, target);
  const cloned = (await calls(place)).find(line => line.startsWith('git clone'));
  assert.ok(cloned && !cloned.includes('tok_GITEA_SECRET'), '克隆地址里不能出现旧主机的令牌');
  assert.doesNotMatch(update.output, /tok_GITEA_SECRET/);
});
test('同一主机换个仓库（大小写不同也算同一主机），回车仍保留令牌', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place, {
    source: {
      url: 'https://gitea.company.example/team/quizkit.git',
      branch: 'master',
      token: 'tok_SAME_HOST'
    }
  });
  const result = await run(place, target, {
    args: ['--configure'],
    stdin: 'https://Gitea.Company.Example/me/quizkit-fork.git\n\n\n'
  });
  assert.equal(result.code, 0, result.output);
  assert.doesNotMatch(result.output, /仓库主机变了/);
  const saved = JSON.parse(await readFile(path.join(target, 'update.config.json'), 'utf8'));
  assert.equal(saved.source.token, 'tok_SAME_HOST');
});
test('从 HTTPS 改成 SSH 地址时令牌自动去掉，不用另外清除', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place, {
    source: {
      url: 'https://gitea.company.example/team/quizkit.git',
      branch: 'master',
      token: 'tok_TO_DROP'
    }
  });
  const result = await run(place, target, {
    args: ['--configure'],
    stdin: 'git@gitea.company.example:team/quizkit.git\n\n'
  });
  assert.equal(result.code, 0, result.output);
  assert.doesNotMatch(result.output, /访问令牌/, 'SSH 地址不该问令牌');
  const saved = JSON.parse(await readFile(path.join(target, 'update.config.json'), 'utf8'));
  assert.equal(saved.source.url, 'git@gitea.company.example:team/quizkit.git');
  assert.ok(!('token' in saved.source));
});
test('界面：首次运行打开仓库配置页，填好地址保存后接着更新', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place, {
    source: {
      url: '',
      branch: 'master'
    }
  });
  const result = await runTui(place, target, [['Enter 编辑', '\r'], ['Esc 返回', 'git@gitea.example:team/quizkit.git\r'], ['Enter 编辑', DOWN + DOWN + '\r']]);
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /仓库配置/);
  assert.match(result.output, /❯/, '应当是选择界面，而不是逐行提问');
  const saved = await savedSource(target);
  assert.equal(saved.url, 'git@gitea.example:team/quizkit.git');
  assert.equal(saved.branch, 'master');
  assert.equal((await stat(path.join(target, 'update.config.json'))).mode & 0o777, 0o600);
  const cloned = (await calls(place)).find(line => line.startsWith('git clone'));
  assert.ok(cloned?.includes('git@gitea.example:team/quizkit.git'), '保存后应当接着执行更新');
});
test('界面：首次运行在配置页放弃，就不更新、不写配置', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place, {
    source: {
      url: '',
      branch: 'master'
    }
  });
  const before = await readFile(path.join(target, 'update.config.json'), 'utf8');
  const result = await runTui(place, target, [['Enter 编辑', ESC]]);
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /没有保存仓库配置/);
  assert.equal(await readFile(path.join(target, 'update.config.json'), 'utf8'), before);
  assert.deepEqual(await calls(place), []);
});
test('界面：每次启动先显示当前配置并询问，回车按原配置更新', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  const before = await readFile(path.join(target, 'update.config.json'), 'utf8');
  const result = await runTui(place, target, [['是否需要修改仓库配置', ''], ['Esc 退出', '\r']]);
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /git\.example\.invalid\/team\/quizkit\.git/, '询问前要让人看到正在用的仓库');
  assert.match(result.output, /不用，按以上配置更新/);
  assert.equal(await readFile(path.join(target, 'update.config.json'), 'utf8'), before);
  assert.ok((await calls(place)).some(line => line.startsWith('git clone')), '确认后应当执行更新');
});
test('界面：启动时选「修改」，改了分支保存后回到确认页，再按新分支更新', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  const again = await runTui(place, target, [['Esc 退出', '2'], ['Enter 编辑', DOWN + '\r'], ['Esc 返回', '\u0015release\r'], ['Enter 编辑', DOWN + DOWN + '\r'], ['分支 release', ''], ['Esc 退出', '1']]);
  assert.equal(again.code, 0, again.output);
  assert.equal((await savedSource(target)).branch, 'release');
  // 保存后回到确认页，确认页上显示的已经是新分支
  const afterSave = again.output.slice(again.output.indexOf('已保存'));
  assert.match(afterSave, /是否需要修改仓库配置/);
  assert.match(afterSave, /release/);
  const cloned = (await calls(place)).filter(line => line.startsWith('git clone')).at(-1);
  assert.match(cloned, /--branch release/);
});
test('界面：启动时按 Esc 或选「退出」，不执行任何命令', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  const viaEsc = await runTui(place, target, [['Esc 退出', ESC]]);
  assert.equal(viaEsc.code, 0, viaEsc.output);
  assert.match(viaEsc.output, /已退出，未执行更新/);
  const viaThree = await runTui(place, target, [['Esc 退出', '3']]);
  assert.equal(viaThree.code, 0, viaThree.output);
  assert.deepEqual(await calls(place), []);
});
test('界面：HTTPS 令牌在输入框里显示成 •，保存后只在克隆时注入，从不出现在输出里', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place, {
    source: {
      url: 'https://gitea.example/team/quizkit.git',
      branch: 'master'
    }
  });
  const result = await runTui(place, target, [['Esc 退出', '2'], ['Enter 编辑', DOWN + DOWN + '\r'], ['Esc 返回', 'tok_TUI_SECRET\r'], ['已设置', DOWN + '\r'], ['已保存', ''], ['Esc 退出', '\r']]);
  assert.equal(result.code, 0, result.output);
  assert.doesNotMatch(result.output, /tok_TUI_SECRET/, '令牌不得出现在屏幕上');
  assert.match(result.output, /•{14}/);
  assert.equal((await savedSource(target)).token, 'tok_TUI_SECRET');
  const cloned = (await calls(place)).find(line => line.startsWith('git clone'));
  assert.ok(cloned.includes('tok_TUI_SECRET@gitea.example'));
});
test('界面：已存令牌可以选择清除；地址换到另一台主机时旧令牌自动丢掉', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place, {
    source: {
      url: 'https://gitea.example/team/quizkit.git',
      branch: 'master',
      token: 'tok_OLD'
    }
  });
  const cleared = await runTui(place, target, [['Esc 退出', '2'], ['Enter 编辑', DOWN + DOWN + '\r'], ['清除已保存的令牌', '2'], ['令牌已清除', DOWN + '\r'], ['已保存', ''], ['Esc 退出', '3']]);
  assert.equal(cleared.code, 0, cleared.output);
  assert.ok(!('token' in (await savedSource(target))));
  await writeFile(path.join(target, 'update.config.json'), await config(place, {
    source: {
      url: 'https://gitea.example/team/quizkit.git',
      branch: 'master',
      token: 'tok_OLD'
    }
  }));
  const moved = await runTui(place, target, [['Esc 退出', '2'], ['Enter 编辑', '\r'], ['Esc 返回', '\u0015https://github.com/other/fork.git\r'], ['仓库主机变了', DOWN + DOWN + DOWN + '\r'], ['已保存', ''], ['Esc 退出', '3']]);
  assert.equal(moved.code, 0, moved.output);
  assert.doesNotMatch(moved.output, /tok_OLD/);
  const saved = await savedSource(target);
  assert.equal(saved.url, 'https://github.com/other/fork.git');
  assert.ok(!('token' in saved), '旧主机的令牌不能带到新主机');
});
test('Windows 与 TERM=dumb：同样的询问退回逐行提问，回车默认按原配置更新', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  const result = await runOnTerminal(place, target, '\n');
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /是否需要修改仓库配置/);
  assert.match(result.output, /请输入序号（回车默认 1）/);
  assert.doesNotMatch(result.output, /❯/, '逐行模式不画选择界面');
  assert.ok((await calls(place)).some(line => line.startsWith('git clone')));
  const quit = await runOnTerminal(place, target, '3\n');
  assert.match(quit.output, /已退出，未执行更新/);
});
test('--yes 不询问；--dry-run 不询问但列出正在用的配置；管道输入从不询问', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  const yes = await runTui(place, target, [], ['--yes']);
  assert.equal(yes.code, 0, yes.output);
  assert.doesNotMatch(yes.output, /是否需要修改仓库配置/);
  const dry = await runTui(place, target, [], ['--dry-run']);
  assert.equal(dry.code, 0, dry.output);
  assert.doesNotMatch(dry.output, /是否需要修改仓库配置/);
  assert.match(dry.output, /仓库：https:\/\/git\.example\.invalid/);
  const piped = await run(place, target);
  assert.equal(piped.code, 0, piped.output);
  assert.doesNotMatch(piped.output, /是否需要修改仓库配置/, 'cron 和管道没人回答，问了就会挂住');
});
test('永远不执行 SQL、不删卷、不 down', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  await run(place, target);
  for (const line of await calls(place)) {
    assert.doesNotMatch(line, /\bdown\b/, '不得调用 compose down：' + line);
    assert.doesNotMatch(line, /volume rm|--volumes|\s-v\b/, '不得删除数据卷：' + line);
    assert.doesNotMatch(line, /\bpsql\b/, '不得执行 SQL：' + line);
    if (line.startsWith('docker exec bbbbbbbbbbbb')) {
      assert.match(line, /printenv|pg_dump|pg_restore -l|chmod 600|rm -f/, '对数据库只允许只读备份与清理：' + line);
    }
  }
});
test('构建失败：旧容器不重启，文件还原回旧版本', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  const result = await run(place, target, {
    env: {
      FAKE_FAIL: 'build web'
    }
  });
  assert.equal(result.code, 1);
  const lines = await calls(place);
  assert.ok(!lines.some(line => line.includes('up -d')), '构建失败后不应重建任何服务');
  assert.equal(await readFile(path.join(target, 'server', 'app.mjs'), 'utf8'), '// old version\n', '文件应当还原回旧版本');
  assert.equal((await journal(place)).state, 'failed_before_stop');
});
test('切换失败：镜像和文件一起回滚', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  const result = await run(place, target, {
    env: {
      FAKE_FAIL: 'up -d --no-deps web',
      FAKE_FAIL_TIMES: '1'
    }
  });
  assert.equal(result.code, 1);
  const lines = await calls(place);
  assert.ok(lines.some(line => line.includes('tag') && line.includes('compose-update-rollback-web')), '切换前应给原镜像打回滚标记');
  assert.ok(lines.some(line => line.includes('tag') && line.includes('quizkit-web:latest')), '回滚应把原镜像标记回 compose 使用的名字');
  assert.equal(await readFile(path.join(target, 'server', 'app.mjs'), 'utf8'), '// old version\n');
  assert.equal((await journal(place)).state, 'rolled_back');
});
test('回滚本身也失败时，状态不得记为终态', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  const result = await run(place, target, {
    env: {
      FAKE_FAIL: 'up -d --no-deps web'
    }
  });
  assert.equal(result.code, 1);
  const record = await journal(place);
  assert.equal(record.state, 'rollback_failed');
  const FINAL = ['complete', 'deployed', 'rolled_back', 'prepared', 'failed_before_stop'];
  assert.ok(!FINAL.includes(record.state), '半切换状态必须仍然“欠恢复”');
  assert.match(result.output, /新版本已切换但未能回滚/);
  const status = await run(place, target, {
    args: ['--status']
  });
  assert.equal(status.code, 2);
  assert.match(status.output, /没有正常结束/);
});
test('健康检查不通过：同样回滚', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  const result = await run(place, target, {
    env: {
      FAKE_HEALTH: 'unhealthy'
    }
  });
  assert.equal(result.code, 1);
  assert.match(result.output, /健康检查失败/);
  assert.equal((await journal(place)).state, 'rolled_back');
});
test('主密钥长度异常时停止，且不动任何文件', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  const result = await run(place, target, {
    env: {
      FAKE_KEY_BYTES: '16'
    }
  });
  assert.equal(result.code, 1);
  assert.match(result.output, /master\.key 长度异常/);
  assert.equal(await readFile(path.join(target, 'server', 'app.mjs'), 'utf8'), '// old version\n', '备份没通过校验就不该合并新版本');
  assert.ok(!existsSync(path.join(place.base, 'deploy.old')), '备份失败发生在快照之前');
});
test('同一服务存在多个容器时拒绝，提示用原项目名', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  const result = await run(place, target, {
    env: {
      FAKE_DOUBLE: 'web'
    }
  });
  assert.equal(result.code, 1);
  assert.match(result.output, /没有唯一正在运行的 web/);
  assert.match(result.output, /--project/);
});
test('--dry-run 不改动任何文件，也不执行会改动部署的命令', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  const result = await run(place, target, {
    args: ['--dry-run']
  });
  assert.equal(result.code, 0, result.output);
  assert.ok(!existsSync(path.join(place.base, 'deploy.old')), 'dry-run 不该产生快照');
  assert.equal(await readFile(path.join(target, 'server', 'app.mjs'), 'utf8'), '// old version\n');
  for (const line of await calls(place)) {
    assert.doesNotMatch(line, /git clone|\bbuild\b|\bup -d\b|\btag\b/, 'dry-run 不应真的执行：' + line);
  }
  assert.match(result.output, /\[dry-run\]/);
});
test('--project 会把项目名透传给面向项目的 compose 命令', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  await run(place, target, {
    args: ['--project', 'quizkitaws']
  });
  // `docker compose version` 问的是插件本身，不针对某个项目，所以不带 -p
  const project = (await calls(place)).filter(line => line.startsWith('docker compose ') && !line.includes('compose version'));
  assert.ok(project.length > 0);
  for (const line of project) {
    assert.ok(line.startsWith('docker compose -p quizkitaws '), line);
  }
});
test('已有更新进程时拒绝并发运行', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  await run(place, target);
  const base = path.join(place.state, 'compose-update');
  const directory = path.join(base, (await readdir(base))[0]);
  await writeFile(path.join(directory, 'update.lock'), String(process.pid));
  const result = await run(place, target);
  assert.equal(result.code, 1);
  assert.match(result.output, /另一个更新进程正在运行/);
});
