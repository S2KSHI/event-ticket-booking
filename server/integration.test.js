// End-to-end API tests against a real PostgreSQL database (the Docker Compose service).
// Uses TEST_DATABASE_URL, or the local Compose test database by default. Skips when PostgreSQL is not reachable.
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import request from 'supertest';
import { createApp } from './app.js';

const url = process.env.TEST_DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/ticket_booking_test';
const pool = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 2000 });
const adminBootstrapToken = 'integration-admin-bootstrap-code';
const app = createApp(pool, {
  jwtSecret: 'integration-test-secret-at-least-32-chars', adminBootstrapToken, bcryptRounds: 4,
  rateLimits: { api: { max: 100_000 }, auth: { max: 100_000 } }, // rate limiting has its own unit tests
});
const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString();

let available = true;
try { await pool.query('SELECT 1'); } catch { available = false; }
const it = (name, fn) => test(name, { skip: available ? false : `PostgreSQL not reachable at ${url.replace(/\/\/.*@/, '//***@')}` }, fn);

let admin, alice, bob;
const register = async (name, adminKey) => {
  const res = await request(app).post('/api/auth/register').send({ name, email: `${name.toLowerCase()}@example.com`, password: 'password123', adminKey });
  assert.equal(res.status, 201);
  return `Bearer ${res.body.token}`;
};
const createEvent = async (overrides = {}) => {
  const res = await request(app).post('/api/events').set('Authorization', admin)
    .send({ code: 'EVT-100', name: 'Rock Night', venue: 'Arena', category: 'concert', startsAt: tomorrow(), price: 25.5, seatsAvailable: 10, ...overrides });
  return res;
};
const seatsOf = async id => (await request(app).get(`/api/events/${id}`).set('Authorization', alice)).body.seatsAvailable;

before(async () => {
  if (!available) return;
  await pool.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
});
beforeEach(async () => {
  if (!available) return;
  await pool.query('TRUNCATE bookings, events, users RESTART IDENTITY CASCADE');
  admin = await register('Admin', adminBootstrapToken);
  alice = await register('Alice');
  bob = await register('Bob');
});
after(() => pool.end());

it('login returns a token for valid credentials and rejects a wrong password', async () => {
  const ok = await request(app).post('/api/auth/login').send({ email: 'alice@example.com', password: 'password123' });
  assert.equal(ok.status, 200);
  assert.ok(ok.body.token);
  const bad = await request(app).post('/api/auth/login').send({ email: 'alice@example.com', password: 'wrong-password' });
  assert.equal(bad.status, 401);
});

it('five wrong passwords lock the account, even against the right password', async () => {
  for (let i = 0; i < 4; i++) {
    assert.equal((await request(app).post('/api/auth/login').send({ email: 'bob@example.com', password: 'not-his-password' })).status, 401);
  }
  const fifth = await request(app).post('/api/auth/login').send({ email: 'bob@example.com', password: 'not-his-password' });
  assert.equal(fifth.status, 423);
  const correct = await request(app).post('/api/auth/login').send({ email: 'bob@example.com', password: 'password123' });
  assert.equal(correct.status, 423, 'locked accounts refuse even the correct password');

  await pool.query("UPDATE users SET locked_until = NOW() - INTERVAL '1 second' WHERE email = 'bob@example.com'");
  const afterLock = await request(app).post('/api/auth/login').send({ email: 'bob@example.com', password: 'password123' });
  assert.equal(afterLock.status, 200);
});

it('passwords are stored only as bcrypt hashes', async () => {
  const { rows } = await pool.query("SELECT password_hash FROM users WHERE email = 'alice@example.com'");
  assert.match(rows[0].password_hash, /^\$2[aby]\$/);
  assert.ok(!rows[0].password_hash.includes('password123'));
});

it('only admins can create, update and delete events', async () => {
  const denied = await request(app).post('/api/events').set('Authorization', alice)
    .send({ code: 'X-1', name: 'X', venue: 'Y', category: 'sports', startsAt: tomorrow(), price: 1, seatsAvailable: 1 });
  assert.equal(denied.status, 403);
  const created = await createEvent();
  assert.equal(created.status, 201);
  const updated = await request(app).put(`/api/events/${created.body.id}`).set('Authorization', admin)
    .send({ ...created.body, name: 'Rock Night II' });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.name, 'Rock Night II');
  const removed = await request(app).delete(`/api/events/${created.body.id}`).set('Authorization', admin);
  assert.equal(removed.status, 204);
});

it('an admin can rename an event after most of its seats are booked', async () => {
  const { body: event } = await createEvent();
  await request(app).post(`/api/events/${event.id}/book`).set('Authorization', alice).send({ tickets: 8 });
  const res = await request(app).put(`/api/events/${event.id}`).set('Authorization', admin).send({ ...event, name: 'Rock Night (moved indoors)', seatsAvailable: 2 });
  assert.equal(res.status, 200);
  assert.equal(res.body.seatsAvailable, 2);
});

