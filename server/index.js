import 'dotenv/config';
import { pool, initializeDatabase } from './db.js';
import { createApp } from './app.js';
import { createPostgresRateLimiters } from './security.js';

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32 || process.env.JWT_SECRET.startsWith('replace-')) {
  throw new Error('Set a private JWT_SECRET of at least 32 characters in .env before starting the API.');
}
if (!process.env.ADMIN_BOOTSTRAP_TOKEN || process.env.ADMIN_BOOTSTRAP_TOKEN.length < 32 || process.env.ADMIN_BOOTSTRAP_TOKEN.startsWith('replace-')) {
  throw new Error('Set a private ADMIN_BOOTSTRAP_TOKEN of at least 32 characters in .env before starting the API.');
}

await initializeDatabase();
const rateLimiters = await createPostgresRateLimiters(pool, {
  api: { windowMs: 15 * 60_000, max: 300 },
  auth: { windowMs: 15 * 60_000, max: 10 },
});
const app = createApp(pool, { rateLimiters });
const server = app.listen(process.env.PORT || 4000, () => console.log(`API listening on http://localhost:${process.env.PORT || 4000}`));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(async () => { await pool.end(); process.exit(0); }));
