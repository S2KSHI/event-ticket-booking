# Gather — Event Ticket Booking

Gather is a full-stack event discovery and ticket booking app. The React single-page app lets signed-in users browse upcoming events, search by event name, venue, or category, create an account, book tickets, and manage cancellations. Admins can publish events and add seats. The REST API uses PostgreSQL for durable storage and enforces booking rules inside database transactions.

## Stack

- **TypeScript** on Node.js 22.18+ (runs `.ts` natively via type stripping — no build step) with Express 5 REST API
- PostgreSQL 17 database
- React 19, Vite, Tailwind CSS 4
- JWT sessions and bcrypt password hashing
- Node's built-in test runner

## Run locally

1. Install Node.js 22.18+ (24 recommended) and Docker Desktop (or use an existing PostgreSQL 14+ database). Make sure Docker Desktop is open and its engine says **Running**.
2. Copy `.env.example` to `.env`. Replace `JWT_SECRET` and `ADMIN_BOOTSTRAP_TOKEN` with private random values (each at least 32 characters). You can generate one locally with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`. The example database URL matches the included local Compose service. Keep `.env` private; it is ignored by Git.
3. Install packages: `npm.cmd install` in PowerShell (PowerShell may block the `npm.ps1` wrapper).
4. Start PostgreSQL in Docker Desktop: `docker compose up -d --wait postgres`. The first run downloads the database image and can take a while on a slow connection. Data is stored in the named Docker volume `ticket-booking-data`, so it survives restarts and `docker compose down`; only `docker compose down -v` deletes it. On first start, `docker/initdb` also creates a separate `ticket_booking_test` database for the integration tests.
5. Create the tables and add sample events: `npm.cmd run seed`
6. Start the API and frontend: `npm.cmd run dev`
7. Open [http://localhost:5173](http://localhost:5173). The API listens on port 4000; Vite proxies `/api` requests to it.

For an existing PostgreSQL instance, set `DATABASE_URL` in `.env`. On first API start, the server creates the schema automatically. `npm.cmd run seed` can be run again safely; it leaves matching event codes unchanged.

To create an admin, register with the `ADMIN_BOOTSTRAP_TOKEN` value in the optional admin code field. You can read it from your local `.env`; do not paste it into chat or commit it. Keep it private and rotate it after creating the admin account. Registrations without the correct code receive the regular user role.

## API

All routes are under `/api`. Authenticated routes accept `Authorization: Bearer <token>`.

| Method and route | Purpose |
| --- | --- |
| `POST /auth/register`, `POST /auth/login` | Register or log in; returns user and token |
| `GET /auth/me` | Read the current signed-in user |
| `GET /events`, `GET /events/search` | Signed in: list or search upcoming events; accepts `q`, `category`, `from`, `to`, `minPrice`, `maxPrice` |
| `GET /events/:id` | Signed in: read event details |
| `POST /events` | Admin: create event |
| `PUT /events/:id`, `DELETE /events/:id` | Admin: update or delete event |
| `POST /events/:id/add-seats` | Admin: add seats with `{ "seats": 50 }` |
| `POST /events/:id/book` | Book tickets with `{ "tickets": 2 }` |
| `GET /bookings/me` | List the signed-in user's bookings |
| `POST /bookings/:id/cancel` | Cancel the owner's booking before the event starts |

Event JSON uses `code`, `name`, `venue`, `category` (one of `concert`, `conference`, `sports`, `theatre`), `startsAt` (ISO date/time), `price`, `seatsAvailable`, and optional `description` and `imageUrl`.

## Rules enforced

- Every event route requires a valid JWT; creating, updating, deleting events and adding seats also require the admin role.
- Categories are limited to concert, conference, sports and theatre.
- Event codes are unique in PostgreSQL; duplicate codes return a clear conflict response.
- Ticket counts must be whole numbers of at least one. The event row is locked during booking, so concurrent bookings cannot oversell seats. A failed booking rolls back without changing inventory.
- Past or started events cannot be booked. Search and the event list show upcoming events only.
- Each booking stores the user, event, count, booking time, status, and a total based on the event price at booking time.
- Only the booking owner can cancel, only before the event starts, and only once. Cancellation restores the reserved seats in the same transaction.

## Security

- **Passwords** are hashed with bcrypt (cost 12, configurable with `BCRYPT_ROUNDS`) and never stored or returned in plain text. Login for an unknown email still runs a bcrypt comparison, so response time does not reveal which emails are registered.
- **Account lockout:** 5 wrong passwords lock the account for 15 minutes (HTTP 423), even against the correct password. The counter is updated atomically in PostgreSQL.
- **Rate limiting:** 300 API requests and 10 register/login attempts per IP per 15 minutes (HTTP 429 with `Retry-After`). The limiter is in memory, so it fits a single API process; use a shared store such as Redis if you run several. Set `TRUST_PROXY` behind a reverse proxy.
- **Tokens:** JWTs are HS256-only, carry an issuer and audience, and expire after 2 hours. The API rejects unsigned tokens and tokens from other systems. The SPA signs out automatically when a token expires.
- **Transport and headers:** CORS allows only `CLIENT_ORIGIN`. Responses send `nosniff`, `X-Frame-Options: DENY`, a strict CSP and `no-store`. `X-Powered-By` is removed, and request bodies are capped at 10 kB. Serve over HTTPS in production (HSTS is sent when `NODE_ENV=production`).
- **Input:** all SQL is parameterized. Search wildcards are escaped. Text fields have length limits, and image URLs must be http(s).
- **Secrets** live only in `.env` (ignored by Git). The frontend contains no keys. PostgreSQL and the Vite dev server listen on localhost only.

## Planned

- **Google sign-in (OAuth 2.0 with PKCE)** and server-side logout (token revocation via `users.token_version`). The database columns and the `google-auth-library` dependency are in place; the routes are not enabled yet.
- An httpOnly-cookie session with CSRF protection instead of a token in `localStorage`.

## Backend structure (TypeScript)

| File | Responsibility |
| --- | --- |
| `server/types.ts` | Shared domain types (Event, Booking, User, Category…) |
| `server/domain.ts` | Pure business rules and validation (no I/O) |
| `server/security.ts` | Rate limiting, account lockout, JWT, security headers |
| `server/app.ts` | Express routes; the DB pool is injected so tests can stub it |
| `server/db.ts`, `server/schema.sql` | PostgreSQL pool and idempotent schema |
| `server/index.ts`, `server/seed.ts` | Entry point and sample data |

Optional static type check: `npm.cmd i -D typescript @types/node @types/express @types/pg @types/jsonwebtoken @types/bcryptjs @types/cors` then `npm.cmd run typecheck`.

## Tests and report

Run `npm.cmd test` for the test suite. It has fast unit tests (`server/domain.test.ts`), HTTP tests with a stubbed database (`server/app.test.ts`), and integration tests against real PostgreSQL (`server/integration.test.ts`). The integration tests use `TEST_DATABASE_URL` (default: the Compose `ticket_booking_test` database), wipe that test database before each test, and are skipped if PostgreSQL is not running. The included `test-report.txt` records the current results; regenerate it with `npm.cmd run test:report` after changes.

## Screenshots

Add screenshots of the running app to `screenshots/` before submission and link them here. This environment did not provide an interactive browser session to capture trustworthy application screenshots.

## My AI Usage

Claude Code (Claude Opus 5.5) was used later to set up this Git repository, add the event-category rule, protect event reads behind authentication, add PostgreSQL integration tests, wire the Docker Compose database (persistent volume, test database, healthcheck), and update this README. Those commits follow a red → green order and carry a `Co-Authored-By: Claude` trailer.

ChatGPT (Codex) was used to interpret the supplied kata brief, create the initial project structure and UI, draft the API and database code, and write tests and setup documentation. Follow-up prompts were used to address PostgreSQL, transactional seat updates, authentication, and input validation. AI sped up the initial implementation; the code and its behavior still need a careful human review before assessment or deployment.

## AI conversation history

The assessment asks for unedited exports of every AI session in `prompts/`. This coding environment did not provide a conversation-export function, so no transcript has been fabricated or edited into an alleged export. Export the session from the tool and place its original file in `prompts/` before submission.