it('rejects a duplicate event code on create and on update', async () => {
  await createEvent();
  const duplicate = await createEvent({ name: 'Copy' });
  assert.equal(duplicate.status, 409);
  assert.match(duplicate.body.error, /event code is already in use/);
  const other = await createEvent({ code: 'EVT-200' });
  const clash = await request(app).put(`/api/events/${other.body.id}`).set('Authorization', admin).send({ ...other.body, code: 'EVT-100' });
  assert.equal(clash.status, 409);
});

it('booking reduces seats and stores the total price at booking time', async () => {
  const { body: event } = await createEvent();
  const res = await request(app).post(`/api/events/${event.id}/book`).set('Authorization', alice).send({ tickets: 2 });
  assert.equal(res.status, 201);
  assert.equal(res.body.tickets, 2);
  assert.equal(res.body.totalPrice, 51);
  assert.equal(res.body.status, 'confirmed');
  assert.ok(res.body.bookedAt);
  assert.equal(await seatsOf(event.id), 8);

  await request(app).put(`/api/events/${event.id}`).set('Authorization', admin).send({ ...event, price: 99, seatsAvailable: 8 });
  const mine = await request(app).get('/api/bookings/me').set('Authorization', alice);
  assert.equal(mine.body[0].totalPrice, 51, 'a later price change must not alter an existing booking');
});

it('invalid ticket requests are rejected and leave seats unchanged', async () => {
  const { body: event } = await createEvent({ seatsAvailable: 3 });
  for (const tickets of [0, -2, 1.5, '2', 4]) {
    const res = await request(app).post(`/api/events/${event.id}/book`).set('Authorization', alice).send({ tickets });
    assert.ok([400, 409].includes(res.status), `tickets=${tickets} gave ${res.status}`);
  }
  assert.equal(await seatsOf(event.id), 3);
});

it('events that have already started cannot be booked', async () => {
  const { rows } = await pool.query("INSERT INTO events(code,name,venue,category,starts_at,price,seats_available) VALUES('OLD-1','Past','Hall','theatre',NOW() - INTERVAL '1 hour',10,5) RETURNING id");
  const res = await request(app).post(`/api/events/${rows[0].id}/book`).set('Authorization', alice).send({ tickets: 1 });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /already started/);
});

it('only the owner can cancel, cancelling returns seats, and a booking cannot be cancelled twice', async () => {
  const { body: event } = await createEvent();
  const { body: booking } = await request(app).post(`/api/events/${event.id}/book`).set('Authorization', alice).send({ tickets: 4 });
  assert.equal(await seatsOf(event.id), 6);

  const stranger = await request(app).post(`/api/bookings/${booking.id}/cancel`).set('Authorization', bob);
  assert.equal(stranger.status, 403);
  const cancelled = await request(app).post(`/api/bookings/${booking.id}/cancel`).set('Authorization', alice);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.status, 'cancelled');
  assert.equal(await seatsOf(event.id), 10);
  const again = await request(app).post(`/api/bookings/${booking.id}/cancel`).set('Authorization', alice);
  assert.equal(again.status, 409);
  assert.equal(await seatsOf(event.id), 10);
});

it('bookings cannot be cancelled once the event has started', async () => {
  const { body: event } = await createEvent();
  const { body: booking } = await request(app).post(`/api/events/${event.id}/book`).set('Authorization', alice).send({ tickets: 1 });
  await pool.query("UPDATE events SET starts_at = NOW() - INTERVAL '1 minute' WHERE id = $1", [event.id]);
  const res = await request(app).post(`/api/bookings/${booking.id}/cancel`).set('Authorization', alice);
  assert.equal(res.status, 400);
});

it('admins can add seats; regular users cannot', async () => {
  const { body: event } = await createEvent();
  assert.equal((await request(app).post(`/api/events/${event.id}/add-seats`).set('Authorization', alice).send({ seats: 50 })).status, 403);
  const res = await request(app).post(`/api/events/${event.id}/add-seats`).set('Authorization', admin).send({ seats: 50 });
  assert.equal(res.status, 200);
  assert.equal(res.body.seatsAvailable, 60);
});

it('search filters by name, venue, category, date range and price range', async () => {
  await createEvent({ code: 'A', name: 'Jazz Evening', venue: 'Blue Hall', category: 'concert', price: 20 });
  await createEvent({ code: 'B', name: 'DevConf', venue: 'Expo Centre', category: 'conference', price: 150, startsAt: new Date(Date.now() + 40 * 86_400_000).toISOString() });
  await createEvent({ code: 'C', name: 'Cup Final', venue: 'Blue Stadium', category: 'sports', price: 60 });
  const codes = async qs => (await request(app).get(`/api/events/search?${qs}`).set('Authorization', alice)).body.map(e => e.code).sort();
  assert.deepEqual(await codes('q=jazz'), ['A']);
  assert.deepEqual(await codes('q=blue'), ['A', 'C']);
  assert.deepEqual(await codes('category=conference'), ['B']);
  assert.deepEqual(await codes('minPrice=50&maxPrice=100'), ['C']);
  const in30Days = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  assert.deepEqual(await codes(`to=${in30Days}`), ['A', 'C']);
});
