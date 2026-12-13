import express from 'express';
import type { Express, Request, Response, NextFunction } from 'express';
import type { Pool } from 'pg';
import type { RateLimit, User } from './types.ts';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import { timingSafeEqual } from 'node:crypto';
import { HttpError, validateEvent, validateTicketRequest, validateSearchFilters, validateRegistration } from './domain.ts';
import { createRateLimiter, isLocked, lockoutMessage, signAccessToken, verifyAccessToken, securityHeaders, LOCKOUT_POLICY } from './security.ts';

const eventFields = `id, code, name, venue, category, starts_at AS "startsAt", price::float AS price,
  seats_available AS "seatsAvailable", description, image_url AS "imageUrl"`;

const DEFAULT_RATE_LIMITS = Object.freeze({
  api: { windowMs: 15 * 60_000, max: 300 },  // every /api request, per IP
  auth: { windowMs: 15 * 60_000, max: 10 },  // register + login attempts, per IP (slows password guessing)
});

/** Escapes LIKE/ILIKE wildcards so user text is matched literally. */
const escapeLike = (text: string): string => text.replace(/[\\%_]/g, ch => `\\${ch}`);

/** Options for createApp; every value has a production default read from the environment. */
export interface AppOptions {
  jwtSecret?: string;
  adminBootstrapToken?: string;
  allowedOrigins?: string[];
  rateLimits?: { api?: Partial<RateLimit>; auth?: Partial<RateLimit> };
  bcryptRounds?: number;
}

