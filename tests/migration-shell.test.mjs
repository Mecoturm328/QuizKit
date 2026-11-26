import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, copyFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
const execFile = promisify(execFileCallback);
const mock = `#!${process.execPath}
import fs from 'node:fs';
const a=process.argv.slice(2),mode=process.env.MIGRATION_FAKE_MODE,root=process.env.MIGRATION_FAKE_ROOT;
fs.appendFileSync(root+'/calls.jsonl',JSON.stringify(a)+'\\n');
const out=s=>process.stdout.write(s+'\\n');
if(a[0]==='inspect'){out('healthy');process.exit(0);}
if(a[0]==='exec'){
 if(a.includes('psql'))out(mode==='existing-db'?'9':'0');
 if(a.includes('pg_restore')&&!a.includes('--list')&&mode==='restore-fails')process.exit(1);
 process.exit(0);
}
if(a[0]==='compose'){
 const i=a.findIndex(v=>['config','ps','pull','build','run','up','create','stop','exec','version'].includes(v));const command=a[i],rest=a.slice(i+1);
 if(command==='ps'){const service=rest.at(-1);if(service==='db'){if(mode!=='missing-db')out('db-fixture');}else if(fs.existsSync(root+'/web-created')||mode==='existing-web')out('web-fixture');}
 if(command==='create'){
  // Match the actual Compose CLI: this flag exists on run/up, but not create.
  if(rest.includes('--no-deps')){process.stderr.write('unknown flag: --no-deps');process.exit(1);}
  fs.writeFileSync(root+'/web-created','created');
 }
 if(command==='run'){
  if(rest.includes('check-backup')&&mode==='corrupt-backup')process.exit(1);
  if(rest.some(v=>v.includes('readdirSync'))&&mode==='existing-app')process.exit(1);
  if(rest.includes('verify')&&mode==='verify-fails')process.exit(1);
  if(rest.some(v=>v.includes('await verifyDatabase('))&&mode==='resume-mismatch')process.exit(1);
 }
}
`;
async function trial(mode, operation = 'restore') {
  const root = await mkdtemp(path.join(os.tmpdir(), 'quizkit-migration-flow-'));
  try {
    for (const d of ['migration', 'server', 'bin', 'backup']) await mkdir(path.join(root, d));
    await copyFile('migration/Restore-QuizKitMigration.sh', path.join(root, 'migration/Restore-QuizKitMigration.sh'));
    for (const f of ['compose.yaml', 'server/migration-audit.mjs', 'backup/database.dump', 'backup/manifest.json']) await writeFile(path.join(root, f), 'fixture');
    if (operation === 'resume' && mode !== 'missing-config') await writeFile(path.join(root, '.env'), 'TEST_ONLY_EXISTING_CONFIG=true\n');
    await writeFile(path.join(root, 'bin/docker'), mock, {
      mode: 0o755
    });
    const args = operation === 'prepare' ? ['--prepare'] : operation === 'resume' ? ['--resume', path.join(root, 'backup')] : [path.join(root, 'backup')];
    let status = 0,
      output = '';
    try {
      const r = await execFile('sh', [path.join(root, 'migration/Restore-QuizKitMigration.sh'), ...args], {
        env: {
          ...process.env,
          PATH: path.join(root, 'bin') + ':' + process.env.PATH,
          MIGRATION_FAKE_ROOT: root,
          MIGRATION_FAKE_MODE: mode
        },
        timeout: 10000
      });
      output = r.stdout;
    } catch (e) {
      status = e.code;
      output = e.stdout + '\n' + e.stderr;
    }
    const calls = (await readFile(path.join(root, 'calls.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    const env = await readFile(path.join(root, '.env'), 'utf8').catch(e => {
      if (e.code === 'ENOENT') return null;
      throw e;
    });
    return {
      status,
      calls,
      env,
      output
    };
  } finally {
    await rm(root, {
      recursive: true,
      force: true
    });
  }
}
test('AWS 恢复只有空目标可写入，先验备份再恢复和校验，最后启动网站', async () => {
  const r = await trial('ok');
  assert.equal(r.status, 0);
  assert.match(r.env, /BIND_ADDRESS=127.0.0.1/);
  assert.match(r.env, /POSTGRES_PASSWORD=[a-f0-9]{64}\n/);
  const restore = r.calls.findIndex(a => a.includes('pg_restore') && a.includes('--single-transaction'));
  const verify = r.calls.findIndex(a => a.includes('run') && a.includes('verify'));
  const start = r.calls.findIndex(a => a.includes('up') && a.at(-1) === 'web');
  assert(restore > 0 && verify > restore && start > verify);
  assert(!r.calls.some(a => a.includes('--clean') || a.includes('down')));
  const create = r.calls.find(a => a.includes('create'));
  assert(create.includes('--no-recreate'));
  assert(!create.includes('--no-deps'));
  for (const mode of ['existing-web', 'existing-db', 'existing-app', 'corrupt-backup']) {
    const failed = await trial(mode);
    assert.notEqual(failed.status, 0, mode);
    assert(!failed.calls.some(a => a.includes('--single-transaction')), mode);
    assert(!failed.calls.some(a => a.includes('up') && a.at(-1) === 'web'), mode);
  }
});
test('恢复或数据核对失败不启动网站；预准备不恢复任何数据', async () => {
  for (const mode of ['restore-fails', 'verify-fails']) {
    const failed = await trial(mode);
    assert.notEqual(failed.status, 0, mode);
    assert(!failed.calls.some(a => a.includes('up') && a.at(-1) === 'web'));
  }
  const p = await trial('ok', 'prepare');
  assert.equal(p.status, 0);
  assert(p.calls.some(a => a.includes('build')));
  assert(!p.calls.some(a => a.includes('run') || a.includes('up') || a.includes('pg_restore')));
});
test('中断后继续：先只读核对原库，再创建网站、复制和校验；不重建或重新导入数据库', async () => {
  const r = await trial('ok', 'resume');
  assert.equal(r.status, 0, r.output);
  assert.equal(r.env, 'TEST_ONLY_EXISTING_CONFIG=true\n');
  assert(!r.calls.some(a => a.includes('pg_restore') || a.includes('build') || a.includes('pull') || a.includes('down') || a.includes('up') && a.at(-1) === 'db'));
  const check = r.calls.findIndex(a => a.some(v => v.includes('await verifyDatabase(')));
  const create = r.calls.findIndex(a => a.includes('create'));
  const copy = r.calls.findIndex(a => a[0] === 'cp');
  const verify = r.calls.findIndex(a => a.includes('run') && a.includes('verify'));
  const start = r.calls.findIndex(a => a.includes('up') && a.at(-1) === 'web');
  assert(check > 0 && create > check && copy > create && verify > copy && start > verify);
});
test('继续恢复拒绝缺少配置/数据库、已有应用、备份损坏或原表核对不一致', async () => {
  for (const mode of ['missing-config', 'missing-db', 'existing-web', 'existing-app', 'corrupt-backup', 'resume-mismatch']) {
    const r = await trial(mode, 'resume');
    assert.notEqual(r.status, 0, mode);
    assert(!r.calls.some(a => a.includes('pg_restore') || a.includes('up') || a.includes('create') || a[0] === 'cp'), mode);
    if (mode === 'missing-config') assert.equal(r.env, null);
  }
  const failed = await trial('verify-fails', 'resume');
  assert.notEqual(failed.status, 0);
  assert(!failed.calls.some(a => a.includes('up') && a.at(-1) === 'web'));
});
test('真实 Compose CLI 接受修正后的 create 参数并拒绝原错误参数', {
  skip: !process.env.COMPOSE_BIN
}, async () => {
  await assert.rejects(execFile(process.env.COMPOSE_BIN, ['create', '--no-deps', '--help']), e => e.stderr.includes('unknown flag: --no-deps'));
  const r = await execFile(process.env.COMPOSE_BIN, ['create', '--no-recreate', '--help']);
  assert.match(r.stdout, /Usage:/);
});
