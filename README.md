# CareSync Server

Express REST API for **CareSync**, a role-based telehealth and specialist care booking platform.

- **Live website:** Pending (not deployed yet).
- **Client repository:** Pending (no public repository URL provided).
- **Server repository:** Pending (no public repository URL provided).

## Features

- Public verified specialist directory with compound filtering, sorting and `.skip()`/`.limit()` pagination (Challenge 4)
- Department directory with live counts of verified specialists
- Doctor credential applications with license document URLs and admin verification workflow
- Session-derived doctor identity (`req.doctor`) for all operator endpoints; spoofed `doctorId` is rejected
- Consultation slot CRUD with time-overlap/duplicate checks and unique partial index protection
- Atomic slot reservation on booking to prevent double-booking under concurrency (Challenge 2)
- Role-based JWT/JWKS middleware with ownership checks, 401/403 enforcement and blocked-user rejection (Challenge 3)
- Operator and admin analytics built with MongoDB aggregation pipelines (`$match`, `$group`, `$project`, `$facet`) scoped to the authenticated doctor (Challenge 1)
- Patient appointments, cancellation, feedback/ratings, prescriptions and consultation notes
- Operator attendance, status workflow (`pending`/`confirmed` → `in-progress` → `completed`) and prescription management
- Admin user role management, account blocking, doctor suspension, appointment cancellation/refunds and support ticket triage
- Stripe Checkout/webhook and SSLCommerz Sandbox integration selectable with `PAYMENT_GATEWAY`; appointments are confirmed only by backend verification
- ImgBB image/document upload with the API key kept on the server and magic-byte validation (image scans for license/certificate documents)
- AI Health Assistant (public/guest-accessible, optional auth) with general non-diagnostic guidance and verified specialist recommendations
- Public contact/support ticket API with validation and rate limiting (guests and signed-in users)

## Tech stack

- Node.js 18+ and Express 5
- MongoDB with Mongoose
- `jose` for Better Auth JWT verification over JWKS
- Stripe SDK, SSLCommerz Sandbox REST adapter, Gemini/OpenAI optional AI providers
- CORS with explicit origin allowlist and environment-based configuration

## Project structure

```text
src/
  server.js             # App entry point, raw Stripe webhook, CORS, route mounting
  config/               # MongoDB connection
  middleware/           # JWT/JWKS verification, role checks, doctor profile guard
  models/               # User, Doctor, Slot, Appointment, Transaction, ContactTicket
  routes/               # doctors, slots, appointments, analytics, payments, admin,
                        # users, uploads, ai, contact
  utils/                # constants, http helpers, time helpers, serializers
scripts/
  create-admin.js       # Secure first-admin bootstrap (ADMIN_SETUP_KEY required)
  seed-doctors.js       # Seeds clearly labelled sample doctor profiles (no login accounts)
tests/
  api.test.js           # 20 automated API contract tests for the four challenges
```

## Getting started

1. Install dependencies:

   ```bash
   npm install
   ```

2. Create `.env` from `.env.example` (`copy .env.example .env` on PowerShell) and set:

   | Variable | Description |
   | --- | --- |
   | `PORT` | Server port, default `5000` |
   | `CLIENT_URL` | Comma-separated allowed client origin(s), e.g. `http://localhost:3000` |
   | `AUTH_BASE_URL` | Must exactly match the client's `BETTER_AUTH_URL` |
   | `MONGODB_URI` / `MONGODB_DB_NAME` | Same MongoDB database as the client |
   | `PAYMENT_GATEWAY` | `stripe` or `sslcommerz` |
   | `CURRENCY` | `usd` for Stripe, `bdt` for SSLCommerz Sandbox |
   | `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` | Stripe credentials and webhook signing secret |
   | `SSLCOMMERZ_STORE_ID` / `SSLCOMMERZ_STORE_PASSWORD` | SSLCommerz Sandbox store credentials |
   | `SSLCOMMERZ_IS_SANDBOX` | `true` for sandbox, `false` for live |
   | `GEMINI_API_KEY` / `OPENAI_API_KEY` | At least one enables live AI guidance |
   | `IMGBB_API_KEY` | Enables image uploads |
   | `ADMIN_SETUP_KEY` | Private setup key for `scripts/create-admin.js` |

   Never commit `.env` or real credentials; only `.env.example` is tracked.

3. Optionally seed sample doctors (explicitly flagged `isSample: true`):

   ```bash
   npm run seed
   ```

4. Start the API:

   ```bash
   npm run dev
   ```

5. Run automated contract tests:

   ```bash
   npm test
   ```

## Main endpoints

