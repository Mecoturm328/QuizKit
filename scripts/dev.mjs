import EmbeddedPostgres from 'embedded-postgres';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import net from 'node:net';
const preview = process.argv.includes('--preview');
const port = Number(process.env.PORT ?? (preview ? 8088 : 3001));
await new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once('error', error => reject(new Error(error.code === 'EADDRINUSE' ? `端口 ${port} 已被其他服务占用，请通过 PORT 设置其他端口。` : error.message)));
  probe.listen(port, '127.0.0.1', () => probe.close(resolve));
});
if (preview && !existsSync('dist/index.html')) throw new Error('请先运行 pnpm build，再运行 pnpm preview。');
let pg;
if (!process.env.DATABASE_URL) {
  pg = new EmbeddedPostgres({
    databaseDir: '.data/postgres',
    user: 'clarity',
    password: 'clarity-local',
    port: 55432,
    persistent: true,
    authMethod: 'scram-sha-256',
    postgresFlags: ['-h', '127.0.0.1'],
    onLog: () => {},
    onError: message => {
      if (String(message).includes('FATAL')) console.error(String(message));
    }
  });
  if (!existsSync('.data/postgres/PG_VERSION')) await pg.initialise();
  await pg.start();
  const client = pg.getPgClient();
  await client.connect();
  const {
    rowCount
  } = await client.query("SELECT 1 FROM pg_database WHERE datname='clarity'");
  await client.end();
  if (!rowCount) await pg.createDatabase('clarity');
  console.log('本地 PostgreSQL 已启动，数据保存在 .data/postgres');
}
const api = spawn(process.execPath, [...(preview ? [] : ['--watch']), 'server/index.mjs'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    PORT: String(port)
  }
});
const web = preview ? null : spawn(process.execPath, ['node_modules/vite/bin/vite.js'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    API_PORT: String(port)
  }
});
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  api.kill('SIGTERM');
  web?.kill('SIGTERM');
  if (pg) await pg.stop();
  process.exit(0);
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, stop);
for (const child of [api, web].filter(Boolean)) child.on('exit', code => {
  if (!stopping && code) stop();
});
