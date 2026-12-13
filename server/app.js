import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { timingSafeEqual } from 'node:crypto';
import { HttpError, validateEvent, validateTicketRequest, validateSearchFilters, validateRegistration } from './domain.js';

const eventFields = `id, code, name, venue, category, starts_at AS "startsAt", price::float AS price,
  seats_available AS "seatsAvailable", description, image_url AS "imageUrl"`;

export function createApp(pool, { jwtSecret = process.env.JWT_SECRET, adminBootstrapToken = process.env.ADMIN_BOOTSTRAP_TOKEN } = {}) {
  const app = express();
  app.use(cors({ origin: process.env.CLIENT_ORIGIN || true }));
  app.use(express.json());
  app.param('id', (req, _res, next, id) => {
    if (!/^[1-9]\d{0,18}$/.test(id) || BigInt(id) > 9_223_372_036_854_775_807n) return next(new HttpError(400, 'ID must be a positive integer.'));
    next();
  });

  const auth = async (req, _res, next) => {
    try {
      const token = req.headers.authorization?.replace(/^Bearer\s+/i, '');
      if (!token) throw new HttpError(401, 'Please log in to continue.');
      const claims = jwt.verify(token, jwtSecret);
      const { rows } = await pool.query('SELECT id, name, email, role FROM users WHERE id = $1', [claims.sub]);
      if (!rows[0]) throw new HttpError(401, 'Your session is no longer valid.');
      req.user = rows[0]; next();
    } catch (error) { next(error instanceof jwt.JsonWebTokenError ? new HttpError(401, 'Please log in to continue.') : error); }
  };
  const admin = (req, _res, next) => req.user.role === 'admin' ? next() : next(new HttpError(403, 'Admin access is required.'));

  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
  app.post('/api/auth/register', async (req, res, next) => {
    try {
      const { name, email, password, adminKey } = req.body || {};
      validateRegistration({ name, email, password });
      const role = adminBootstrapToken && typeof adminKey === 'string' && sameSecret(adminKey, adminBootstrapToken) ? 'admin' : 'user';
      const { rows } = await pool.query('INSERT INTO users(name,email,password_hash,role) VALUES($1,$2,$3,$4) RETURNING id,name,email,role', [name.trim(), email.trim().toLowerCase(), await bcrypt.hash(password, 10), role]);
      const user = rows[0];
      res.status(201).json({ user, token: jwt.sign({ sub: String(user.id) }, jwtSecret, { expiresIn: '7d' }) });
    } catch (error) { next(error.code === '23505' ? new HttpError(409, 'An account with this email already exists.') : error); }
  });
  app.post('/api/auth/login', async (req, res, next) => {
    try {
      const { email, password } = req.body || {};
      if (typeof email !== 'string' || !email.trim() || typeof password !== 'string') throw new HttpError(400, 'Email and password are required.');
      const { rows } = await pool.query('SELECT id,name,email,role,password_hash FROM users WHERE email=$1', [String(email || '').trim().toLowerCase()]);
      if (!rows[0] || !await bcrypt.compare(password || '', rows[0].password_hash)) throw new HttpError(401, 'Email or password is incorrect.');
      const { password_hash, ...user } = rows[0];
      res.json({ user, token: jwt.sign({ sub: String(user.id) }, jwtSecret, { expiresIn: '7d' }) });
    } catch (error) { next(error); }
  });
  app.get('/api/auth/me', auth, (req, res) => res.json(req.user));

  app.get(['/api/events', '/api/events/search'], auth, async (req, res, next) => {
    try {
      const { q, category, from, to, minPrice, maxPrice } = req.query;
      validateSearchFilters(req.query);
      const where = ['starts_at > NOW()']; const params = [];
      const add = (condition, value) => { params.push(value); where.push(condition.replace('?', `$${params.length}`)); };
      if (q) { params.push(q); const ix = params.length; where.push(`(name ILIKE '%' || $${ix} || '%' OR venue ILIKE '%' || $${ix} || '%' OR category ILIKE '%' || $${ix} || '%')`); }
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
      const reserved = await client.query("SELECT COALESCE(SUM(tickets), 0)::int AS tickets FROM bookings WHERE event_id=$1 AND status='confirmed'", [req.params.id]);
      if (Number(e.seatsAvailable) < reserved.rows[0].tickets) throw new HttpError(409, `Seats available cannot be lower than the ${reserved.rows[0].tickets} confirmed tickets.`);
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

function sameSecret(candidate, expected) {
  const left = Buffer.from(candidate);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}
