import pg from 'pg';
import { readFile } from 'node:fs/promises';
export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgresql://clarity:clarity-local@127.0.0.1:55432/clarity',
  max: 12,
  connectionTimeoutMillis: 8000
});
export async function migrate() {
  await pool.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
}
export async function transaction(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}
