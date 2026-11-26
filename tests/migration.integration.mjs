import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID, randomBytes, createHash, createCipheriv } from 'node:crypto';
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import pg from 'pg';
import { checkBackup, verifyDatabase } from '../server/migration-audit.mjs';
const execFile = promisify(execFileCallback),
  hash = b => createHash('sha256').update(b).digest('hex');
test('真实 pg_dump/pg_restore 保留所有表内容、密码哈希、图片及加密 AI 配置', {
  skip: !process.env.MIGRATION_TEST_URL
}, async () => {
  const base = new URL(process.env.MIGRATION_TEST_URL),
    admin = new pg.Client({
      connectionString: base.href
    });
  await admin.connect();
  const names = ['quizkit_mig_source_', 'quizkit_mig_target_'].map(s => s + randomUUID().replaceAll('-', ''));
  const clients = [],
    created = [];
  const root = await mkdtemp(path.join(os.tmpdir(), 'quizkit-migration-roundtrip-'));
  const uri = name => {
    const u = new URL(base);
    u.pathname = '/' + name;
    return u.href;
  };
  const pgEnv = {
    ...process.env,
    PGPASSWORD: decodeURIComponent(base.password)
  };
  const args = ['-h', base.hostname, '-p', base.port || '5432', '-U', decodeURIComponent(base.username)];
  const bin = name => path.join(process.env.PG_BIN || '', name);
  try {
    for (const name of names) {
      await admin.query('CREATE DATABASE ' + name);
      created.push(name);
      const c = new pg.Client({
        connectionString: uri(name)
      });
      await c.connect();
      clients.push(c);
    }
    const [source, target] = clients;
    await source.query(await readFile(new URL('../server/schema.sql', import.meta.url), 'utf8'));
    const uid = randomUUID(),
      bid = randomUUID(),
      qid = randomUUID(),
      aid = randomUUID(),
      key = randomBytes(32),
      iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv),
      encryptedData = Buffer.concat([cipher.update('test-only-preserved-ai-key'), cipher.final()]);
    const encrypted = [iv, cipher.getAuthTag(), encryptedData].map(b => b.toString('base64')).join('.');
    const image = {
      src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=',
      alt: '原图'
    };
    await source.query("INSERT INTO users(id,username,display_name,password_hash,settings) VALUES($1,'migration_fixture','迁移测试','preserved-password-hash',$2)", [uid, {
      theme: 'dark',
      removeAfter: 3
    }]);
    await source.query("INSERT INTO sessions VALUES('test-session-hash',$1,now()+interval '1 day')", [uid]);
    await source.query("INSERT INTO banks(id,user_id,name) VALUES($1,$2,'需要保留的题库')", [bid, uid]);
    await source.query('INSERT INTO questions(id,bank_id,position,body,revision) VALUES($1,$2,1,$3,4)', [qid, bid, {
      type: 'drawing',
      prompt: '绘图',
      explanation: '原参考答案',
      referenceImages: [image]
    }]);
    await source.query('INSERT INTO progress(user_id,question_id,wrong,bookmarked,streak,last_answered_at,practice_reset_at) VALUES($1,$2,true,true,2,clock_timestamp(),now())', [uid, qid]);
    await source.query('INSERT INTO bank_practice_positions VALUES($1,$2)', [bid, qid]);
    await source.query('INSERT INTO attempts(id,user_id,question_id,answer,correct,result) VALUES($1,$2,$3,$4,false,$5)', [aid, uid, qid, JSON.stringify('我的原答案'), {
      revision: 4,
      gradingMethod: 'ai',
      aiGrading: {
        score: 72
      },
      submittedImages: [image]
    }]);
    await source.query("INSERT INTO ai_configs(user_id,base_url,model,encrypted_key) VALUES($1,'http://localhost:3110/v1','保留模型',$2)", [uid, encrypted]);
    const {
      stdout
    } = await execFile(bin('psql'), [...args, '-d', names[0], '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-f', path.resolve('migration/counts.sql')], {
      env: pgEnv
    });
    const counts = JSON.parse(stdout.trim());
    await mkdir(path.join(root, 'app-data'));
    await mkdir(path.join(root, 'source-config'));
    await writeFile(path.join(root, 'app-data/master.key'), key);
    await writeFile(path.join(root, 'source-config/.env'), 'TEST_ONLY=true\n');
    const dump = path.join(root, 'database.dump');
    await execFile(bin('pg_dump'), [...args, '-d', names[0], '-Fc', '-f', dump], {
      env: pgEnv
    });
    const files = [];
    for (const name of ['database.dump', 'app-data/master.key', 'source-config/.env']) {
      const b = await readFile(path.join(root, name));
      files.push({
        path: name,
        bytes: b.length,
        sha256: hash(b)
      });
    }
    const manifest = {
        format: 'quizkit-migration-v1',
        postgresMajor: 18,
        counts,
        files
      },
      text = JSON.stringify(manifest);
    await writeFile(path.join(root, 'manifest.json'), text);
    await writeFile(path.join(root, 'manifest.sha256'), hash(text) + '  manifest.json\n');
    assert.deepEqual(await checkBackup(root), manifest);
    await execFile(bin('pg_restore'), [...args, '-d', names[1], '--no-owner', '--no-privileges', '--exit-on-error', '--single-transaction', dump], {
      env: pgEnv
    });
    // Execute the exact read-only resume probe shipped in the shell script against real PostgreSQL.
    const restoreScript = await readFile('migration/Restore-QuizKitMigration.sh', 'utf8');
    const probe = restoreScript.match(/web node --input-type=module -e '\n([\s\S]*?)\n'/)?.[1];
    assert(probe, 'resume probe missing');
    const probeCode = probe.replaceAll('"/migration"', JSON.stringify(root)).replaceAll('"/migration/app-data/master.key"', JSON.stringify(path.join(root, 'app-data/master.key')));
    const resumed = await execFile(process.execPath, ['--input-type=module', '-e', probeCode], {
      env: {
        ...process.env,
        DATABASE_URL: uri(names[1])
      }
    });
    assert.match(resumed.stdout, /不重复导入数据库/);
    const wrongKey = randomBytes(32),
      wrongKeyManifest = {
        ...manifest,
        files: files.map(f => f.path === 'app-data/master.key' ? {
          ...f,
          sha256: hash(wrongKey)
        } : f)
      },
      wrongKeyText = JSON.stringify(wrongKeyManifest);
    await writeFile(path.join(root, 'app-data/master.key'), wrongKey);
    await writeFile(path.join(root, 'manifest.json'), wrongKeyText);
    await writeFile(path.join(root, 'manifest.sha256'), hash(wrongKeyText) + '  manifest.json\n');
    await assert.rejects(execFile(process.execPath, ['--input-type=module', '-e', probeCode], {
      env: {
        ...process.env,
        DATABASE_URL: uri(names[1])
      }
    }), e => e.stderr.includes('AI 密钥解密验证失败'));
    await writeFile(path.join(root, 'app-data/master.key'), key);
    // Keep the tampered fixture internally consistent so the database/key check is exercised.
    const wrongCounts = {
        ...manifest,
        counts: {
          ...counts,
          questions: counts.questions + 1
        }
      },
      wrongText = JSON.stringify(wrongCounts);
    await writeFile(path.join(root, 'manifest.json'), wrongText);
    await writeFile(path.join(root, 'manifest.sha256'), hash(wrongText) + '  manifest.json\n');
    await assert.rejects(execFile(process.execPath, ['--input-type=module', '-e', probeCode], {
      env: {
        ...process.env,
        DATABASE_URL: uri(names[1])
      }
    }), e => e.stderr.includes('恢复后的数据数量不一致'));
    await writeFile(path.join(root, 'manifest.json'), text);
    await writeFile(path.join(root, 'manifest.sha256'), hash(text) + '  manifest.json\n');
    const verified = await verifyDatabase(target, manifest, key);
    assert.deepEqual(verified.counts, counts);
    assert.equal(verified.encryptedKeysVerified, 1);
    for (const table of Object.keys(counts)) {
      const sql = `SELECT to_jsonb(t) AS data FROM public."${table}" t ORDER BY to_jsonb(t)::text`;
      assert.deepEqual((await target.query(sql)).rows, (await source.query(sql)).rows, table);
    }
    const audit = await execFile(process.execPath, ['server/migration-audit.mjs', 'verify', root], {
      env: {
        ...process.env,
        DATABASE_URL: uri(names[1]),
        DATA_DIR: path.join(root, 'app-data')
      }
    });
    assert.equal(JSON.parse(audit.stdout).verified, true);
    await assert.rejects(execFile(bin('pg_restore'), [...args, '-d', names[1], '--no-owner', '--no-privileges', '--exit-on-error', '--single-transaction', dump], {
      env: pgEnv
    }));
    assert.deepEqual((await verifyDatabase(target, manifest, key)).counts, counts, '重复导入失败不改变已有数据');
  } finally {
    for (const c of clients) await c.end();
    for (const name of created) await admin.query('DROP DATABASE ' + name);
    await admin.end();
    await rm(root, {
      recursive: true,
      force: true
    });
  }
});
