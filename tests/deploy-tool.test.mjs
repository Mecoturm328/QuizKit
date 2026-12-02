import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, copyFile, chmod, readdir, rm, stat, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const REPO = fileURLToPath(new URL('..', import.meta.url));

// deploy.py only reaches the outside world through `git` and `docker`, so the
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
        # FAKE_RUNNING_FLAG: nothing runs until deploy/start.sh has created
        # that file (a first deployment whose start failed); unset, the
        # services of an existing deployment are up.
        flag = os.environ.get('FAKE_RUNNING_FLAG')
        if flag and not os.path.exists(flag):
            done('\\n')
        service = rest[2] if len(rest) > 2 else None
        if service is None:
            # No service named: every container of the project.
            done('aaaaaaaaaaaa\\nbbbbbbbbbbbb\\n')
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
  await mkdir(path.join(repo, 'deploy'));
  // Stands in for the real start script: FAKE_START_FAIL makes it fail the
  // way a first start can, and on success it brings the services "up".
  await writeFile(path.join(repo, 'deploy', 'start.sh'), '#!/bin/sh\n[ -z "$FAKE_LOG" ] || echo \'["start.sh"]\' >> "$FAKE_LOG"\nif [ -n "$FAKE_START_FAIL" ]; then echo start failed >&2; exit 1; fi\n[ -z "$FAKE_RUNNING_FLAG" ] || : > "$FAKE_RUNNING_FLAG"\necho started\n');
  await chmod(path.join(repo, 'deploy', 'start.sh'), 0o755);
  for (const name of ['start.ps1', 'enable-https.sh', 'compose.https.yaml', 'Caddyfile']) {
    await writeFile(path.join(repo, 'deploy', name), `# ${name} from the new version\n`);
  }
  await copyFile(path.join(REPO, 'deploy', 'deploy.py'), path.join(repo, 'deploy', 'deploy.py'));
  // The repository's own config is a blank template: its source must never win
  // over the operator's, while its other settings follow the new version.
  const template = JSON.parse(await readFile(path.join(REPO, 'deploy', 'deploy.config.json'), 'utf8'));
  template.messages.finished = 'FROM-REPO：更新完成。';
  await writeFile(path.join(repo, 'deploy', 'deploy.config.json'), JSON.stringify(template, null, 2));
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
  const text = await readFile(path.join(REPO, 'deploy', 'deploy.config.json'), 'utf8');
  const value = JSON.parse(text);
  value.source = {
    url: 'https://git.example.invalid/team/quizkit.git',
    branch: 'master',
    subdirectory: ''
  };
  value.target = {
    directory: 'site'
  };
  value.firstDeploy = {
    command: ['sh', './deploy/start.sh']
  };
  return JSON.stringify({
    ...value,
    ...overrides
  }, null, 2);
}

// An existing deployment: the script lives in its deploy/, as it does after 归位.
async function existingDeployment(place, overrides = {}) {
  const target = path.join(place.base, 'site');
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
  await mkdir(path.join(target, 'deploy'));
  await copyFile(path.join(REPO, 'deploy', 'deploy.py'), path.join(target, 'deploy', 'deploy.py'));
  await writeFile(path.join(target, 'deploy', 'deploy.config.json'), await config(place, overrides));
  return target;
}

