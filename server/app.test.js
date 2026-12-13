import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from './app.js';
import { signAccessToken } from './security.js';

const secret = 'test-only-secret-that-is-long-enough-for-jwt';
const userToken = () => signAccessToken('5', secret);
const session = token => `session=${token}`;
// Answers the auth middleware's user lookup, then hands every other query to the test.
const withUser = query => ({ query: async (sql, params) => sql.startsWith('SELECT id, name, email, role, token_version FROM users') ? { rows:[{ id:'5', name:'Sam', email:'sam@example.com', role:'user', token_version:0 }] } : query(sql, params) });

test('health endpoint does not require authentication', async () => {
  const app = createApp({ query: async () => { throw new Error('database should not be queried'); } }, { jwtSecret: secret });
  const response = await request(app).get('/api/health');
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { status:'ok' });
});

test('protected booking endpoint rejects a missing token', async () => {
  const app = createApp({ query: async () => { throw new Error('database should not be queried'); } }, { jwtSecret: secret });
  const response = await request(app).post('/api/events/1/book').send({ tickets:1 });
  assert.equal(response.status, 401);
  assert.match(response.body.error, /log in/);
});

test('registration promotes an account only with the private bootstrap code', async () => {
  const app = createApp({ query: async (_sql, params) => ({ rows:[{ id:'9', name:params[0], email:params[1], role:params[3] }] }) }, { jwtSecret: secret, adminBootstrapToken:'private-test-bootstrap-code' });
  const regular = await request(app).post('/api/auth/register').send({ name:'Rae', email:'rae@example.com', password:'safe-password' });
  assert.equal(regular.status, 201);
  assert.equal(regular.body.user.role, 'user');
  assert.equal(regular.body.token, undefined);
  assert.match(regular.headers['set-cookie'][0], /HttpOnly/);
  const admin = await request(app).post('/api/auth/register').send({ name:'Dev', email:'dev@example.com', password:'safe-password', adminKey:'private-test-bootstrap-code' });
  assert.equal(admin.status, 201);
  assert.equal(admin.body.user.role, 'admin');
  const wrong = await request(app).post('/api/auth/register').send({ name:'Pat', email:'pat@example.com', password:'safe-password', adminKey:'wrong' });
  assert.equal(wrong.body.user.role, 'user');
});

test('search returns a clear 400 for invalid filters without querying PostgreSQL', async () => {
  const app = createApp(withUser(async () => { throw new Error('invalid filter reached PostgreSQL'); }), { jwtSecret: secret });
  const response = await request(app).get('/api/events/search?minPrice=abc').set('Cookie', session(userToken()));
  assert.equal(response.status, 400);
  assert.match(response.body.error, /minPrice/);
});

test('search date end includes the full selected calendar day', async () => {
  let queryText; let values;
  const app = createApp(withUser(async (sql, params) => { queryText=sql; values=params; return { rows:[] }; }), { jwtSecret: secret });
  const response = await request(app).get('/api/events/search?to=2027-04-10').set('Cookie', session(userToken()));
  assert.equal(response.status, 200);
  assert.match(queryText, /starts_at < \(\$1::date \+ INTERVAL '1 day'\)/);
  assert.deepEqual(values, ['2027-04-10']);
});

test('malformed JSON and invalid IDs return client errors', async () => {
  const app = createApp({ query: async () => ({ rows:[] }) }, { jwtSecret: secret });
  const malformed = await request(app).post('/api/auth/register').set('Content-Type','application/json').send('{');
  assert.equal(malformed.status, 400);
  const invalidId = await request(app).delete('/api/events/abc');
  assert.equal(invalidId.status, 400);
});

test('admins can edit a mostly booked event: seatsAvailable is the remaining seats, not capacity', async () => {
  const calls=[];
  const client={
    async query(sql){calls.push(sql);if(sql.startsWith('SELECT id FROM events'))return{rowCount:1,rows:[{id:'1'}]};if(sql.startsWith('SELECT COALESCE'))return{rowCount:1,rows:[{tickets:8}]};if(sql.startsWith('UPDATE events'))return{rowCount:1,rows:[{id:'1',name:'Show (fixed typo)',seatsAvailable:2}]};return{rowCount:0,rows:[]};},
    release(){}
  };
  const pool={query:async()=>({rows:[{id:'7',name:'Admin',email:'admin@example.com',role:'admin'}]}),connect:async()=>client};
  const app=createApp(pool,{jwtSecret:secret});
  const response=await request(app).put('/api/events/1').set('Cookie',session(signAccessToken('7',secret))).send({code:'EV-1',name:'Show (fixed typo)',venue:'Hall',category:'concert',startsAt:'2027-05-01T20:00:00.000Z',price:10,seatsAvailable:2});
  assert.equal(response.status,200);
  assert.ok(calls.includes('COMMIT'));
});