| Method | Endpoint | Access | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | Database health check |
| `GET` | `/api/doctors` | Public | Compound search, sort and paginate verified doctors |
| `GET` | `/api/doctors/:id` | Public | Verified doctor detail |
| `GET` | `/api/departments` | Public | Departments and verified specialist counts |
| `GET` | `/api/slots` | JWT | Available slots filtered by doctor/date |
| `POST/PATCH/DELETE` | `/api/slots` | Verified operator | Slot CRUD with overlap protection |
| `POST` | `/api/appointments` | Patient | Atomic slot reservation |
| `GET` | `/api/appointments/me` | Patient | Patient's appointments |
| `PATCH` | `/api/appointments/me/:id/cancel` | Patient | Cancel pending appointment |
| `PATCH` | `/api/appointments/me/:id/rating` | Patient | Post-visit rating and feedback |
| `GET` | `/api/appointments/operator` | Verified operator | Session-scoped patient queue |
| `PATCH` | `/api/appointments/operator/:id/attendance` | Verified operator | Mark attendance |
| `PATCH` | `/api/appointments/operator/:id/status` | Verified operator | Status transition |
| `PATCH` | `/api/appointments/operator/:id/prescription` | Verified operator | Save prescription and notes URL |
| `GET` | `/api/analytics/operator` | Verified operator | Aggregated analytics and earnings |
| `GET` | `/api/analytics/admin` | Admin | Global aggregated analytics |
| `GET/POST/PATCH` | `/api/doctors/apply`, `/api/doctors/me` | Operator | Doctor application and public profile |
| `GET/PATCH` | `/api/admin/doctors` | Admin | Verification review and suspension |
| `GET` | `/api/admin/appointments` | Admin | All appointments |
| `PATCH` | `/api/admin/appointments/:id/cancel` | Admin | Cancel with automatic Stripe refund |
| `GET` | `/api/admin/transactions` | Admin | Transaction audit |
| `GET/PATCH` | `/api/users/admin` | Admin | User listing, roles and blocking |
| `GET/PATCH` | `/api/users/me` | JWT | Own profile |
| `POST` | `/api/payments/init` | Patient | Initialize Stripe or SSLCommerz checkout |
| `GET` | `/api/payments/session/:id` | Patient | Read-only Stripe session status |
| `GET` | `/api/payments/me` | Patient | Payment history |
| `POST` | `/api/payments/webhook` | Stripe | Signature-verified payment confirmation |
| `ALL` | `/api/payments/sslcommerz/*` | Gateway | Backend-validated success/fail/cancel/IPN callbacks |
| `POST` | `/api/uploads/image` | JWT | ImgBB image upload |
| `POST` | `/api/uploads/document` | JWT | Validated license/certificate scan upload (ImgBB) |
| `POST` | `/api/ai/chat` | Public (optional auth) | Non-diagnostic guidance and specialist suggestions |
| `POST` | `/api/contact` | Public | Support ticket creation (rate-limited, validated) |
| `GET/PATCH` | `/api/admin/contact` | Admin | Ticket triage |

## Authentication

Protected endpoints expect:

```text
Authorization: Bearer <Better Auth JWT>
```

The server fetches JWKS from `${AUTH_BASE_URL}/api/auth/jwks`, verifies issuer/audience/signature, then loads the current user from MongoDB so role and blocked status are always fresh. Roles are `user` (patient), `operator` (doctor/clinic) and `admin`. Doctor identity for operator routes is derived from the session's `Doctor` record, never from request input.

User IDs are stored as string UUIDs to match Better Auth's `generateId` configuration on the client.

## Payment verification

- **Stripe:** `POST /api/payments/webhook` is mounted with `express.raw()` before `express.json()` and verifies the Stripe signature. Only `checkout.session.completed`/`async_payment_succeeded` with `payment_status: "paid"` and matching patient/fee metadata confirm an appointment.
- **SSLCommerz Sandbox:** `success` and `ipn` callbacks call the gateway's `validationserverAPI.php` (`validateOrder`) and verify `tran_id`, `VAL_ID`, and exact amount before writing a paid transaction. `fail` and `cancel` only record unsuccessful statuses.
- Client redirect pages never mutate appointment or transaction state.

## Deployment (Render)

1. Import this folder as its own Node Web Service on Render (independent git repository).
2. Add every variable from `.env.example` in the Render environment settings.
3. Set `CLIENT_URL` and `AUTH_BASE_URL` to the deployed Vercel client origin.
4. Set start command to `npm start` and health check path to `/api/health`.
5. Run `npm run seed` against the production database if you want clearly labelled sample specialist profiles.
6. Register the Stripe webhook endpoint (`https://<your-render-host>/api/payments/webhook`) or SSLCommerz callback URLs and set the corresponding secrets.
7. Verify CORS, JWT verification, appointment booking, slot collision handling, uploads and payment callbacks after deployment.

## Notes

- Sample doctors seeded by `npm run seed` have `isSample: true`, `SAMPLE-BMDC-*` license numbers and no linked operator login accounts. Register an operator account and submit a doctor application to manage real profiles; remove seeded samples before any real clinical use.
- The server does not serve static frontend files; the client's `NEXT_PUBLIC_API_URL` points here.
- Keep secrets in the hosting provider, never in source control.