/** Builds the Express app. The database pool is injected so tests can pass a stub (Dependency Inversion). */
export function createApp(pool: Pick<Pool, 'query'> & Partial<Pick<Pool, 'connect'>>, {
  jwtSecret = process.env.JWT_SECRET,
  adminBootstrapToken = process.env.ADMIN_BOOTSTRAP_TOKEN,
  allowedOrigins = (process.env.CLIENT_ORIGIN || 'http://localhost:5173').split(',').map(o => o.trim()).filter(Boolean),
  rateLimits = {},
  bcryptRounds = Number(process.env.BCRYPT_ROUNDS) || 12,
}: AppOptions = {}): Express {
  if (!jwtSecret) throw new Error('A JWT secret is required.');
  const secret: string = jwtSecret;
  const limits = { api: { ...DEFAULT_RATE_LIMITS.api, ...rateLimits.api }, auth: { ...DEFAULT_RATE_LIMITS.auth, ...rateLimits.auth } };
  // Compared against when the email is unknown, so a login takes the same time whether or not the account exists.
  let dummyHash: string | undefined;
  const getDummyHash = async () => (dummyHash ??= await bcrypt.hash('timing-equaliser-password', bcryptRounds));
  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY); // set when behind a reverse proxy so req.ip is the real client
  app.use(securityHeaders);
  app.use(cors({ origin: (origin, done) => done(null, !origin || allowedOrigins.includes(origin) ? origin || false : false) }));
  app.use('/api', createRateLimiter(limits.api));
  const authLimiter = createRateLimiter({ ...limits.auth, message: 'Too many sign-in attempts from this network. Please wait and try again.' });
  app.use(express.json({ limit: '10kb' }));
  app.param('id', (req, _res, next, id) => {
    if (!/^[1-9]\d{0,18}$/.test(id) || BigInt(id) > 9_223_372_036_854_775_807n) return next(new HttpError(400, 'ID must be a positive integer.'));
    next();
  });

  const auth = async (req: Request & { user?: User }, _res: Response, next: NextFunction) => {
    try {
      const token = req.headers.authorization?.replace(/^Bearer\s+/i, '');
      if (!token) throw new HttpError(401, 'Please log in to continue.');
      const claims = verifyAccessToken(token, secret);
      const { rows } = await pool.query('SELECT id, name, email, role FROM users WHERE id = $1', [claims.sub]);
      if (!rows[0]) throw new HttpError(401, 'Your session is no longer valid.');
      req.user = rows[0]; next();
    } catch (error) { next(error instanceof HttpError ? error : error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError' || error.name === 'NotBeforeError' ? new HttpError(401, 'Please log in to continue.') : error); }
  };
  const admin = (req: Request & { user?: User }, _res: Response, next: NextFunction) => req.user?.role === 'admin' ? next() : next(new HttpError(403, 'Admin access is required.'));

  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
  app.post('/api/auth/register', authLimiter, async (req, res, next) => {
    try {
      const { name, email, password, adminKey } = req.body || {};
      validateRegistration({ name, email, password });
      const role = adminBootstrapToken && typeof adminKey === 'string' && sameSecret(adminKey, adminBootstrapToken) ? 'admin' : 'user';
      const { rows } = await pool.query('INSERT INTO users(name,email,password_hash,role) VALUES($1,$2,$3,$4) RETURNING id,name,email,role', [name.trim(), email.trim().toLowerCase(), await bcrypt.hash(password, bcryptRounds), role]);
      const user = rows[0];
      res.status(201).json({ user, token: signAccessToken(user.id, secret) });
    } catch (error) { next(error.code === '23505' ? new HttpError(409, 'An account with this email already exists.') : error); }
  });
  app.post('/api/auth/login', authLimiter, async (req, res, next) => {
    try {
      const { email, password } = req.body || {};
      if (typeof email !== 'string' || !email.trim() || typeof password !== 'string') throw new HttpError(400, 'Email and password are required.');
      const { rows } = await pool.query('SELECT id,name,email,role,password_hash,failed_login_attempts,locked_until FROM users WHERE email=$1', [email.trim().toLowerCase()]);
      const account = rows[0];
      // Account lockout: refuse before checking the password, so guessing during a lock is pointless.
      if (account && isLocked(account.locked_until)) throw new HttpError(423, lockoutMessage(account.locked_until));
      const passwordOk = await bcrypt.compare(password, account?.password_hash ?? await getDummyHash());
      if (!account || !passwordOk) {
        if (account) {
          // Count the failure atomically; on reaching the limit, lock the account and reset the counter.
          const { rows: [state] } = await pool.query(
            `UPDATE users SET
               locked_until = CASE WHEN failed_login_attempts + 1 >= $2 THEN NOW() + make_interval(mins => $3) ELSE locked_until END,
               failed_login_attempts = CASE WHEN failed_login_attempts + 1 >= $2 THEN 0 ELSE failed_login_attempts + 1 END
             WHERE id = $1 RETURNING locked_until`,
            [account.id, LOCKOUT_POLICY.maxAttempts, LOCKOUT_POLICY.lockMinutes]);
          if (state && isLocked(state.locked_until)) throw new HttpError(423, lockoutMessage(state.locked_until));
        }
        throw new HttpError(401, 'Email or password is incorrect.');
      }
      if (account.failed_login_attempts || account.locked_until) await pool.query('UPDATE users SET failed_login_attempts=0, locked_until=NULL WHERE id=$1', [account.id]);
      const { password_hash, failed_login_attempts, locked_until, ...user } = account;
      res.json({ user, token: signAccessToken(user.id, secret) });
    } catch (error) { next(error); }
  });
  app.get('/api/auth/me', auth, (req, res) => res.json(req.user));

  app.get(['/api/events', '/api/events/search'], auth, async (req, res, next) => {
    try {
      const { q, category, from, to, minPrice, maxPrice } = req.query;
      validateSearchFilters(req.query);
      const where = ['starts_at > NOW()']; const params = [];
      const add = (condition, value) => { params.push(value); where.push(condition.replace('?', `$${params.length}`)); };
      if (q) { params.push(escapeLike(q)); const ix = params.length; where.push(`(name ILIKE '%' || $${ix} || '%' OR venue ILIKE '%' || $${ix} || '%' OR category ILIKE '%' || $${ix} || '%')`); }
      if (category) add('category = ?', category);
      if (from) add('starts_at >= ?::timestamptz', from);
      if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) add("starts_at < (?::date + INTERVAL '1 day')", to);
      else if (to) add('starts_at <= ?::timestamptz', to);
      if (minPrice !== undefined) add('price >= ?', minPrice);
      if (maxPrice !== undefined) add('price <= ?', maxPrice);
      const { rows } = await pool.query(`SELECT ${eventFields} FROM events WHERE ${where.join(' AND ')} ORDER BY starts_at`, params);
      res.json(rows);
    } catch (error) { next(error); }
  });
  app.get('/api/events/:id', auth, async (req, res, next) => {
    try { const { rows } = await pool.query(`SELECT ${eventFields} FROM events WHERE id=$1`, [req.params.id]); if (!rows[0]) throw new HttpError(404, 'Event not found.'); res.json(rows[0]); } catch (error) { next(error); }
  });
  app.post('/api/events', auth, admin, async (req, res, next) => {
    try { validateEvent(req.body); const e=req.body; const { rows }=await pool.query(`INSERT INTO events(code,name,venue,category,starts_at,price,seats_available,description,image_url) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${eventFields}`, [e.code.trim(),e.name.trim(),e.venue.trim(),e.category.trim().toLowerCase(),e.startsAt,e.price,e.seatsAvailable,e.description||'',e.imageUrl||'']); res.status(201).json(rows[0]); } catch(error) { next(error.code==='23505'?new HttpError(409,'That event code is already in use.'):error); }
  });
  app.put('/api/events/:id', auth, admin, async (req, res, next) => {
    const client = await pool.connect();
    try {
      validateEvent(req.body);
      const e = req.body;
      await client.query('BEGIN');
      const current = await client.query('SELECT id FROM events WHERE id=$1 FOR UPDATE', [req.params.id]);
      if (!current.rowCount) throw new HttpError(404, 'Event not found.');
      // seatsAvailable is the number of seats still free (booked tickets were already subtracted), so any value >= 0 is valid.
      const { rows } = await client.query(`UPDATE events SET code=$1,name=$2,venue=$3,category=$4,starts_at=$5,price=$6,seats_available=$7,description=$8,image_url=$9 WHERE id=$10 RETURNING ${eventFields}`, [e.code.trim(), e.name.trim(), e.venue.trim(), e.category.trim().toLowerCase(), e.startsAt, e.price, e.seatsAvailable, e.description || '', e.imageUrl || '', req.params.id]);
      await client.query('COMMIT');
      res.json(rows[0]);
    } catch (error) {
      await client.query('ROLLBACK');
      next(error.code === '23505' ? new HttpError(409, 'That event code is already in use.') : error);
    } finally { client.release(); }
  });
  app.delete('/api/events/:id',auth,admin,async(req,res,next)=>{try{const r=await pool.query('DELETE FROM events WHERE id=$1',[req.params.id]);if(!r.rowCount)throw new HttpError(404,'Event not found.');res.status(204).end();}catch(e){next(e.code==='23503'?new HttpError(409,'This event has bookings and cannot be deleted.'):e);}});

  app.post('/api/events/:id/add-seats',auth,admin,async(req,res,next)=>{
    try{const {seats}=req.body||{};if(!Number.isSafeInteger(seats)||seats<1||seats>2_147_483_647)throw new HttpError(400,'Seats must be a whole number between 1 and 2,147,483,647.');const {rows}=await pool.query(`UPDATE events SET seats_available=seats_available+$1 WHERE id=$2 AND seats_available <= 2147483647-$1 RETURNING ${eventFields}`,[seats,req.params.id]);if(!rows[0]){const found=await pool.query('SELECT id FROM events WHERE id=$1',[req.params.id]);if(!found.rowCount)throw new HttpError(404,'Event not found.');throw new HttpError(409,'Adding those seats would exceed the event inventory limit.');}res.json(rows[0]);}catch(e){next(e);}
  });
  app.post('/api/events/:id/book',auth,async(req,res,next)=>{
    const client=await pool.connect();
    try{
      await client.query('BEGIN'); const {rows}=await client.query(`SELECT ${eventFields} FROM events WHERE id=$1 FOR UPDATE`,[req.params.id]); const event=rows[0]; if(!event)throw new HttpError(404,'Event not found.');
      validateTicketRequest(req.body?.tickets,event.seatsAvailable,event.startsAt);
      const {tickets}=req.body; const totalPrice=Math.round(event.price*tickets*100)/100;
      if (!Number.isFinite(totalPrice) || totalPrice > 99_999_999.99) throw new HttpError(400, 'The total booking price exceeds the supported limit.');
      const result=await client.query('INSERT INTO bookings(user_id,event_id,tickets,total_price) VALUES($1,$2,$3,$4) RETURNING id,user_id AS "userId",event_id AS "eventId",tickets,total_price::float AS "totalPrice",booked_at AS "bookedAt",status',[req.user.id,event.id,tickets,totalPrice]);
      await client.query('UPDATE events SET seats_available=seats_available-$1 WHERE id=$2',[tickets,event.id]); await client.query('COMMIT'); res.status(201).json(result.rows[0]);
    }catch(e){await client.query('ROLLBACK');next(e);}finally{client.release();}
  });
  app.get('/api/bookings/me',auth,async(req,res,next)=>{try{const {rows}=await pool.query(`SELECT b.id,b.tickets,b.total_price::float AS "totalPrice",b.booked_at AS "bookedAt",b.status,e.id AS "eventId",e.code,e.name,e.venue,e.category,e.starts_at AS "startsAt" FROM bookings b JOIN events e ON e.id=b.event_id WHERE b.user_id=$1 ORDER BY b.booked_at DESC`,[req.user.id]);res.json(rows);}catch(e){next(e);}});
  app.post('/api/bookings/:id/cancel',auth,async(req,res,next)=>{
    const client=await pool.connect(); try{await client.query('BEGIN');const {rows}=await client.query('SELECT b.*,e.starts_at FROM bookings b JOIN events e ON e.id=b.event_id WHERE b.id=$1 FOR UPDATE OF b,e',[req.params.id]);const b=rows[0];if(!b)throw new HttpError(404,'Booking not found.');if(String(b.user_id)!==String(req.user.id))throw new HttpError(403,'You can only cancel your own bookings.');if(b.status==='cancelled')throw new HttpError(409,'This booking has already been cancelled.');if(new Date(b.starts_at)<=new Date())throw new HttpError(400,'Bookings can only be cancelled before the event starts.');await client.query("UPDATE bookings SET status='cancelled' WHERE id=$1",[b.id]);await client.query('UPDATE events SET seats_available=seats_available+$1 WHERE id=$2',[b.tickets,b.event_id]);await client.query('COMMIT');res.json({id:b.id,status:'cancelled'});}catch(e){await client.query('ROLLBACK');next(e);}finally{client.release();}
  });
  app.use((_req, res) => res.status(404).json({ error:'Route not found.' }));
  app.use((error,_req,res,_next)=>{ if(error instanceof HttpError) return res.status(error.status).json({error:error.message}); if(error.type==='entity.parse.failed')return res.status(400).json({error:'Request body must contain valid JSON.'});if(error.status===413)return res.status(413).json({error:'Request body is too large.'});console.error(error);return res.status(500).json({error:'Something went wrong. Please try again.'}); });
  return app;
}

function sameSecret(candidate: string, expected: string): boolean {
  const left = Buffer.from(candidate);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}