test('events with booking records cannot be deleted', async () => {
  const pool={query:async(sql)=>{if(sql.startsWith('SELECT id'))return{rows:[{id:'7',role:'admin'}]};const error=new Error('foreign key');error.code='23503';throw error;}};
  const app=createApp(pool,{jwtSecret:secret});
  const token=signAccessToken('7',secret);
  const response=await request(app).delete('/api/events/1').set('Cookie',session(token));
  assert.equal(response.status,409);
  assert.match(response.body.error,/has bookings/);
});

test('event listing and search are public', async () => {
  const app = createApp({ query: async () => ({ rows:[] }) }, { jwtSecret: secret });
  for (const path of ['/api/events', '/api/events/search?q=jazz', '/api/events/1']) assert.equal((await request(app).get(path)).status, 200, path);
});

test('responses carry security headers and hide the framework', async () => {
  const app = createApp({ query: async () => ({ rows:[] }) }, { jwtSecret: secret });
  const response = await request(app).get('/api/health');
  assert.equal(response.headers['x-powered-by'], undefined);
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.equal(response.headers['x-frame-options'], 'DENY');
});

test('CORS only allows the configured frontend origin', async () => {
  const app = createApp({ query: async () => ({ rows:[] }) }, { jwtSecret: secret, allowedOrigins: ['http://localhost:5173'] });
  const evil = await request(app).get('/api/health').set('Origin', 'https://evil.example');
  assert.equal(evil.headers['access-control-allow-origin'], undefined);
  const ok = await request(app).get('/api/health').set('Origin', 'http://localhost:5173');
  assert.equal(ok.headers['access-control-allow-origin'], 'http://localhost:5173');
});

test('auth endpoints are rate limited per client', async () => {
  const app = createApp({ query: async () => ({ rows:[] }) }, { jwtSecret: secret, rateLimits: { auth: { windowMs: 60_000, max: 2 } } });
  for (let i = 0; i < 2; i++) assert.equal((await request(app).post('/api/auth/login').send({ email:'a@b.co', password:'wrong-pass' })).status, 401);
  const blocked = await request(app).post('/api/auth/login').send({ email:'a@b.co', password:'wrong-pass' });
  assert.equal(blocked.status, 429);
  assert.ok(blocked.headers['retry-after']);
});

test('the whole API is rate limited', async () => {
  const app = createApp({ query: async () => ({ rows:[] }) }, { jwtSecret: secret, rateLimits: { api: { windowMs: 60_000, max: 3 } } });
  for (let i = 0; i < 3; i++) assert.equal((await request(app).get('/api/health')).status, 200);
  assert.equal((await request(app).get('/api/health')).status, 429);
});

test('a locked account gets the same generic response as an incorrect password', async () => {
  const lockedUntil = new Date(Date.now() + 10 * 60_000).toISOString();
  const app = createApp({ query: async () => ({ rows:[{ id:'3', name:'Lu', email:'lu@example.com', role:'user', password_hash:'x', failed_login_attempts:0, locked_until:lockedUntil }] }) }, { jwtSecret: secret });
  const response = await request(app).post('/api/auth/login').send({ email:'lu@example.com', password:'password123' });
  assert.equal(response.status, 401);
  assert.equal(response.body.error, 'Email or password is incorrect.');
});

test('tokens without the expected issuer and audience are rejected', async () => {
  const app = createApp(withUser(async () => ({ rows:[] })), { jwtSecret: secret });
  const legacy = jwt.sign({ sub:'5' }, secret);
  assert.equal((await request(app).get('/api/auth/me').set('Cookie', session(legacy))).status, 401);
  assert.equal((await request(app).get('/api/auth/me').set('Cookie', session(userToken()))).status, 200);
});

test('search treats % and _ in the text query literally', async () => {
  let values;
  const app = createApp(withUser(async (_sql, params) => { values = params; return { rows:[] }; }), { jwtSecret: secret });
  await request(app).get('/api/events/search?q=100%25_off').set('Cookie', session(userToken()));
  assert.deepEqual(values, ['100\\%\\_off']);
});
