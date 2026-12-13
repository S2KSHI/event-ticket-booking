import 'dotenv/config';
import { pool, initializeDatabase } from './db.ts';

await initializeDatabase();
const events = [
  ['GTH-001','After Hours: Live Sessions','The Glasshouse','concert','2027-02-12T20:00:00+05:30',38,84,'An intimate night of live music and good company.'],
  ['GTH-002','Frontend Futures Summit','Convention Hall B','conference','2027-02-21T09:30:00+05:30',62,320,'A full day of talks on React, performance and design systems.'],
  ['GTH-003','The Shape of Things','Northline Playhouse','theatre','2027-03-04T18:00:00+05:30',18,56,'A new two-act play about memory, family and moving house.'],
  ['GTH-004','City Derby: Final','Riverside Stadium','sports','2027-03-10T19:00:00+05:30',24,1100,'The season decider under the lights.'],
  ['GTH-005','Cloud & Data Conf','Tech Park Auditorium','conference','2027-03-19T10:00:00+05:30',30,145,'Hands-on sessions on PostgreSQL, Docker and scaling APIs.'],
  ['GTH-006','Little City Jazz Club','The Marlowe','concert','2027-04-02T20:30:00+05:30',42,68,'A full band, warm lights, and a proper night out.']
];
for (const event of events) await pool.query(`INSERT INTO events(code,name,venue,category,starts_at,price,seats_available,description) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(code) DO NOTHING`, event);
console.log(`Seeded ${events.length} example events (existing event codes were left alone).`);
await pool.end();
