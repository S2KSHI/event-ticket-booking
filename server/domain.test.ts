import test from 'node:test';
import assert from 'node:assert/strict';
import { HttpError, CATEGORIES, validateEvent, validateTicketRequest, validateSearchFilters, validateRegistration } from './domain.ts';

const future = new Date(Date.now() + 86_400_000).toISOString();
test('accepts a valid ticket count within available seats', () => assert.doesNotThrow(() => validateTicketRequest(2, 4, future)));
test('rejects fractional and non-positive ticket counts', () => {
  for (const tickets of [0, -1, 1.5, '2']) assert.throws(() => validateTicketRequest(tickets, 4, future), e => e instanceof HttpError && e.status === 400);
});
test('rejects booking more tickets than the available seats', () => assert.throws(() => validateTicketRequest(3, 2, future), /Only 2 seats remain/));
test('rejects events that have already started', () => assert.throws(() => validateTicketRequest(1, 3, new Date(Date.now() - 1000).toISOString()), /already started/));
test('requires an event code, valid price, and whole non-negative seat count', () => {
  const good = { code:'EVT-01', name:'Live', venue:'Hall', category:'concert', startsAt:future, price:20, seatsAvailable:5 };
  assert.doesNotThrow(() => validateEvent(good));
  assert.throws(() => validateEvent({...good, code:''}), /code is required/);
  assert.throws(() => validateEvent({...good, price:-1}), /Price must/);
  assert.throws(() => validateEvent({...good, seatsAvailable:1.2}), /whole number/);
});
test('accepts only the concert, conference, sports and theatre categories', () => {
  const base = { code:'EVT-02', name:'Live', venue:'Hall', startsAt:future, price:20, seatsAvailable:5 };
  for (const category of CATEGORIES) assert.doesNotThrow(() => validateEvent({ ...base, category }));
  assert.deepEqual(CATEGORIES, ['concert', 'conference', 'sports', 'theatre']);
  assert.throws(() => validateEvent({ ...base, category:'Music' }), e => e.status === 400 && /concert, conference, sports, theatre/.test(e.message));
});
test('search rejects an unknown category filter', () => {
  assert.throws(() => validateSearchFilters({ category:'Nightlife' }), /category must be one of/);
});
test('rejects unsafe ticket and seat counts before the database can overflow', () => {
  assert.throws(() => validateTicketRequest(2_147_483_648, 3_000_000_000, future), /whole number/);
  assert.throws(() => validateEvent({ code:'X', name:'X', venue:'X', category:'sports', startsAt:future, price:1, seatsAvailable:2_147_483_648 }), /Seats available/);
});
test('validates search ranges and rejects malformed or repeated filters', () => {
  assert.doesNotThrow(() => validateSearchFilters({ from:'2027-01-01', to:'2027-01-31', minPrice:'0', maxPrice:'25' }));
  assert.throws(() => validateSearchFilters({ from:'not-a-date' }), /valid date/);
  assert.throws(() => validateSearchFilters({ to:'2027-02-30' }), /valid date/);
  assert.throws(() => validateSearchFilters({ minPrice:'30', maxPrice:'2' }), /minPrice cannot/);
  assert.throws(() => validateSearchFilters({ q:['one','two'] }), /supplied once/);
});
test('registration validates field types and rejects malformed email addresses', () => {
  assert.doesNotThrow(() => validateRegistration({ name:'Sam', email:'sam@example.com', password:'password123' }));
  assert.throws(() => validateRegistration({ name:'Sam', email:4, password:'password123' }), /valid email/);
  assert.throws(() => validateRegistration({ name:'Sam', email:'sam@example.com', password:'short' }), /at least 8/);
  assert.throws(() => validateRegistration({ name:'Sam', email:'sam@example.com', password:'a'.repeat(73) }), /72 UTF-8 bytes/);
});
test('event text fields have length limits and image URLs must be http(s)', () => {
  const good = { code:'EVT-03', name:'Live', venue:'Hall', category:'concert', startsAt:future, price:20, seatsAvailable:5 };
  assert.throws(() => validateEvent({ ...good, name:'x'.repeat(151) }), /name must be at most 150/);
  assert.throws(() => validateEvent({ ...good, code:'x'.repeat(41) }), /code must be at most 40/);
  assert.throws(() => validateEvent({ ...good, description:'x'.repeat(2001) }), /description must be at most 2000/);
  assert.throws(() => validateEvent({ ...good, imageUrl:'javascript:alert(1)' }), /imageUrl must be an http/);
  assert.doesNotThrow(() => validateEvent({ ...good, imageUrl:'https://example.com/a.jpg', description:'Fine' }));
});
test('registration limits name and email length', () => {
  assert.throws(() => validateRegistration({ name:'x'.repeat(101), email:'a@b.co', password:'password123' }), /Name must be at most 100/);
  assert.throws(() => validateRegistration({ name:'Sam', email:`${'a'.repeat(250)}@b.co`, password:'password123' }), /valid email/);
});
