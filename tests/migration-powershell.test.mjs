import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, copyFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile as callback } from 'node:child_process';
import { promisify } from 'node:util';
import { checkBackup } from '../server/migration-audit.mjs';
const execFile = promisify(callback);
const mock = `#!${process.execPath}
import fs from 'node:fs';import path from 'node:path';import {spawnSync} from 'node:child_process';
const a=process.argv.slice(2),root=process.env.QUIZKIT_PS_TEST_ROOT,mode=process.env.QUIZKIT_PS_TEST_MODE;
fs.appendFileSync(root+'/calls.jsonl',JSON.stringify(a)+'\\n');const out=s=>process.stdout.write(s+'\\n');
if(a[0]==='info'){out('linux');process.exit(0);}
if(a[0]==='compose'){
 const service=a.at(-1);if(a.includes('ps'))out(service==='web'?'a'.repeat(64):'b'.repeat(64));
 process.exit(0);
}
if(a[0]==='exec'){
 const command=a[2];
 if(command==='printenv'){out('clarity');process.exit(0);}
 if(command==='node'){
  if(mode==='probe-fails')process.exit(1);
  const r=spawnSync(${JSON.stringify(process.execPath)},a.slice(3),{env:{...process.env,DATABASE_URL:'postgresql://clarity:test@db:5432/clarity',DATA_DIR:root+'/original-app'},stdio:'inherit'});process.exit(r.status??1);
 }
 if(command==='psql'){out(a.includes('-c')?'180006':JSON.stringify({users:1,sessions:2,banks:3,questions:310,progress:5,attempts:8,ai_configs:1}));process.exit(0);}
 if(command==='pg_dump'){if(mode==='dump-fails')process.exit(1);fs.writeFileSync(root+'/dump',Buffer.from([80,71,68,77,80,0,128,255,1,2,3]));}
 process.exit(0);
}
if(a[0]==='cp'){
 if(a[1].startsWith('b'.repeat(64)+':'))fs.copyFileSync(root+'/dump',a[2]);
 else if(a[1].startsWith('a'.repeat(64)+':'))fs.cpSync(root+'/original-app',a[2],{recursive:true});
 process.exit(0);
}
process.exit(1);
`;
async function trial(mode) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'quizkit-ps-export-'));
  try {
    const project = path.join(root, 'Program Files', 'QuizKit'),
      windows = path.join(root, '桌面 windows');
    for (const d of [project, windows, path.join(root, 'bin'), path.join(root, 'original-app')]) await mkdir(d, {
      recursive: true
    });
    await writeFile(path.join(project, 'compose.yaml'), 'fixture');
    await writeFile(path.join(project, '.env'), 'TEST_ONLY=true\n');
    await writeFile(path.join(root, 'original-app/master.key'), Buffer.alloc(32, 0x29));
    await mkdir(path.join(root, 'original-app/绘图 答案/.hidden'), {
      recursive: true
    });
    await writeFile(path.join(root, 'original-app/绘图 答案/.hidden/001.bin'), Buffer.from([0, 128, 255, 10, 13, 0]));
    await writeFile(path.join(root, 'original-app/.settings.json'), '{}');
    await writeFile(path.join(root, 'bin/docker'), mock, {
      mode: 0o755
    });
    const original = await readFile('migration/Export-QuizKitMigration.ps1', 'utf8');
    // Only Windows ACL APIs are stubbed on macOS/Linux; real PowerShell parses and runs all export logic.
    const from = original.indexOf('function Protect-Directory('),
      to = original.indexOf('\n\n$root =', from);
    assert(from > 0 && to > from);
    let source = original.slice(0, from) + 'function Protect-Directory([string]$Directory) { }' + original.slice(to);
    // Make the last validation fail after writing the ZIP, to exercise the real restart path.
    if (mode === 'zip-fails') source = source.replace('    Assert-MigrationArchive -Archive $archive', "    $archiveFiles[0].sha256 = ('0' * 64)\n    Assert-MigrationArchive -Archive $archive");
    const script = path.join(windows, 'Export-QuizKitMigration.ps1');
    await writeFile(script, source);
    await copyFile('migration/counts.sql', path.join(windows, 'counts.sql'));
    const runner = path.join(root, 'run.ps1');
    await writeFile(runner, "$ErrorActionPreference='Stop'\n$PSNativeCommandArgumentPassing='Legacy'\n& $env:QUIZKIT_PS_SCRIPT -ProjectDirectory $env:QUIZKIT_PS_PROJECT -ProjectName 'original-project'\n");
    let status = 0,
      output = '';
    try {
      const r = await execFile(process.env.PWSH, ['-NoLogo', '-NoProfile', '-File', runner], {
        env: {
          ...process.env,
          PATH: path.join(root, 'bin') + path.delimiter + process.env.PATH,
          QUIZKIT_PS_TEST_ROOT: root,
          QUIZKIT_PS_TEST_MODE: mode,
          QUIZKIT_PS_SCRIPT: script,
          QUIZKIT_PS_PROJECT: project
        },
        timeout: 20000
      });
      output = r.stdout;
    } catch (e) {
      status = e.code;
      output = e.stdout + '\n' + e.stderr;
    }
    const calls = (await readFile(path.join(root, 'calls.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    if (mode === 'ok') {
      assert.equal(status, 0, output);
      const bundle = path.join(project, 'backups', (await readdir(path.join(project, 'backups')))[0]);
      const manifest = await checkBackup(path.join(bundle, 'data'));
      assert.equal(manifest.counts.questions, 310);
      assert.deepEqual(await readFile(path.join(bundle, 'data/database.dump')), Buffer.from([80, 71, 68, 77, 80, 0, 128, 255, 1, 2, 3]));
      const archive = path.join(bundle, (await readdir(bundle)).find(f => f.endsWith('.zip'))),
        extracted = path.join(root, 'extracted');
      const inspected = await execFile(process.env.PWSH, ['-NoLogo', '-NoProfile', '-Command', `
    $ErrorActionPreference='Stop'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip=[IO.Compression.ZipFile]::OpenRead($env:QUIZKIT_PS_ARCHIVE)
    try { ConvertTo-Json -InputObject @($zip.Entries.FullName) -Compress } finally { $zip.Dispose() }
    [IO.Compression.ZipFile]::ExtractToDirectory($env:QUIZKIT_PS_ARCHIVE,$env:QUIZKIT_PS_EXTRACT)
   `], {
        env: {
          ...process.env,
          QUIZKIT_PS_ARCHIVE: archive,
          QUIZKIT_PS_EXTRACT: extracted
        },
        timeout: 20000
      });
      const names = JSON.parse(inspected.stdout);
      assert(names.every(n => !n.includes('\\')));
      assert.equal(new Set(names).size, names.length);
      for (const n of ['source-config/.env', 'app-data/master.key', 'app-data/.settings.json', 'app-data/绘图 答案/.hidden/001.bin', 'manifest.json', 'manifest.sha256']) assert(names.includes(n), n);
      assert.deepEqual(await checkBackup(extracted), manifest);
      assert(!calls.some(a => a[0] === 'compose' && a.includes('start')));
    } else assert.notEqual(status, 0, output);
    if (mode === 'zip-fails') assert.match(output, /迁移压缩包文件校验失败/);
    const probe = calls.find(a => a[2] === 'node');
    assert.equal(probe[3], '-e');
    assert(probe[4].includes('console.log'));
    assert.deepEqual(probe.slice(-2), ['clarity', 'clarity']);
    if (mode !== 'probe-fails') {
      const psql = calls.find(a => a[2] === 'psql');
      assert(psql.includes('-v'));
      assert(psql.includes('ON_ERROR_STOP=1'));
      assert.equal(psql.at(-1), 'SHOW server_version_num;');
      const stop = calls.find(a => a[0] === 'compose' && a.includes('stop'));
      assert.deepEqual(stop, ['compose', '-p', 'original-project', 'stop', '-t', '120', 'web']);
    }
    return calls;
  } finally {
    await rm(root, {
      recursive: true,
      force: true
    });
  }
}
test('PowerShell Legacy 参数模式：-e/-v/-f 和空格路径完整传给 Docker，导出成功保持旧站停止', {
  skip: !process.env.PWSH
}, async () => {
  await trial('ok');
});
test('PowerShell 导出失败恢复旧站；停站前失败不重启或修改原站', {
  skip: !process.env.PWSH
}, async () => {
  const dump = await trial('dump-fails');
  assert(dump.some(a => a[0] === 'compose' && a.includes('start') && a.at(-1) === 'web'));
  const zip = await trial('zip-fails');
  assert(zip.some(a => a[0] === 'compose' && a.includes('start') && a.at(-1) === 'web'));
  const probe = await trial('probe-fails');
  assert(!probe.some(a => a[0] === 'compose' && (a.includes('stop') || a.includes('start'))));
});
test('ZIP 使用标准斜杠路径；拒绝旧式反斜杠、缺失、重复和字节损坏', {
  skip: !process.env.PWSH
}, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'quizkit-ps-zip-'));
  try {
    const original = await readFile('migration/Export-QuizKitMigration.ps1', 'utf8');
    const library = path.join(root, 'functions.ps1');
    await writeFile(library, original.slice(original.indexOf('function Invoke-Docker'), original.indexOf('\n$root =')));
    const runner = path.join(root, 'test.ps1');
    await writeFile(runner, `$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
. (Join-Path $env:QUIZKIT_PS_TEST_ROOT 'functions.ps1')
$root=$env:QUIZKIT_PS_TEST_ROOT
$data=Join-Path $root 'data'
New-Item -ItemType Directory -Path (Join-Path $data 'app-data/绘图 答案') -Force | Out-Null
$file=Join-Path $data 'app-data/绘图 答案/001.bin'
[IO.File]::WriteAllBytes($file,[byte[]]@(0,128,255,10,13,0))
# Feed a Windows-style relative path even when tests run on macOS/Linux.
$files=@(@{path='app-data\\绘图 答案\\001.bin';bytes=6;sha256=(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()})
$good=Join-Path $root 'good.zip'
New-MigrationArchive -Directory $data -Archive $good -ExpectedFiles $files
Assert-MigrationArchive -Archive $good -ExpectedFiles $files
$zip=[IO.Compression.ZipFile]::OpenRead($good)
try { if($zip.Entries[0].FullName -cne 'app-data/绘图 答案/001.bin') { throw 'Nonstandard ZIP path' } } finally { $zip.Dispose() }
foreach($mode in @('backslash','missing','duplicate','corrupt')) {
 $bad=Join-Path $root ($mode+'.zip')
 Copy-Item -LiteralPath $good -Destination $bad
 $zip=[IO.Compression.ZipFile]::Open($bad,[IO.Compression.ZipArchiveMode]::Update)
 try {
  $entry=$zip.GetEntry('app-data/绘图 答案/001.bin')
  if($mode -eq 'backslash') { $entry.Delete(); [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$file,$files[0].path) | Out-Null }
  elseif($mode -eq 'missing') { $entry.Delete() }
  elseif($mode -eq 'duplicate') { [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$file,$entry.FullName) | Out-Null }
  elseif($mode -eq 'corrupt') { $stream=$entry.Open(); try { $stream.Position=0; $stream.WriteByte(99) } finally { $stream.Dispose() } }
 } finally { $zip.Dispose() }
 $rejected=$false
 try { Assert-MigrationArchive -Archive $bad -ExpectedFiles $files } catch { $rejected=$true }
 if(!$rejected) { throw ('Accepted invalid archive: '+$mode) }
}
Write-Output 'ZIP regression passed'
`);
    const result = await execFile(process.env.PWSH, ['-NoLogo', '-NoProfile', '-File', runner], {
      env: {
        ...process.env,
        QUIZKIT_PS_TEST_ROOT: root
      },
      timeout: 20000
    });
    assert.match(result.stdout, /ZIP regression passed/);
  } finally {
    await rm(root, {
      recursive: true,
      force: true
    });
  }
});