// A bare machine: only the two files, no deployment yet.
async function bareMachine(place, overrides = {}) {
  await copyFile(path.join(REPO, 'deploy', 'deploy.py'), path.join(place.base, 'deploy.py'));
  await writeFile(path.join(place.base, 'deploy.config.json'), await config(place, overrides));
  return place.base;
}
// Where to run deploy.py from: a deployment's deploy/, or the folder itself
// (a bare machine, or an older layout that kept the script in the project root).
function scriptDir(where) {
  return existsSync(path.join(where, 'deploy', 'deploy.py')) && !existsSync(path.join(where, 'deploy.py')) ? path.join(where, 'deploy') : where;
}
// script: which file to run, for the copies older releases left as update.py.
function run(place, where, {
  args = [],
  env = {},
  stdin,
  script = 'deploy.py'
} = {}) {
  return new Promise(resolve => {
    const child = spawn('python3', [path.join(scriptDir(where), script), ...args], {
      cwd: scriptDir(where),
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
// deploy.py on a pty and types the answers into it.
const PTY_HELPER = `import os, pty, select, subprocess, sys, time

directory, answers = sys.argv[1], sys.argv[2]
master, slave = pty.openpty()
child = subprocess.Popen([sys.executable, 'deploy.py'] + sys.argv[3:], cwd=directory,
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
    const child = spawn('python3', ['-c', PTY_HELPER, scriptDir(where), answers, ...args], {
      cwd: scriptDir(where),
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
child = subprocess.Popen([sys.executable, 'deploy.py'] + args, cwd=directory, stdin=slave, stdout=slave, stderr=slave)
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
    const child = spawn('python3', ['-c', TUI_DRIVER, scriptDir(where), JSON.stringify(steps), ...args], {
      cwd: scriptDir(where),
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
  return JSON.parse(await readFile(path.join(target, 'deploy', 'deploy.config.json'), 'utf8')).source;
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
  const snapshot = path.join(place.base, 'site.old');
  assert.ok(existsSync(snapshot), '必须在同级目录留下 site.old');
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
  const snapshot = path.join(place.base, 'site.old');
  assert.ok(existsSync(path.join(snapshot, '.env')), '.env 需要进快照，否则快照无法独立回滚');
  assert.ok(!existsSync(path.join(snapshot, 'backups')), 'backups 不必进快照，避免快照无限增大');
  assert.ok(!existsSync(path.join(snapshot, '.data')), '本地数据目录不必进快照');
});
test('更新：已有的 .old 改名保留，不会被悄悄删掉', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  const snapshot = path.join(place.base, 'site.old');
  await mkdir(snapshot);
  await writeFile(path.join(snapshot, 'marker.txt'), 'an even older version\n');
  const result = await run(place, target);
  assert.equal(result.code, 0, result.output);
  const siblings = (await readdir(place.base)).filter(name => name.startsWith('site.old'));
  assert.ok(siblings.length >= 2, '旧快照应被改名保留：' + siblings.join(', '));
  const retired = siblings.find(name => name !== 'site.old');
  assert.equal(await readFile(path.join(place.base, retired, 'marker.txt'), 'utf8'), 'an even older version\n');
});
test('更新：跑完把脚本和配置归位到 deploy/：仓库地址保留操作者的，其余设置跟随新版本', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  const result = await run(place, target);
  assert.equal(result.code, 0, result.output);
  const placed = JSON.parse(await readFile(path.join(target, 'deploy', 'deploy.config.json'), 'utf8'));
  assert.ok(placed.source.url.includes('git.example.invalid'), '必须保留操作者填的仓库地址，仓库里的空模板不能盖掉它');
  assert.equal(placed.messages.finished, 'FROM-REPO：更新完成。', '其余设置要跟随新版本，否则会永远停在首次安装时的版本');
  assert.equal(placed.target.directory, 'site', '操作者的目录名要保留');
  assert.ok(existsSync(path.join(target, 'deploy', 'deploy.py')));
  assert.ok(!existsSync(path.join(target, 'deploy.py')), '根目录不该再有脚本');
  // 快照里有旧版本的脚本，但不放带凭据的配置。
  assert.ok(existsSync(path.join(place.base, 'site.old', 'deploy', 'deploy.py')));
  assert.ok(!existsSync(path.join(place.base, 'site.old', 'deploy', 'deploy.config.json')), '带令牌的配置不进快照');
  const mode = (await stat(path.join(target, 'deploy', 'deploy.config.json'))).mode & 0o777;
  assert.equal(mode, 0o600, '配置里可能有凭据，权限必须是 600');
});
test('初次部署：只要脚本和配置两个文件，就能建出部署并启动', async t => {
  const place = await sandbox(t);
  const where = await bareMachine(place);
  const result = await run(place, where);
  assert.equal(result.code, 0, result.output);
  const target = path.join(place.base, 'site');
  assert.ok(existsSync(path.join(target, 'compose.yaml')), '应当建出部署目录');
  assert.ok(existsSync(path.join(target, 'deploy', 'deploy.py')), '脚本应当归位到部署目录的 deploy/');
  // 仓库里自带一份空白的 deploy/deploy.config.json；归位必须带上操作者填的仓库地址，
  // 否则下次运行就丢了仓库地址和凭据。
  const placed = JSON.parse(await readFile(path.join(target, 'deploy', 'deploy.config.json'), 'utf8'));
  assert.ok(placed.source.url.includes('git.example.invalid'), '必须保留操作者填的仓库地址');
  assert.equal((await stat(path.join(target, 'deploy', 'deploy.config.json'))).mode & 0o777, 0o600);
  // 用户要的是「移到」：项目外面那两个文件不再留着。
  assert.ok(!existsSync(path.join(place.base, 'deploy.py')), '外层的 deploy.py 应当移进 deploy/');
  assert.ok(!existsSync(path.join(place.base, 'deploy.config.json')), '外层的配置（可能带令牌）应当移进 deploy/');
  assert.match(result.output, /python3 .*site\/deploy\/deploy\.py/, '要告诉用户以后怎么运行');
  assert.match(result.output, /初次部署/);
  const lines = await calls(place);
  assert.ok(lines.some(line => line.startsWith('git clone')), '必须从仓库拉取源码');
  assert.ok(!lines.some(line => line.includes('pg_dump')), '初次部署没有旧数据库可备份');
  assert.ok(!existsSync(path.join(place.base, 'site.old')), '初次部署不该产生 .old');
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
  assert.ok(!existsSync(path.join(place.base, 'site.old')), '没取到新版本就不该产生快照');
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
  const saved = JSON.parse(await readFile(path.join(target, 'deploy', 'deploy.config.json'), 'utf8'));
  assert.equal(saved.source.url, 'git@gitea.example:team/quizkit.git');
  assert.equal(saved.source.branch, 'main');
  assert.ok(!('token' in saved.source), 'SSH 地址不该存令牌');
  assert.equal((await stat(path.join(target, 'deploy', 'deploy.config.json'))).mode & 0o777, 0o600);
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
  const saved = JSON.parse(await readFile(path.join(target, 'deploy', 'deploy.config.json'), 'utf8'));
  assert.equal(saved.source.url, 'https://gitea.example/team/quizkit.git', '令牌不该写进地址');
  assert.equal(saved.source.token, 'tok_SuperSecret42', '回车应保留原令牌');
  assert.doesNotMatch(result.output, /tok_SuperSecret42/, '确认信息里不该回显令牌');
  const update = await run(place, target);
  assert.equal(update.code, 0, update.output);
  const cloned = (await calls(place)).find(line => line.startsWith('git clone'));
  // 没有 source.username 时令牌当用户名、密码是 x-oauth-basic：只给用户名的地址会让 git 回头再要密码。
  assert.ok(cloned.includes('tok_SuperSecret42:x-oauth-basic@gitea.example'), '克隆时才把令牌注入地址：' + cloned);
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
  const saved = JSON.parse(await readFile(path.join(target, 'deploy', 'deploy.config.json'), 'utf8'));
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
  const file = path.join(target, 'deploy', 'deploy.config.json');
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
  const file = path.join(target, 'deploy', 'deploy.config.json');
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
  const saved = JSON.parse(await readFile(path.join(target, 'deploy', 'deploy.config.json'), 'utf8'));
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
  const saved = JSON.parse(await readFile(path.join(target, 'deploy', 'deploy.config.json'), 'utf8'));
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
  const saved = JSON.parse(await readFile(path.join(target, 'deploy', 'deploy.config.json'), 'utf8'));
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
  const saved = JSON.parse(await readFile(path.join(target, 'deploy', 'deploy.config.json'), 'utf8'));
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
  const saved = JSON.parse(await readFile(path.join(target, 'deploy', 'deploy.config.json'), 'utf8'));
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
  assert.equal((await stat(path.join(target, 'deploy', 'deploy.config.json'))).mode & 0o777, 0o600);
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
  const before = await readFile(path.join(target, 'deploy', 'deploy.config.json'), 'utf8');
  const result = await runTui(place, target, [['Enter 编辑', ESC]]);
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /没有保存仓库配置/);
  assert.equal(await readFile(path.join(target, 'deploy', 'deploy.config.json'), 'utf8'), before);
  assert.deepEqual(await calls(place), []);
});
test('界面：每次启动先显示当前配置并询问，回车按原配置更新', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  const before = await savedSource(target);
  const result = await runTui(place, target, [['是否需要修改仓库配置', ''], ['Esc 退出', '\r']]);
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /git\.example\.invalid\/team\/quizkit\.git/, '询问前要让人看到正在用的仓库');
  assert.match(result.output, /不用，按以上配置更新/);
  // 仓库设置原样保留（说明文字和其余设置跟随新版本，见归位那条测试）。
  const pick = ({
    url,
    branch,
    subdirectory,
    token
  }) => ({
    url,
    branch,
    subdirectory,
    token
  });
  assert.deepEqual(pick(await savedSource(target)), pick(before));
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
  assert.ok(cloned.includes('tok_TUI_SECRET:x-oauth-basic@gitea.example'), cloned);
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
  await writeFile(path.join(target, 'deploy', 'deploy.config.json'), await config(place, {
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
  const FINAL = ['complete', 'deployed', 'rolled_back', 'prepared', 'failed_before_stop', 'awaiting_review'];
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
  assert.ok(!existsSync(path.join(place.base, 'site.old')), '备份失败发生在快照之前');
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
  assert.ok(!existsSync(path.join(place.base, 'site.old')), 'dry-run 不该产生快照');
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

// ---- 从旧布局迁到 deploy/ ----

const SCRIPT = path.join(REPO, 'deploy', 'deploy.py');
const BLANK_CONFIG = path.join(REPO, 'deploy', 'deploy.config.json');

// 服务器上真实存在过的旧脚本，取自本仓库的历史。没有历史的副本（发布包里的 tests/）跳过这几条。
function fromHistory(spec) {
  try {
    return execFileSync('git', ['show', spec], {
      cwd: REPO,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
  } catch {
    return null;
  }
}
const V43_SCRIPT = fromHistory('b7d0c6c:update.py');
const V43_CONFIG = fromHistory('b7d0c6c:update.config.json');
const V44_SCRIPT = fromHistory('91055d6:deploy/update.py');
const V44_CONFIG = fromHistory('91055d6:deploy/update.config.json');
const NO_HISTORY = '没有 git 历史，取不到旧版本的脚本';

// V4.3 及以前：脚本和配置在项目根目录，start.sh、enable-https.sh 等也在根目录。
async function legacyDeployment(place, {
  env = 'POSTGRES_PASSWORD=keep-me\n',
  name = 'site'
} = {}) {
  const target = path.join(place.base, name);
  await mkdir(path.join(target, 'server'), {
    recursive: true
  });
  await writeFile(path.join(target, 'compose.yaml'), 'services: {}\n# old\n');
  await writeFile(path.join(target, 'server', 'app.mjs'), '// old version\n');
  await writeFile(path.join(target, '.env'), env);
  for (const file of ['start.sh', 'start.ps1', 'enable-https.sh', 'compose.https.yaml', 'Caddyfile', 'update.sh', 'update.ps1']) {
    await writeFile(path.join(target, file), `# old root ${file}\n`);
  }
  return target;
}
// 旧版本写下的配置：没有 toolsDirectory、relocate，protect 只护着根目录那份。
async function legacyConfig(place) {
  const value = JSON.parse(await config(place));
  delete value.relocate;
  value.target = {
    directory: 'site'
  };
  value.protect = ['update.config.json'];
  value.firstDeploy = {
    command: ['sh', './start.sh']
  };
  return JSON.stringify(value, null, 2);
}
// 旧布局的根目录：旧名字的脚本（本脚本的副本，带签名）和配置，再放进新的 deploy.py。
async function legacyRoot(place, options) {
  const target = await legacyDeployment(place, options);
  await copyFile(SCRIPT, path.join(target, 'update.py'));
  await writeFile(path.join(target, 'update.config.json'), await legacyConfig(place));
  await copyFile(SCRIPT, path.join(target, 'deploy.py'));
  return target;
}
test('迁移：旧布局（脚本在项目根目录）放进新的 deploy.py 跑一次，全部归到 deploy/，根目录旧副本清掉', async t => {
  const place = await sandbox(t);
  const target = await legacyRoot(place);
  const result = await run(place, target);
  assert.equal(result.code, 0, result.output);
  const placed = JSON.parse(await readFile(path.join(target, 'deploy', 'deploy.config.json'), 'utf8'));
  assert.ok(placed.source.url.includes('git.example.invalid'));
  assert.ok(placed.relocate, '新版本的设置（包括 relocate）要进到部署里的配置');
  assert.equal((await stat(path.join(target, 'deploy', 'deploy.config.json'))).mode & 0o777, 0o600);
  for (const name of ['deploy.py', 'update.py', 'update.config.json', 'start.sh', 'start.ps1', 'enable-https.sh', 'compose.https.yaml', 'Caddyfile', 'update.sh', 'update.ps1']) {
    assert.ok(!existsSync(path.join(target, name)), `根目录的 ${name} 应当清掉`);
  }
  for (const name of ['deploy.py', 'deploy.config.json', 'start.sh', 'enable-https.sh', 'compose.https.yaml', 'Caddyfile']) {
    assert.ok(existsSync(path.join(target, 'deploy', name)), `deploy/${name} 应当在`);
  }
  for (const name of ['update.py', 'update.config.json']) {
    assert.ok(!existsSync(path.join(target, 'deploy', name)), `deploy/ 里不该有改名前的 ${name}`);
  }
  // 被清掉的旧文件都还在快照里，回滚和找回都靠它；带令牌的配置除外。
  assert.ok(existsSync(path.join(place.base, 'site.old', 'start.sh')));
  assert.ok(existsSync(path.join(place.base, 'site.old', 'update.py')));
  assert.ok(!existsSync(path.join(place.base, 'site.old', 'update.config.json')));
  assert.equal(await readFile(path.join(target, '.env'), 'utf8'), 'POSTGRES_PASSWORD=keep-me\n');
  assert.match(result.output, /已删除留在旧位置的副本/);
});
test('迁移：服务器现在的样子——旧脚本已把新版本合并进来，deploy/ 里只有空白模板；运行 deploy/deploy.py 沿用旧配置并收拾干净', async t => {
  const place = await sandbox(t);
  const target = await legacyDeployment(place);
  // 旧脚本放在根目录和外层的两份，配置里有令牌。
  const legacy = JSON.parse(await legacyConfig(place));
  legacy.source.token = 'ghp_legacyTOKEN1234567890';
  for (const where of [target, place.base]) {
    await copyFile(SCRIPT, path.join(where, 'update.py'));
    await writeFile(path.join(where, 'update.config.json'), JSON.stringify(legacy, null, 2));
  }
  // 合并进来的新版本：deploy/ 里是脚本和仓库自带的空白模板。
  await mkdir(path.join(target, 'deploy'));
  await copyFile(SCRIPT, path.join(target, 'deploy', 'deploy.py'));
  await copyFile(BLANK_CONFIG, path.join(target, 'deploy', 'deploy.config.json'));
  const result = await run(place, path.join(target, 'deploy'));
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /沿用 .*update\.config\.json 里的仓库配置/);
  assert.doesNotMatch(result.output, /设置代码仓库/, '不该再问一遍仓库地址');
  assert.doesNotMatch(result.output, /ghp_legacyTOKEN/);
  const placed = JSON.parse(await readFile(path.join(target, 'deploy', 'deploy.config.json'), 'utf8'));
  assert.equal(placed.source.token, 'ghp_legacyTOKEN1234567890', '令牌要跟着搬进 deploy/');
  assert.ok((await calls(place)).some(line => line.startsWith('git clone') && line.includes('git.example.invalid/team/quizkit.git')), '克隆用的是沿用来的仓库');
  for (const where of [target, place.base]) {
    assert.ok(!existsSync(path.join(where, 'update.py')), `${where} 的 update.py 应当移走`);
    assert.ok(!existsSync(path.join(where, 'update.config.json')), `${where} 的配置应当移走`);
  }
  assert.ok(!existsSync(path.join(target, 'start.sh')));
});
test('迁移：项目外面属于别的部署的脚本和配置（新旧两种名字）都不动', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  const other = JSON.parse(await config(place));
  other.target = {
    directory: 'another-project'
  };
  for (const [script, file] of [['deploy.py', 'deploy.config.json'], ['update.py', 'update.config.json']]) {
    await copyFile(SCRIPT, path.join(place.base, script));
    await writeFile(path.join(place.base, file), JSON.stringify(other, null, 2));
  }
  const result = await run(place, target);
  assert.equal(result.code, 0, result.output);
  for (const name of ['deploy.py', 'deploy.config.json', 'update.py', 'update.config.json']) {
    assert.ok(existsSync(path.join(place.base, name)), `别的部署的 ${name} 不能删`);
  }
});
test('迁移：更新失败时什么都不清理，外层和根目录的旧副本都还在', async t => {
  const place = await sandbox(t);
  const target = await legacyRoot(place);
  const result = await run(place, target, {
    env: {
      FAKE_FAIL: 'build web'
    }
  });
  assert.equal(result.code, 1);
  for (const name of ['deploy.py', 'update.py', 'update.config.json', 'start.sh', 'enable-https.sh', 'update.sh']) {
    assert.ok(existsSync(path.join(target, name)), `失败后 ${name} 必须还在`);
  }
});
test('迁移：.env 还引用根目录的 compose.https.yaml（V4.3 启用过 HTTPS）时，根目录的项目文件一个都不删', async t => {
  const place = await sandbox(t);
  const target = await legacyRoot(place, {
    env: 'POSTGRES_PASSWORD=keep-me\nCOMPOSE_FILE=compose.yaml:compose.https.yaml\n'
  });
  const result = await run(place, target);
  assert.equal(result.code, 0, result.output);
  for (const name of ['compose.https.yaml', 'Caddyfile', 'start.sh']) {
    assert.ok(existsSync(path.join(target, name)), `${name} 仍被引用的部署里要保留`);
  }
  // 早已不用的旧脚本和 HTTPS 无关，照常清掉。
  assert.ok(!existsSync(path.join(target, 'update.sh')));
  assert.match(result.output, /\.env 仍引用根目录的/);
  // 脚本和配置本身照样归位。
  assert.ok(!existsSync(path.join(target, 'update.py')));
  assert.ok(!existsSync(path.join(target, 'deploy.py')));
  assert.ok(existsSync(path.join(target, 'deploy', 'deploy.config.json')));
  // 改用新路径之后（deploy/compose.https.yaml 不算引用根目录那份），下次更新就会清掉。
  await writeFile(path.join(target, '.env'), 'POSTGRES_PASSWORD=keep-me\nCOMPOSE_FILE=compose.yaml:deploy/compose.https.yaml\n');
  const again = await run(place, target);
  assert.equal(again.code, 0, again.output);
  assert.ok(!existsSync(path.join(target, 'compose.https.yaml')));
  assert.ok(!existsSync(path.join(target, 'Caddyfile')));
});
test('迁移：--dry-run 不搬也不删任何文件', async t => {
  const place = await sandbox(t);
  const target = await legacyRoot(place);
  const result = await run(place, target, {
    args: ['--dry-run']
  });
  assert.equal(result.code, 0, result.output);
  for (const name of ['deploy.py', 'update.py', 'update.config.json', 'start.sh', 'update.sh']) {
    assert.ok(existsSync(path.join(target, name)));
  }
  assert.ok(!existsSync(path.join(target, 'deploy')));
});
test('迁移：手动合并了覆盖更新包（deploy/ 里只有 deploy.py、没有配置），沿用根目录的旧配置照常更新', async t => {
  const place = await sandbox(t);
  const target = await legacyDeployment(place);
  const legacy = JSON.parse(await legacyConfig(place));
  legacy.source.comment = 'OLD COMMENT: run python3 update.py --configure';
  await writeFile(path.join(target, 'update.config.json'), JSON.stringify(legacy, null, 2));
  await copyFile(SCRIPT, path.join(target, 'update.py'));
  await mkdir(path.join(target, 'deploy'));
  await copyFile(SCRIPT, path.join(target, 'deploy', 'deploy.py'));
  const result = await run(place, path.join(target, 'deploy'), {
    args: ['--yes']
  });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /沿用 .*site\/update\.config\.json 里的配置/);
  const placed = JSON.parse(await readFile(path.join(target, 'deploy', 'deploy.config.json'), 'utf8'));
  assert.ok(placed.source.url.includes('git.example.invalid'));
  assert.notEqual(placed.source.comment, legacy.source.comment, '说明文字跟随新版本，不能还指着旧路径');
  assert.ok(!existsSync(path.join(target, 'update.config.json')));
  assert.ok(!existsSync(path.join(target, 'update.py')));
});
test('迁移：deploy/ 里没有配置、别处也找不到时，说清楚要把配置放在哪', async t => {
  const place = await sandbox(t);
  const target = await legacyDeployment(place);
  await mkdir(path.join(target, 'deploy'));
  await copyFile(SCRIPT, path.join(target, 'deploy', 'deploy.py'));
  const result = await run(place, path.join(target, 'deploy'));
  assert.equal(result.code, 1);
  assert.match(result.output, /未找到配置文件 .*deploy\/deploy\.config\.json/);
  assert.deepEqual(await calls(place), []);
});
test('迁移：旧配置读不了（上次用 sudo 运行留下的 600 root 文件）时，提示用 sudo，而不是报 Python 异常', {
  skip: process.getuid?.() === 0 ? 'root 读得了任何文件' : false
}, async t => {
  const place = await sandbox(t);
  const target = await legacyDeployment(place);
  await writeFile(path.join(target, 'update.config.json'), await legacyConfig(place));
  await chmod(path.join(target, 'update.config.json'), 0o000);
  t.after(() => chmod(path.join(target, 'update.config.json'), 0o600).catch(() => {}));
  await mkdir(path.join(target, 'deploy'));
  await copyFile(SCRIPT, path.join(target, 'deploy', 'deploy.py'));
  await copyFile(BLANK_CONFIG, path.join(target, 'deploy', 'deploy.config.json'));
  const result = await run(place, path.join(target, 'deploy'));
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /权限不足.*sudo/);
  assert.doesNotMatch(result.output, /Traceback/);
});
test('迁移：.env 里只是注释提到 enable-https.sh（照 V4.3 的 .env.example 抄的）不算引用，根目录旧文件照常清掉', async t => {
  const place = await sandbox(t);
  const target = await legacyRoot(place, {
    env: 'POSTGRES_PASSWORD=keep-me\n# Behind your own reverse proxy also set TRUST_PROXY=1 and BIND_ADDRESS=127.0.0.1.\n# (sh enable-https.sh sets all of this up by itself.)\n# COMPOSE_FILE=compose.yaml:compose.https.yaml\n'
  });
  const result = await run(place, target);
  assert.equal(result.code, 0, result.output);
  assert.doesNotMatch(result.output, /仍引用/);
  for (const name of ['enable-https.sh', 'start.sh', 'update.sh']) assert.ok(!existsSync(path.join(target, name)), name);
});
test('初次部署：新的 deploy.py 放在旧名字的配置（V4.3 的 update.config.json，firstDeploy 写的是 ./start.sh）旁边，按新版本的 ./deploy/start.sh 部署，最后只剩 deploy/ 里的两个文件', async t => {
  const place = await sandbox(t);
  await copyFile(SCRIPT, path.join(place.base, 'deploy.py'));
  const legacy = JSON.parse(await legacyConfig(place));
  legacy.source.token = 'tok_BESIDE_SECRET';
  await writeFile(path.join(place.base, 'update.config.json'), JSON.stringify(legacy, null, 2));
  const result = await run(place, place.base);
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /沿用 .*update\.config\.json 里的配置/);
  assert.doesNotMatch(result.output, /设置代码仓库/);
  assert.doesNotMatch(result.output, /tok_BESIDE_SECRET/);
  assert.match(result.output, /started/, '应当执行了 deploy/start.sh');
  assert.ok((await calls(place)).includes('start.sh'));
  const deploy = path.join(place.base, 'site', 'deploy');
  const placed = JSON.parse(await readFile(path.join(deploy, 'deploy.config.json'), 'utf8'));
  assert.equal(placed.source.token, 'tok_BESIDE_SECRET');
  assert.deepEqual(placed.firstDeploy.command, ['sh', './deploy/start.sh'], '其余设置跟随新版本');
  assert.equal((await stat(path.join(deploy, 'deploy.config.json'))).mode & 0o777, 0o600);
  assert.ok(existsSync(path.join(deploy, 'deploy.py')));
  for (const name of ['deploy.py', 'deploy.config.json', 'update.py', 'update.config.json']) {
    assert.ok(!existsSync(path.join(place.base, name)), `外层的 ${name} 应当清掉`);
  }
  for (const name of ['update.py', 'update.config.json']) {
    assert.ok(!existsSync(path.join(deploy, name)), `deploy/ 里不该有 ${name}`);
    assert.ok(!existsSync(path.join(place.base, 'site', name)), `项目根目录不该有 ${name}`);
  }
  assert.match(result.output, /python3 .*site\/deploy\/deploy\.py/);
});
test('备份目录和旧快照的名字已被占用（同一秒内连着更新）时换个名字，不会报错', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  // 先占住接下来 20 秒的名字，让这次运行一定撞上。
  const pad = n => String(n).padStart(2, '0');
  const taken = [];
  for (let i = 0; i < 20; i++) {
    const d = new Date(Date.now() + i * 1000);
    const name = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    taken.push(name);
    await mkdir(path.join(target, 'backups', `update-${name}`));
    await mkdir(path.join(place.base, `site.old.${name}`));
  }
  await mkdir(path.join(place.base, 'site.old'));
  const result = await run(place, target);
  assert.equal(result.code, 0, result.output);
  assert.doesNotMatch(result.output, /Traceback/);
  const backups = (await readdir(path.join(target, 'backups'))).filter(name => /^update-.*-2$/.test(name));
  assert.equal(backups.length, 1, '应当另起一个带 -2 的备份目录');
  for (const name of taken) assert.ok(existsSync(path.join(target, 'backups', `update-${name}`)), '已有的备份目录不能被动');
});
test('部署里的配置固定不进快照，哪怕配置的 protect 列表里没写它（带令牌）', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place, {
    protect: []
  });
  const result = await run(place, target);
  assert.equal(result.code, 0, result.output);
  assert.ok(!existsSync(path.join(place.base, 'site.old', 'deploy', 'deploy.config.json')));
  assert.ok(JSON.parse(await readFile(path.join(target, 'deploy', 'deploy.config.json'), 'utf8')).source.url.includes('git.example.invalid'));
});
test('--dry-run：已在 deploy/ 里的部署，项目外的旧副本（新旧两种名字）也不删', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  for (const [script, file] of [['deploy.py', 'deploy.config.json'], ['update.py', 'update.config.json']]) {
    await copyFile(SCRIPT, path.join(place.base, script));
    await writeFile(path.join(place.base, file), await config(place));
  }
  const result = await run(place, target, {
    args: ['--dry-run']
  });
  assert.equal(result.code, 0, result.output);
  for (const name of ['deploy.py', 'deploy.config.json', 'update.py', 'update.config.json']) {
    assert.ok(existsSync(path.join(place.base, name)), name);
  }
});
test('迁移：不是本工具的脚本（没有本脚本的签名）不删，哪怕旁边的配置属于这个项目', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  for (const [script, file] of [['deploy.py', 'deploy.config.json'], ['update.py', 'update.config.json']]) {
    await writeFile(path.join(place.base, script), '# the operator\'s own helper, not ours\nprint("hi")\n');
    await writeFile(path.join(place.base, file), await config(place));
  }
  const result = await run(place, target);
  assert.equal(result.code, 0, result.output);
  for (const name of ['deploy.py', 'update.py']) assert.ok(existsSync(path.join(place.base, name)), `别人的 ${name} 不能删`);
  for (const name of ['deploy.config.json', 'update.config.json']) assert.ok(!existsSync(path.join(place.base, name)), `属于这个项目的 ${name} 照常移走`);
});

