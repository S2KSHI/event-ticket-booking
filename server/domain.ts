import type { Category, EventInput, RegistrationInput, SearchFilters } from './types.ts';

/** An error that maps directly to an HTTP status code and a user-facing message. */
export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export const CATEGORIES: readonly Category[] = Object.freeze(['concert', 'conference', 'sports', 'theatre']);
const categoryMessage = `category must be one of: ${CATEGORIES.join(', ')}.`;

/** Maximum lengths for free-text fields, so a single request cannot store unbounded data. */
const EVENT_TEXT_LIMITS = Object.freeze({ code: 40, name: 150, venue: 150, description: 2000, imageUrl: 2048 });

export function validateTicketRequest(tickets: unknown, seatsAvailable: number, startsAt: string | Date, now: Date = new Date()): asserts tickets is number {
  if (!Number.isSafeInteger(tickets) || tickets < 1 || tickets > 2_147_483_647) throw new HttpError(400, 'Tickets must be a whole number of at least 1.');
  if (new Date(startsAt) <= now) throw new HttpError(400, 'This event has already started and cannot be booked.');
  if (tickets > seatsAvailable) throw new HttpError(409, `Only ${seatsAvailable} seat${seatsAvailable === 1 ? '' : 's'} remain.`);
}

export function validateEvent(input: unknown): asserts input is EventInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'An event object is required.');
  const required = ['code', 'name', 'venue', 'category', 'startsAt'];
  for (const field of required) if (typeof input[field] !== 'string' || !input[field].trim()) throw new HttpError(400, `${field} is required.`);
  for (const [field, max] of Object.entries(EVENT_TEXT_LIMITS)) {
    if (input[field] !== undefined && input[field] !== null && typeof input[field] !== 'string') throw new HttpError(400, `${field} must be text.`);
    if (typeof input[field] === 'string' && input[field].trim().length > max) throw new HttpError(400, `${field} must be at most ${max} characters.`);
  }
  if (input.imageUrl && !/^https?:\/\/[^\s]+$/i.test(input.imageUrl.trim())) throw new HttpError(400, 'imageUrl must be an http(s) URL.');
  if (!CATEGORIES.includes(input.category.trim().toLowerCase())) throw new HttpError(400, categoryMessage);
  if (typeof input.price !== 'number' || !Number.isFinite(input.price) || input.price < 0 || input.price > 99_999_999.99) throw new HttpError(400, 'Price must be a number between 0 and 99,999,999.99.');
  if (!Number.isSafeInteger(input.seatsAvailable) || input.seatsAvailable < 0 || input.seatsAvailable > 2_147_483_647) throw new HttpError(400, 'Seats available must be a whole number between 0 and 2,147,483,647.');
  if (!Number.isFinite(new Date(input.startsAt).getTime())) throw new HttpError(400, 'A valid event date and time is required.');
}

export function validateSearchFilters(query: Record<string, unknown> & SearchFilters): void {
  for (const field of ['q', 'category', 'from', 'to', 'minPrice', 'maxPrice']) {
    if (query[field] !== undefined && typeof query[field] !== 'string') throw new HttpError(400, `${field} must be supplied once as a string.`);
  }
  if (query.category && !CATEGORIES.includes(query.category.toLowerCase())) throw new HttpError(400, categoryMessage);
  for (const field of ['from', 'to']) {
    if (query[field]) {
      const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(query[field]);
      const parsed = Date.parse(dateOnly ? `${query[field]}T00:00:00.000Z` : query[field]);
      const valid = Number.isFinite(parsed) && (!dateOnly || new Date(parsed).toISOString().slice(0, 10) === query[field]);
      if (!valid) throw new HttpError(400, `${field} must be a valid date or date-time.`);
    }
  }
  for (const field of ['minPrice', 'maxPrice']) {
    if (query[field] !== undefined && (!Number.isFinite(Number(query[field])) || Number(query[field]) < 0)) throw new HttpError(400, `${field} must be a non-negative number.`);
  }
  if (query.minPrice !== undefined && query.maxPrice !== undefined && Number(query.minPrice) > Number(query.maxPrice)) throw new HttpError(400, 'minPrice cannot be greater than maxPrice.');
}

export function validateRegistration({ name, email, password }: RegistrationInput): void {
  if (typeof name !== 'string' || !name.trim()) throw new HttpError(400, 'Name is required.');
  if (name.trim().length > 100) throw new HttpError(400, 'Name must be at most 100 characters.');
  if (typeof email !== 'string' || email.trim().length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) throw new HttpError(400, 'A valid email address is required.');
  if (typeof password !== 'string' || password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters.');
  if (Buffer.byteLength(password, 'utf8') > 72) throw new HttpError(400, 'Password must be no more than 72 UTF-8 bytes.');
}
