import { app } from './app.mjs';
import { migrate, pool } from './db.mjs';
import { loadMasterKey } from './security.mjs';
await loadMasterKey();
await migrate();
const server = app.listen(Number(process.env.PORT ?? 3001), process.env.HOST ?? '127.0.0.1', () => console.log(`QuizKit已启动：http://${process.env.HOST ?? '127.0.0.1'}:${process.env.PORT ?? 3001}`));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(async () => {
  await pool.end();
  process.exit(0);
}));
