import pg from 'pg';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const { Pool } = pg;
export const pool = new Pool({ connectionString: process.env.DATABASE_URL });

/** Creates or upgrades the schema; every statement is idempotent. */
export async function initializeDatabase(): Promise<void> {
  const schema = await readFile(fileURLToPath(new URL('./schema.sql', import.meta.url)), 'utf8');
  await pool.query(schema);
}
