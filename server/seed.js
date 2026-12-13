import 'dotenv/config';
import { pool, initializeDatabase } from './db.js';

await initializeDatabase();
const events = [
  ['GTH-001','After Hours: Live Sessions','The Glasshouse','Music','2027-02-12T20:00:00-05:00',38,84,'An intimate night of live music and good company.'],
  ['GTH-002','Sunday Table: Winter Edition','Juniper Kitchen','Food & drink','2027-02-21T17:30:00-05:00',62,32,'A long-table dinner celebrating local seasonal cooking.'],
  ['GTH-003','The Shape of Things','Northline Gallery','Arts','2027-03-04T18:00:00-05:00',18,56,'A late opening, a new collection, and a little room to wander.'],
  ['GTH-004','Ideas After Dark','The Lantern Room','Talks','2027-03-10T19:00:00-05:00',24,110,'Three curious minds, one good conversation.'],
  ['GTH-005','Soft Focus: Dance Floor','Room 27','Nightlife','2027-03-19T21:00:00-05:00',30,145,'A no-pressure dance party with your favorite local selectors.'],
  ['GTH-006','Little City Jazz Club','The Marlowe','Music','2027-04-02T20:30:00-05:00',42,68,'A full band, warm lights, and a proper night out.']
];
for (const event of events) await pool.query(`INSERT INTO events(code,name,venue,category,starts_at,price,seats_available,description) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(code) DO NOTHING`, event);
console.log(`Seeded ${events.length} example events (existing event codes were left alone).`);
await pool.end();
