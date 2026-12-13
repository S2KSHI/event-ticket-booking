# Gather — Event Ticket Booking

Gather is a full-stack event discovery and ticket booking app. The React single-page app lets visitors browse upcoming events, search by event name, venue, or category, create an account, book tickets, and manage cancellations. Admins can publish events and add seats. The REST API uses PostgreSQL for durable storage and enforces booking rules inside database transactions.

## Stack

- Node.js 20+ and Express 5 REST API
- PostgreSQL 17 database
- React 19, Vite, Tailwind CSS 4
- JWT sessions and bcrypt password hashing
- Node's built-in test runner

## Run locally

1. Install Node.js 20+ and Docker Desktop (or use an existing PostgreSQL 14+ database). Make sure Docker Desktop is open and its engine says **Running**.
2. Copy `.env.example` to `.env`. Replace `JWT_SECRET` and `ADMIN_BOOTSTRAP_TOKEN` with private random values (each at least 32 characters). You can generate one locally with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`. The example database URL matches the included local Compose service. Keep `.env` private; it is ignored by Git.
3. Install packages: `npm.cmd install` in PowerShell (PowerShell may block the `npm.ps1` wrapper).
4. Start PostgreSQL: `docker compose up -d postgres`. The first run downloads the database image and can take a while on a slow connection.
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
| `GET /events`, `GET /events/search` | List or search upcoming events; accepts `q`, `category`, `from`, `to`, `minPrice`, `maxPrice` |
| `GET /events/:id` | Read event details |
| `POST /events` | Admin: create event |
| `PUT /events/:id`, `DELETE /events/:id` | Admin: update or delete event |
| `POST /events/:id/add-seats` | Admin: add seats with `{ "seats": 50 }` |
| `POST /events/:id/book` | Book tickets with `{ "tickets": 2 }` |
| `GET /bookings/me` | List the signed-in user's bookings |
| `POST /bookings/:id/cancel` | Cancel the owner's booking before the event starts |

Event JSON uses `code`, `name`, `venue`, `category`, `startsAt` (ISO date/time), `price`, `seatsAvailable`, and optional `description` and `imageUrl`.

## Rules enforced

- Event codes are unique in PostgreSQL; duplicate codes return a clear conflict response.
- Ticket counts must be whole numbers of at least one. The event row is locked during booking, so concurrent bookings cannot oversell seats. A failed booking rolls back without changing inventory.
- Past or started events cannot be booked. Search and the event list show upcoming events only.
- Each booking stores the user, event, count, booking time, status, and a total based on the event price at booking time.
- Only the booking owner can cancel, only before the event starts, and only once. Cancellation restores the reserved seats in the same transaction.

## Tests and report

Run `npm.cmd test` for the test suite. The included `test-report.txt` records the current results; regenerate it with `npm.cmd run test:report` after changes.

## Screenshots

Add screenshots of the running app to `screenshots/` before submission and link them here. This environment did not provide an interactive browser session to capture trustworthy application screenshots.

## My AI Usage

ChatGPT (Codex) was used to interpret the supplied kata brief, create the initial project structure and UI, draft the API and database code, and write tests and setup documentation. Follow-up prompts were used to address PostgreSQL, transactional seat updates, authentication, and input validation. AI sped up the initial implementation; the code and its behavior still need a careful human review before assessment or deployment.

## AI conversation history

The assessment asks for unedited exports of every AI session in `prompts/`. This coding environment did not provide a conversation-export function, so no transcript has been fabricated or edited into an alleged export. Export the session from the tool and place its original file in `prompts/` before submission.