// ---- 改名为 deploy.py 之前的部署 ----

test('V4.4 → 新脚本：deploy/ 里只放进 deploy.py，就沿用旁边的 update.config.json（带令牌），成功后旧名字的两个文件删掉', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place, {
    source: {
      url: 'https://gitea.example/team/quizkit.git',
      branch: 'master',
      token: 'tok_V44_SECRET'
    }
  });
  const deploy = path.join(target, 'deploy');
  await rename(path.join(deploy, 'deploy.py'), path.join(deploy, 'update.py'));
  await rename(path.join(deploy, 'deploy.config.json'), path.join(deploy, 'update.config.json'));
  await copyFile(SCRIPT, path.join(deploy, 'deploy.py'));
  const result = await run(place, target);
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /沿用 .*deploy\/update\.config\.json 里的配置/);
  assert.doesNotMatch(result.output, /设置代码仓库/);
  assert.doesNotMatch(result.output, /tok_V44_SECRET/);
  const cloned = (await calls(place)).find(line => line.startsWith('git clone'));
  assert.ok(cloned.includes('tok_V44_SECRET:x-oauth-basic@gitea.example'), cloned);
  const placed = JSON.parse(await readFile(path.join(deploy, 'deploy.config.json'), 'utf8'));
  assert.equal(placed.source.token, 'tok_V44_SECRET');
  assert.equal((await stat(path.join(deploy, 'deploy.config.json'))).mode & 0o777, 0o600);
  assert.ok(!existsSync(path.join(deploy, 'update.py')));
  assert.ok(!existsSync(path.join(deploy, 'update.config.json')));
  assert.ok(!existsSync(path.join(place.base, 'site.old', 'deploy', 'update.config.json')), '带令牌的旧配置不进快照');
});
test('V4.4 → 新脚本：先用 V4.4 的 deploy/update.py 更新（把 deploy.py 和空白 deploy.config.json 合并进来），再运行 deploy/deploy.py', {
  skip: V44_SCRIPT && V44_CONFIG ? false : NO_HISTORY
}, async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  const deploy = path.join(target, 'deploy');
  await rm(path.join(deploy, 'deploy.py'));
  await rm(path.join(deploy, 'deploy.config.json'));
  await writeFile(path.join(deploy, 'update.py'), V44_SCRIPT);
  const v44 = JSON.parse(V44_CONFIG);
  v44.source = {
    ...v44.source,
    url: 'https://gitea.example/team/quizkit.git',
    token: 'tok_V44_MERGED'
  };
  v44.target = {
    ...v44.target,
    directory: 'site'
  };
  await writeFile(path.join(deploy, 'update.config.json'), JSON.stringify(v44, null, 2));
  await chmod(path.join(deploy, 'update.config.json'), 0o600);
  const old = await run(place, deploy, {
    script: 'update.py'
  });
  assert.equal(old.code, 0, old.output);
  assert.doesNotMatch(old.output, /tok_V44_MERGED/);
  // 旧脚本只护着 deploy/update.config.json：新版本的脚本和空白配置都合并了进来。
  assert.ok(existsSync(path.join(deploy, 'deploy.py')));
  assert.equal(JSON.parse(await readFile(path.join(deploy, 'deploy.config.json'), 'utf8')).source.url, '');
  const result = await run(place, target, {
    args: ['--yes']
  });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /沿用 .*deploy\/update\.config\.json 里的仓库配置/);
  assert.doesNotMatch(result.output, /设置代码仓库/);
  assert.doesNotMatch(result.output, /tok_V44_MERGED/);
  const clones = (await calls(place)).filter(line => line.startsWith('git clone'));
  assert.equal(clones.length, 2);
  assert.ok(clones[1].includes('tok_V44_MERGED:x-oauth-basic@gitea.example'), clones[1]);
  const placed = JSON.parse(await readFile(path.join(deploy, 'deploy.config.json'), 'utf8'));
  assert.equal(placed.source.token, 'tok_V44_MERGED');
  assert.equal((await stat(path.join(deploy, 'deploy.config.json'))).mode & 0o777, 0o600);
  assert.ok(!existsSync(path.join(deploy, 'update.py')));
  assert.ok(!existsSync(path.join(deploy, 'update.config.json')));
});
test('服务器上的真实情况（V4.3）：~/update.py 先把新版本合并进 ~/QuizKit，再运行 QuizKit/deploy/deploy.py --yes', {
  skip: V43_SCRIPT && V43_CONFIG ? false : NO_HISTORY
}, async t => {
  const place = await sandbox(t);
  const home = place.base;
  const project = await legacyDeployment(place, {
    name: 'QuizKit'
  });
  const v43 = JSON.parse(V43_CONFIG);
  v43.source = {
    ...v43.source,
    url: 'https://github.com/team/quizkit.git',
    token: 'ghp_ServerTOKEN0123456789'
  };
  const filled = JSON.stringify(v43, null, 2);
  // 上一次 V4.3 更新把脚本和配置也放进了项目根目录。
  for (const where of [home, project]) {
    await writeFile(path.join(where, 'update.py'), V43_SCRIPT);
    await writeFile(path.join(where, 'update.config.json'), filled);
    await chmod(path.join(where, 'update.config.json'), 0o600);
  }
  // 更早的快照，两步都不能碰它。
  const earlier = path.join(home, 'QuizKit.old.20250101-000000');
  await mkdir(earlier);
  await writeFile(path.join(earlier, 'marker.txt'), 'an even older version\n');

  // 第一步：用户照旧运行 ~/update.py。
  const old = await run(place, home, {
    script: 'update.py'
  });
  assert.equal(old.code, 0, old.output);
  assert.doesNotMatch(old.output, /ghp_ServerTOKEN/);
  assert.ok(existsSync(path.join(project, 'deploy', 'deploy.py')), '旧脚本合并进来的新版本里有 deploy/deploy.py');
  assert.equal(JSON.parse(await readFile(path.join(project, 'deploy', 'deploy.config.json'), 'utf8')).source.url, '', '合并进来的是空白模板');

  // 第二步：按说明运行新脚本。
  const result = await run(place, path.join(project, 'deploy'), {
    args: ['--yes']
  });
  assert.equal(result.code, 0, result.output);
  assert.doesNotMatch(result.output, /设置代码仓库/, '不该再问仓库地址');
  assert.doesNotMatch(result.output, /ghp_ServerTOKEN/, '令牌不得出现在输出里');
  assert.match(result.output, /沿用 .*update\.config\.json 里的仓库配置/);
  const clones = (await calls(place)).filter(line => line.startsWith('git clone'));
  assert.equal(clones.length, 2);
  assert.ok(clones[1].includes('ghp_ServerTOKEN0123456789:x-oauth-basic@github.com'), '克隆用的是搬过来的令牌');
  const placed = JSON.parse(await readFile(path.join(project, 'deploy', 'deploy.config.json'), 'utf8'));
  assert.equal(placed.source.url, 'https://github.com/team/quizkit.git');
  assert.equal(placed.source.token, 'ghp_ServerTOKEN0123456789');
  assert.equal(placed.target.directory, 'QuizKit');
  assert.ok(placed.relocate, '其余设置跟随新版本');
  assert.equal((await stat(path.join(project, 'deploy', 'deploy.config.json'))).mode & 0o777, 0o600);
  assert.equal((await journal(place)).state, 'complete');
  for (const where of [home, project]) {
    for (const name of ['update.py', 'update.config.json', 'deploy.py', 'deploy.config.json']) {
      assert.ok(!existsSync(path.join(where, name)), `${path.relative(place.base, where) || '~'}/${name} 应当清掉`);
    }
  }
  for (const name of ['start.sh', 'start.ps1', 'enable-https.sh', 'compose.https.yaml', 'Caddyfile', 'update.sh', 'update.ps1']) {
    assert.ok(!existsSync(path.join(project, name)), `根目录的 ${name} 应当清掉`);
  }
  assert.deepEqual((await readdir(path.join(project, 'deploy'))).filter(name => /\.(py|json)$/.test(name)).sort(), ['deploy.config.json', 'deploy.py']);
  assert.equal(await readFile(path.join(project, '.env'), 'utf8'), 'POSTGRES_PASSWORD=keep-me\n');
  // 快照：更早的那份原样保留，第一步留下的那份改名保留，带令牌的配置不进第二步的快照。
  assert.deepEqual(await readdir(earlier), ['marker.txt']);
  assert.equal(await readFile(path.join(earlier, 'marker.txt'), 'utf8'), 'an even older version\n');
  const snapshots = (await readdir(home)).filter(name => name.startsWith('QuizKit.old'));
  assert.equal(snapshots.length, 3, snapshots.join(', '));
  const first = snapshots.find(name => name !== 'QuizKit.old' && name !== path.basename(earlier));
  assert.equal(await readFile(path.join(home, first, 'server', 'app.mjs'), 'utf8'), '// old version\n');
  assert.ok(existsSync(path.join(home, 'QuizKit.old', 'update.py')));
  assert.ok(!existsSync(path.join(home, 'QuizKit.old', 'update.config.json')), '带令牌的配置不进快照');
});
test('source.username：克隆地址用「用户名:令牌」，令牌（含转义后的形式）从不出现在输出里', async t => {
  const place = await sandbox(t);
  const source = {
    url: 'https://gitea.example/team/quizkit.git',
    branch: 'master',
    username: 'deploy-bot',
    token: 'tok/User+Secret'
  };
  const target = await existingDeployment(place, {
    source
  });
  const result = await run(place, target);
  assert.equal(result.code, 0, result.output);
  const cloned = (await calls(place)).find(line => line.startsWith('git clone'));
  assert.ok(cloned.includes('https://deploy-bot:tok%2FUser%2BSecret@gitea.example/team/quizkit.git'), cloned);
  assert.doesNotMatch(result.output, /tok\/User\+Secret|tok%2FUser%2BSecret/);
  assert.doesNotMatch(result.output, /deploy-bot/, '地址里的凭据整段遮掉');
  assert.equal((await savedSource(target)).username, 'deploy-bot', '用户名跟着 source 一起保留');

  // git 把带凭据的地址回显进报错时也一样。
  const failed = await run(place, target, {
    env: {
      FAKE_FAIL: 'clone'
    }
  });
  assert.equal(failed.code, 1);
  assert.match(failed.output, /could not read from/);
  assert.doesNotMatch(failed.output, /tok\/User\+Secret|tok%2FUser%2BSecret/);
});
test('初次部署中途失败（deploy/start.sh 出错、什么都没在运行）：再运行同一个 deploy.py 用已有文件继续，不重新拉代码', async t => {
  const place = await sandbox(t);
  const where = await bareMachine(place);
  const flag = path.join(place.base, 'services-running');
  const failed = await run(place, where, {
    env: {
      FAKE_START_FAIL: '1',
      FAKE_RUNNING_FLAG: flag
    }
  });
  assert.equal(failed.code, 1, failed.output);
  const target = path.join(place.base, 'site');
  assert.ok(existsSync(path.join(target, 'compose.yaml')), '拉下来的文件留在原地');
  assert.ok(existsSync(path.join(place.base, 'deploy.py')), '没成功就不清理外层的两个文件');
  assert.ok(existsSync(path.join(place.base, 'deploy.config.json')));
  const resumed = await run(place, where, {
    env: {
      FAKE_RUNNING_FLAG: flag
    }
  });
  assert.equal(resumed.code, 0, resumed.output);
  assert.match(resumed.output, /继续上次未完成的初次部署/);
  const lines = await calls(place);
  assert.equal(lines.filter(line => line.startsWith('git clone')).length, 1, '继续时不重新拉代码');
  assert.equal(lines.filter(line => line === 'start.sh').length, 2);
  assert.ok(!lines.some(line => line.includes('pg_dump')), '还没有数据可备份');
  assert.ok(!existsSync(path.join(place.base, 'site.old')), '不是更新，不产生快照');
  assert.equal((await journal(place)).state, 'deployed');
  assert.ok(!existsSync(path.join(place.base, 'deploy.py')));
  assert.ok(!existsSync(path.join(place.base, 'deploy.config.json')));
  assert.ok((await savedSource(target)).url.includes('git.example.invalid'));
});
test('服务正在运行的已有部署照常更新，不会被当成没做完的初次部署', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  const result = await run(place, target);
  assert.equal(result.code, 0, result.output);
  assert.doesNotMatch(result.output, /未完成的初次部署|没有任何服务在运行/);
  const lines = await calls(place);
  assert.ok(lines.includes('docker compose ps -q'), '应当先看一眼项目里有没有容器在运行');
  assert.ok(lines.some(line => line.startsWith('git clone')));
  assert.ok(!lines.includes('start.sh'), '已有部署不该再执行初次部署命令');
  assert.equal((await journal(place)).state, 'complete');
});
test('服务都停着的已有部署（docker compose stop，或少了 --project）不会被当成初次部署去执行 start.sh', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  // 上一次是正常更新完成的；现在项目里一个容器都没在运行。
  const first = await run(place, target);
  assert.equal(first.code, 0, first.output);
  const result = await run(place, target, {
    env: {
      FAKE_RUNNING_FLAG: path.join(place.base, 'never-created')
    }
  });
  assert.equal(result.code, 1, result.output);
  assert.doesNotMatch(result.output, /继续上次未完成的初次部署/);
  assert.match(result.output, /没有任何服务在运行/, '要说明现状和怎么启动，而不是自作主张');
  const lines = await calls(place);
  assert.ok(!lines.includes('start.sh'), '不能执行初次部署命令：项目名不对时它会建出一个空数据库');
  assert.ok(!lines.some(line => / up /.test(line) && line.includes('db')));
});
test('仓库换到另一台主机或改成 SSH 地址时，用户名和令牌一起丢掉', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place, {
    source: {
      url: 'https://gitea.company.example/team/quizkit.git',
      branch: 'master',
      username: 'deploy-bot',
      token: 'tok_GITEA_SECRET'
    }
  });
  const moved = await run(place, target, {
    args: ['--configure'],
    stdin: 'https://gitea.other.example/team/quizkit.git\n\ntok_NEW\n'
  });
  assert.equal(moved.code, 0, moved.output);
  let saved = await savedSource(target);
  assert.equal(saved.token, 'tok_NEW');
  assert.ok(!('username' in saved), '旧主机的用户名不能和新主机的令牌配在一起');
  await writeFile(path.join(target, 'deploy', 'deploy.config.json'), await config(place, {
    source: {
      url: 'https://gitea.company.example/team/quizkit.git',
      branch: 'master',
      username: 'deploy-bot',
      token: 'tok_GITEA_SECRET'
    }
  }));
  const ssh = await run(place, target, {
    args: ['--configure'],
    stdin: 'git@gitea.company.example:team/quizkit.git\n\n'
  });
  assert.equal(ssh.code, 0, ssh.output);
  saved = await savedSource(target);
  assert.ok(!('username' in saved) && !('token' in saved), 'SSH 地址不需要用户名和令牌');
  // 同一台主机上换仓库：用户名和令牌都保留。
  await writeFile(path.join(target, 'deploy', 'deploy.config.json'), await config(place, {
    source: {
      url: 'https://gitea.company.example/team/quizkit.git',
      branch: 'master',
      username: 'deploy-bot',
      token: 'tok_GITEA_SECRET'
    }
  }));
  const same = await run(place, target, {
    args: ['--configure'],
    stdin: 'https://gitea.company.example/team/other.git\n\n\n'
  });
  assert.equal(same.code, 0, same.output);
  saved = await savedSource(target);
  assert.equal(saved.username, 'deploy-bot');
  assert.equal(saved.token, 'tok_GITEA_SECRET');
});
test('初次部署没做完时换成 sudo 重跑（运行记录在另一个 HOME 下）：靠部署目录里的标记照样接着部署', async t => {
  const place = await sandbox(t);
  const where = await bareMachine(place);
  const flag = path.join(place.base, 'services-running');
  const failed = await run(place, where, {
    env: {
      FAKE_START_FAIL: '1',
      FAKE_RUNNING_FLAG: flag
    }
  });
  assert.equal(failed.code, 1, failed.output);
  const marker = path.join(place.base, 'site', 'deploy', '.first-deploy-pending');
  assert.ok(existsSync(marker), '初次部署没做完时要留下标记');
  // sudo 时 HOME=/root：运行记录换了地方，读不到上一次的 deploying。
  const resumed = await run(place, where, {
    env: {
      FAKE_RUNNING_FLAG: flag,
      XDG_STATE_HOME: path.join(place.base, 'state-as-root')
    }
  });
  assert.equal(resumed.code, 0, resumed.output);
  assert.match(resumed.output, /继续上次未完成的初次部署/);
  assert.equal((await calls(place)).filter(line => line.startsWith('git clone')).length, 1, '不重新拉代码');
  assert.ok(!existsSync(marker), '部署完成后标记删掉');
});
test('初次部署没做完、这次又连不上 docker：说清楚原因，不改走更新、不覆盖记录，下次照样能接着部署', async t => {
  const place = await sandbox(t);
  const where = await bareMachine(place);
  const flag = path.join(place.base, 'services-running');
  assert.equal((await run(place, where, {
    env: {
      FAKE_START_FAIL: '1',
      FAKE_RUNNING_FLAG: flag
    }
  })).code, 1);
  const broken = await run(place, where, {
    env: {
      FAKE_RUNNING_FLAG: flag,
      FAKE_FAIL: 'ps -q'
    }
  });
  assert.equal(broken.code, 1, broken.output);
  assert.match(broken.output, /初次部署还没做完，但无法确认服务状态/);
  assert.doesNotMatch(broken.output, /未找到原 \.env/, '不能掉进更新流程报一个误导人的错');
  assert.equal((await calls(place)).filter(line => line.startsWith('git clone')).length, 1);
  const resumed = await run(place, where, {
    env: {
      FAKE_RUNNING_FLAG: flag
    }
  });
  assert.equal(resumed.code, 0, resumed.output);
  assert.match(resumed.output, /继续上次未完成的初次部署/);
  assert.equal((await journal(place)).state, 'deployed');
});
test('正常更新成功后不会留下初次部署的标记', async t => {
  const place = await sandbox(t);
  const target = await existingDeployment(place);
  await writeFile(path.join(target, 'deploy', '.first-deploy-pending'), 'stale\n');
  const result = await run(place, target);
  assert.equal(result.code, 0, result.output);
  assert.ok(!existsSync(path.join(target, 'deploy', '.first-deploy-pending')), '服务在运行、更新成功，说明初次部署早就完成了');
});
test('另一个 HOME 下留着过时的「初次部署没做完」记录：部署早已完成、服务停着时，从项目里运行也不会再跑 start.sh', async t => {
  const place = await sandbox(t);
  const where = await bareMachine(place);
  const flag = path.join(place.base, 'services-running');
  const asUser = path.join(place.base, 'state-user');
  // 第一次以用户身份运行，start.sh 失败：用户的运行记录停在 deploying。
  assert.equal((await run(place, where, {
    env: {
      FAKE_START_FAIL: '1',
      FAKE_RUNNING_FLAG: flag,
      XDG_STATE_HOME: asUser
    }
  })).code, 1);
  // 用 sudo（另一个 HOME）接着做完：标记删掉，但用户那份运行记录清不到。
  const done = await run(place, where, {
    env: {
      FAKE_RUNNING_FLAG: flag,
      XDG_STATE_HOME: path.join(place.base, 'state-root')
    }
  });
  assert.equal(done.code, 0, done.output);
  const target = path.join(place.base, 'site');
  assert.ok(!existsSync(path.join(target, 'deploy', '.first-deploy-pending')));
  // 真实的 start.sh 会生成 .env；测试里的假 start.sh 不生成，这里补上。
  await writeFile(path.join(target, '.env'), 'POSTGRES_PASSWORD=keep-me\n');
  // 之后服务被停掉，再以用户身份从项目里运行。
  const stopped = await run(place, target, {
    env: {
      FAKE_RUNNING_FLAG: path.join(place.base, 'stopped-now'),
      XDG_STATE_HOME: asUser
    }
  });
  assert.equal(stopped.code, 1, stopped.output);
  assert.doesNotMatch(stopped.output, /继续上次未完成的初次部署/);
  assert.match(stopped.output, /docker compose up -d/, '要提示怎么把停掉的服务启动起来');
  assert.equal((await calls(place)).filter(line => line === 'start.sh').length, 2, '只有前两次运行执行过 start.sh');
});
test('旧版本开始、没有标记的初次部署：从项目外面重跑同一个脚本，仍按运行记录接着部署', async t => {
  const place = await sandbox(t);
  const where = await bareMachine(place);
  const flag = path.join(place.base, 'services-running');
  assert.equal((await run(place, where, {
    env: {
      FAKE_START_FAIL: '1',
      FAKE_RUNNING_FLAG: flag
    }
  })).code, 1);
  // 模拟旧版本：它不写标记。
  await rm(path.join(place.base, 'site', 'deploy', '.first-deploy-pending'));
  const resumed = await run(place, where, {
    env: {
      FAKE_RUNNING_FLAG: flag
    }
  });
  assert.equal(resumed.code, 0, resumed.output);
  assert.match(resumed.output, /继续上次未完成的初次部署/);
  assert.equal((await calls(place)).filter(line => line.startsWith('git clone')).length, 1);
});
