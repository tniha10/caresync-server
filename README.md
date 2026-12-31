# CareSync Server

Express 5 REST API for **CareSync**, a role-based telehealth and specialist care booking platform for patients, verified doctors/operators and administrators. It shares a MongoDB database with the Next.js client, verifies Better Auth JWTs through the client's JWKS endpoint, and provides the doctor directory, scheduling, appointments, payments, analytics, private document storage, support and AI Health Assistant APIs.

- **Live website URL:** **Pending — deployment is pending.** The project is currently running locally and has **not been deployed**, so there is no live hosted URL.
- **Local API URL (currently running):** `http://localhost:5000` (health check: `GET /api/health`)
- **Local website URL (currently running):** `http://localhost:3000` (the frontend is served by the separate Next.js client, not by this API)
- **Client GitHub repository:** https://github.com/tniha10/caresync-client
- **Server GitHub repository:** https://github.com/tniha10/caresync-server

> **Medical and demo-data note:** CareSync provides appointment scheduling and general health information, not medical diagnosis, prescriptions or emergency care. Sample specialist profiles are demonstration data only and do not represent verified medical practitioners.

## Features

- Public verified specialist directory with compound filtering, sorting and `.skip()`/`.limit()` pagination (Challenge 4)
- Department directory with live counts of verified specialists
- Doctor credential applications with license document references (private uploaded documents or URLs) and admin verification workflow
- **Private local document storage:** doctor license/certificate uploads are saved to the server's own filesystem in `server/storage/documents/` — **not uploaded to ImgBB** — with base64, MIME, magic-byte and size validation, per-operator ownership tracking and JWT-protected downloads. See [Uploads and document storage](#uploads-and-document-storage).
- **ImgBB profile image uploads:** profile/avatar images (separate from verification documents) are forwarded to ImgBB with the API key kept on the server and image magic-byte validation.
- Session-derived doctor identity (`req.doctor`) for all operator endpoints; spoofed `doctorId` is rejected
- Consultation slot CRUD with time-overlap/duplicate checks and unique partial index protection
- Atomic slot reservation on booking to prevent double-booking under concurrency (Challenge 2)
- Role-based JWT/JWKS middleware with ownership checks, 401/403 enforcement and blocked-user rejection (Challenge 3)
- Operator and admin analytics built with MongoDB aggregation pipelines (`$match`, `$group`, `$project`, `$facet`) scoped to the authenticated doctor (Challenge 1)
- Patient appointments, cancellation with refund rules, feedback/ratings, prescriptions and consultation notes
- Operator attendance, status workflow (`pending`/`confirmed` → `in-progress` → `completed`, with cancellation from `pending`/`confirmed`) and prescription management
- Admin user role management (cannot promote new admins via API), account blocking, doctor verification/suspension, appointment cancellation/refunds and support ticket triage
- Stripe Checkout/webhook and SSLCommerz Sandbox integration selectable with `PAYMENT_GATEWAY`; appointments are confirmed only by backend verification
- AI Health Assistant (public/guest-accessible, optional auth, rate-limited) with general non-diagnostic guidance and verified specialist recommendations
- Public contact/support ticket API with validation and rate limiting (guests and signed-in users), stored in MongoDB with optional email notifications

## Tech stack

- **Runtime:** Node.js `>=18` (from `package.json` `engines`) and npm
- **Web framework:** Express 5 (`express`), `cors` with an explicit origin allowlist, `dotenv` for `.env`
- **Database:** MongoDB with Mongoose 8 (shared database with the Next.js client)
- **Authentication/authorization:** `jose` (JWKS and JWT verification for Better Auth tokens; supports EdDSA, RS256/RS512 and ES256/ES512) plus role/ownership middleware
- **Payments:** official `stripe` SDK and a native-HTTP SSLCommerz Sandbox REST adapter with `validateOrder` verification
- **Optional external services:** Gemini or OpenAI HTTP APIs (AI Health Assistant), ImgBB HTTP API (**profile images only**), Resend HTTP API or optional SMTP notifications (`nodemailer` must be installed separately if SMTP is used)
- **Development and testing:** `nodemon`, Node's built-in `node:test` runner and `supertest`

## Project structure

This folder is the root of the `caresync-server` repository. In the combined local workspace it sits beside `client/`:

```text
server/
├── src/
│   ├── server.js             # Entry point, raw Stripe webhook, CORS, JSON limits and route mounting
│   ├── config/db.js          # Mongoose connection (requires MONGODB_URI)
│   ├── middleware/           # JWT/JWKS verification, role checks, doctor profile guard
│   ├── models/               # User, Doctor, Slot, Appointment, Transaction, ContactTicket
│   ├── routes/               # doctors, slots, appointments, analytics, payments, admin,
│   │                         # users, uploads, ai, contact
│   └── utils/                # constants, http/time helpers, serializers, documentStorage,
│                             # rateLimit and notifications
├── scripts/
│   ├── create-admin.js       # First-admin bootstrap / existing-user promotion (ADMIN_SETUP_KEY required)
│   └── seed-doctors.js       # Seeds 6 labelled sample doctor profiles (no login accounts)
├── storage/                  # Created at runtime for local uploads; git-ignored, never committed
│   └── documents/            # Private license/certificate files written by documentStorage.js
├── tests/
│   └── api.test.js           # 20 automated API contract tests (DB and JWT stubs)
├── .env.example              # Environment variable names/template (no secrets)
└── package.json              # Dependencies and npm scripts
```

Run `npm` commands inside `server/` (or the repository root if this repo was cloned on its own), not in the parent `caresync/` folder, which has no `package.json`.

## Installation

### Prerequisites

- Node.js `>=18` and npm.
- A MongoDB connection string (`MONGODB_URI`) reachable from this machine.
- The Next.js client running at `AUTH_BASE_URL` for Better Auth sign-in and JWKS token verification (and for creating new users through the server admin script). Public catalog routes do not require JWTs, but signed-in workflows require the client.

From the combined `caresync/` folder, or from a parent folder containing this repository:

```powershell
# PowerShell
cd server
npm install
# Create .env only if you do not already have one:
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

```bash
# macOS / Linux
cd server
npm install
# Create .env only if you do not already have one:
[ -f .env ] || cp .env.example .env
```

If you already have a configured `.env` (for example with `MONGODB_URI` set), **do not overwrite it**; merge any missing variable names manually. To clone fresh instead, use `git clone https://github.com/tniha10/caresync-server.git server`. `npm ci` is also available for a lockfile-based clean install.

## Local setup and running

### 1. Configure server environment variables

Copy variable names from `.env.example` into `server/.env` and fill values privately on your machine. The table lists **variable names only** (never real secrets or passwords). Keep `server/.env` and `client/.env.local` using the **same MongoDB database and database name**.

#### Core server and authentication

| Variable | Required? | Purpose |
| --- | --- | --- |
| `MONGODB_URI` | **Yes** | MongoDB connection string. The API refuses database-backed requests without it. Use the same MongoDB database as the client. |
| `MONGODB_DB_NAME` | Strongly recommended | Database name passed to Mongoose/MongoDB (`.env.example` sets `caresync`). Must match client `MONGODB_DB_NAME`. |
| `PORT` | Optional (default `5000`) | Port Express listens on. Default local API origin is `http://localhost:5000`. |
| `CLIENT_URL` | Optional locally (default `http://localhost:3000`); required for custom/deployed origins | Comma-separated allowed CORS origins; also used by payment code to build redirects (and currently SSLCommerz gateway callback URLs). Must include the browser's client origin. |
| `AUTH_BASE_URL` | Optional locally (default `http://localhost:3000`); required for custom/deployed origins | Base URL of the Next.js Better Auth app. Must exactly match client `BETTER_AUTH_URL` (origin), because JWT issuer/audience and `${AUTH_BASE_URL}/api/auth/jwks` depend on it. |
| `ADMIN_SETUP_KEY` | Only for server admin script | Private key required in `server/.env` by `npm run create-admin`. Not needed to run the API normally. |
| `TRUST_PROXY` | Optional (default `1`) | Express `trust proxy` setting for reverse proxies and rate-limit IP detection. |
| `RATE_LIMIT_REDIS_URL` | Optional | Shared rate-limit store across multiple instances. Requires the optional `redis` package to be installed; otherwise leave unset for single-instance local use. |

#### Payments (only the selected gateway's variables are needed)

Select the gateway with `PAYMENT_GATEWAY` (`stripe` is the code default; `sslcommerz` selects SSLCommerz) and keep `CURRENCY` compatible (`usd` is the default for Stripe; use `bdt` for SSLCommerz Sandbox). Payment endpoints return a configuration error until the selected gateway's keys are present.

| Variable | When required | Purpose |
| --- | --- | --- |
| `PAYMENT_GATEWAY` | For payments (default `stripe`) | Chooses `stripe` or `sslcommerz`. |
| `CURRENCY` | For payments (default `usd`) | Default currency code used for payment records/pricing. |
| `STRIPE_SECRET_KEY` | Required for Stripe checkout/refunds/session lookup | Server-side Stripe secret key. |
| `STRIPE_WEBHOOK_SECRET` | Required for Stripe webhook | Signing secret used to verify Stripe webhook signatures. |
| `SSLCOMMERZ_STORE_ID` | Required for SSLCommerz | SSLCommerz store ID (Sandbox or live store, matching sandbox flag). |
| `SSLCOMMERZ_STORE_PASSWORD` | Required for SSLCommerz | SSLCommerz store password. |
| `SSLCOMMERZ_IS_SANDBOX` | Optional for SSLCommerz (sandbox by default) | Set to `false` only when using a live SSLCommerz store; any other value uses Sandbox. |

#### AI, image uploads and optional support email

| Variable | When required | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | Optional AI provider — at least one AI key needed for live AI chat | Enables Gemini for the AI Health Assistant. Without Gemini or OpenAI, `/api/ai/chat` honestly returns `503` with a disclaimer. |
| `GEMINI_MODEL` | Optional | Gemini model override; code defaults to `gemini-2.0-flash`. |
| `OPENAI_API_KEY` | Optional AI provider — alternative to Gemini | Enables OpenAI for the AI Health Assistant. |
| `OPENAI_MODEL` | Optional | OpenAI model override; code defaults to `gpt-4o-mini`. |
| `IMGBB_API_KEY` | Only for **profile image** uploads | Server-side ImgBB key for `POST /api/uploads/image`. **Not used for and not required by doctor verification document uploads**, which are stored locally. |
| `CONTACT_NOTIFY_TO` | Optional | Recipient email address for support-ticket notifications. |
| `CONTACT_NOTIFY_FROM` | Optional | Sender label/address for notification emails. |
| `RESEND_API_KEY` | Optional email provider | Resend API key for support-ticket email notifications. |
| `SMTP_HOST` | Optional SMTP provider | SMTP server hostname (alternative to Resend). Requires installing `nodemailer` separately; it is not in `package.json`. |
| `SMTP_PORT` | Optional SMTP setting | SMTP port (defaults to `587` when omitted). |
| `SMTP_SECURE` | Optional SMTP setting | `true` for implicit TLS (typically port 465), `false` otherwise. |
| `SMTP_USER` | Optional SMTP setting | SMTP username. |
| `SMTP_PASS` | Optional SMTP setting | SMTP password (keep private). |

Support tickets are always saved in MongoDB and visible in the admin dashboard even when no email provider is configured.

### 2. Run the API and client

Keep two terminals open at the combined `caresync/` root (omit `cd` if already inside the named folder):

**Terminal 1 — Express server:**

```powershell
cd server
npm run dev
```

`npm run dev` runs `nodemon src/server.js` and restarts automatically when server files change. For a plain non-watching process, use `npm start` (`node src/server.js`). Verify `http://localhost:5000/api/health` returns `{"message":"CareSync API is running."}` (the request succeeds once MongoDB connects).

**Terminal 2 — Next.js client:**

```powershell
cd client
npm run dev
```

Open `http://localhost:3000` for the website. Protected API calls need the client to be reachable at `AUTH_BASE_URL` so Express can fetch `${AUTH_BASE_URL}/api/auth/jwks`.

### 3. Optional sample seed data

```bash
cd server
npm run seed
```

This upserts 6 sample doctor profiles by `SAMPLE-BMDC-*` license number with `isSample: true`. It is optional, writes to the configured MongoDB database, and creates **no login accounts or passwords**. Run it only against a development database where demo profiles are wanted.

### 4. Automated tests

From inside `server/`:

```bash
npm test
```

`npm test` runs `node --test tests/*.test.js`. It executes **20 tests** covering authorization, filtering/pagination, analytics aggregation shape, slot collisions, appointments/cancellations/refunds, upload validation/auth, AI fallback and rate limits. Database calls and JWT middleware are stubbed, so tests do **not** need a live MongoDB database or external provider keys. Latest local verification during this documentation update: **20 passed, 0 failed**.

## Scripts

These match `server/package.json` exactly:

| Script | Underlying command in `package.json` | What it does |
| --- | --- | --- |
| `npm run dev` | `nodemon src/server.js` | Runs the API in development with automatic restarts on file changes. Loads `server/.env` through `dotenv`. |
| `npm start` | `node src/server.js` | Starts the Express server directly with Node (no file watcher). Use `npm start` as the Render start command. |
| `npm test` | `node --test tests/*.test.js` | Runs the 20 API contract tests using `node:test` and `supertest`, with mocked DB/auth dependencies. |
| `npm run seed` | `node scripts/seed-doctors.js` | Connects to `MONGODB_URI` and upserts the 6 labelled sample doctor directory records (no user logins). |
| `npm run create-admin` | `node scripts/create-admin.js` | Runs the admin bootstrap script: verifies `ADMIN_SETUP_KEY`, promotes an existing `users` email to `admin` without changing its password, or creates a new user through the running Better Auth endpoint and then sets its role to `admin`. |

Run `npm run create-admin` from `server/` with `MONGODB_URI` and `ADMIN_SETUP_KEY` present in `server/.env`:

```powershell
# PowerShell — run from server/. Quote arguments so PowerShell treats them as single values.
npm run create-admin -- "admin@example.com" "YOUR_STRONG_PASSWORD" "YOUR_ADMIN_SETUP_KEY" "CareSync Admin"
```

- The third argument must match `ADMIN_SETUP_KEY` in `server/.env`.
- Script password check: at least **8 characters** with uppercase and lowercase letters (this also satisfies Better Auth's 6-character minimum and uppercase/lowercase rule). For consistency with the client bootstrap script, a 12+ character password with a number is recommended for new accounts.
- Creating a **new** email calls `POST ${AUTH_BASE_URL}/api/auth/sign-up/email`, so the Next.js client must be running at `AUTH_BASE_URL`. If the email already exists, the script updates `role` to `admin` and `isBlocked` to `false` directly in MongoDB and returns early without changing the password or calling Better Auth.

## Test credentials

> **Status: verified test accounts still needed.** None of the accounts below should be assumed to work until you sign in with the recorded email and password. Never list real personal or production passwords in this README.

| Role | Test email | Test password | Verification status and notes |
| --- | --- | --- | --- |
| **Admin** (`admin`) | Needs verified test account | Needs verified test account | **Not confirmed for this setup.** The assignment-provided `admin@caresync.com` user was **not found** in the configured MongoDB database, and a sign-in attempt with the supplied password against the running local app (`http://localhost:3000/api/auth/sign-in/email`) returned **HTTP 401**. It is therefore intentionally not listed as a working credential. |
| **Operator** (`operator`) | Needs verified test account | Needs verified test account | **Needs a verified test account.** No password-confirmed operator test credentials were found in project source, scripts, documentation, `.env.example` files or Git history. Existing local DB records without verified passwords are not listed as credentials. |
| **Patient** (`user`) | Needs verified test account | Needs verified test account | **Needs a verified test account.** No password-confirmed patient test credentials were found in project source, scripts, documentation, `.env.example` files or Git history. Existing local DB records without verified passwords are not listed as credentials. |

To obtain verified values for the table:

1. **Patient:** register at `http://localhost:3000/sign-up` with role **Patient** (`user`) and a password of 6+ characters containing uppercase and lowercase letters, then sign in to confirm.
2. **Operator:** register at `/sign-up` with role **Doctor / Operator** (`operator`), submit a doctor application with a license document, have an admin approve it at `/dashboard/admin/doctors`, then sign in and confirm an operator-only page such as `/dashboard/operator/slots` works. Seeded `npm run seed` doctors are **not** operator accounts and have no passwords.
3. **Admin:** bootstrap or promote an account with `npm run create-admin` (see [Scripts](#scripts)) or the client's `npm run create-admin` script (password 12+ chars with uppercase, lowercase and number), then verify sign-in at `/sign-in` and access to `/dashboard/admin`.
4. Replace the **Needs verified test account** cells above only with credentials you have personally tested against this project.

## Main endpoints

Protected endpoints expect `Authorization: Bearer <Better Auth JWT>` (see [Authentication](#authentication)). "Verified operator" below means JWT role `operator` with a linked, approved doctor profile (`requireDoctorProfile`) and not suspended.

| Method | Endpoint | Access | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | Server/MongoDB connection health check |
| `GET` | `/api/doctors` | Public | Compound search, sort and paginate verified, non-suspended doctors |
| `GET` | `/api/doctors/:id` | Public | Verified doctor detail |
| `GET` | `/api/departments` | Public | Departments and verified, non-suspended specialist counts (also available at `/api/doctors/departments`) |
| `GET` | `/api/slots` | JWT (signed in) | Available slots filtered by `doctorId`/`date` (`router.use(verifyToken)` applies) |
| `POST` | `/api/slots` | Verified operator | Create a slot with overlap/duplicate protection; `doctorId` derived from session |
| `PATCH` | `/api/slots/:id` | Verified operator | Edit an owned, still-available slot |
| `DELETE` | `/api/slots/:id` | Verified operator | Delete an owned, still-available slot |
| `POST` | `/api/appointments` | Patient (`user`) | Atomically reserve an available slot and create an appointment |
| `GET` | `/api/appointments/me` | Patient | Patient's own appointments |
| `GET` | `/api/appointments/me/:id` | Patient | One owned appointment |
| `PATCH` | `/api/appointments/me/:id/cancel` | Patient | Cancel a pending or eligible confirmed appointment (Stripe paid bookings refunded first; paid SSLCommerz requires manual refund) |
| `PATCH` | `/api/appointments/me/:id/rating` | Patient | Add 1–5 rating and feedback to a completed appointment |
| `GET` | `/api/appointments/operator` | Verified operator | Session-scoped patient queue (optional `status` filter) |
| `PATCH` | `/api/appointments/operator/:id/attendance` | Verified operator | Mark attendance (`present`, `absent`, `not-marked`) |
| `PATCH` | `/api/appointments/operator/:id/status` | Verified operator | Status transition (`pending`/`confirmed` → `in-progress` or `cancelled`; `in-progress` → `completed`) |
| `PATCH` | `/api/appointments/operator/:id/prescription` | Verified operator | Save prescription text and optional `consultationNotesUrl` (http/https URL) |
| `GET` | `/api/analytics/operator` | Verified operator | Aggregated analytics and earnings scoped to session doctor |
| `GET` | `/api/analytics/admin` | Admin | Global aggregated analytics |
| `POST` | `/api/doctors/apply` | Operator | Submit or resubmit a doctor application (cannot overwrite an already-approved profile) |
| `GET` | `/api/doctors/me` | Operator | Get own doctor profile/application (`404` if none yet) |
| `PATCH` | `/api/doctors/me` | Verified operator | Update own approved public doctor profile fields |
| `GET` | `/api/admin/doctors` | Admin | List doctor applications/profiles (`?status=` filter supported) |
| `GET` | `/api/admin/doctors/:id` | Admin | View one doctor profile/application with sensitive review fields |
| `PATCH` | `/api/admin/doctors/:id/verify` | Admin | Set verification status (`pending`, `approved`, `rejected`) and optional note |
| `PATCH` | `/api/admin/doctors/:id/suspend` | Admin | Suspend or reactivate a doctor profile (`isSuspended` boolean) |
| `GET` | `/api/admin/appointments` | Admin | All appointments (latest 300) |
| `PATCH` | `/api/admin/appointments/:id/cancel` | Admin | Cancel appointment (Stripe refund for paid bookings; SSLCommerz requires manual refund) |
| `GET` | `/api/admin/transactions` | Admin | Transaction audit |
| `GET` | `/api/admin/stats` | Admin | Summary counts and paid revenue totals |
| `GET` | `/api/users/admin` | Admin | List/filter users (`role` and `search` query parameters) |
| `GET` | `/api/users/admin/:id` | Admin | Get one user record for admin review |
| `PATCH` | `/api/users/admin/:id/block` | Admin | Block/unblock another non-admin account (`isBlocked` boolean) |
| `PATCH` | `/api/users/admin/:id/role` | Admin | Change roles (`user`/`operator`/existing admin scope rules); cannot promote a non-admin to `admin` here and cannot change own role |
| `GET/PATCH` | `/api/users/me` | JWT (signed in) | Read/update own profile (`name`, `phone`, `bio`, `image`); `role`/`isBlocked`/`password` are ignored |
| `POST` | `/api/payments/init` | Patient (`user`) | Initialize checkout using selected `PAYMENT_GATEWAY` |
| `POST` | `/api/payments/checkout` | Patient (`user`) | Backwards-compatible Stripe Checkout initialization |
| `GET` | `/api/payments/session/:id` | Patient (`user`) | Read-only Stripe Checkout session status (requires Stripe key and ownership match) |
| `GET` | `/api/payments/me` | Patient (`user`) | Patient payment/transaction history |
| `POST` | `/api/payments/webhook` | Stripe (signed request) | Signature-verified payment confirmation/refund handling (mounted with `express.raw()`) |
| `ALL` | `/api/payments/sslcommerz/{success,fail,cancel,ipn}` | SSLCommerz gateway / browser redirect | SSLCommerz callbacks; `success` and `ipn` validate with `validateOrder` before confirming |
| `POST` | `/api/uploads/image` | JWT (any signed-in user) | **Profile image upload to ImgBB** (PNG/JPEG/WebP/GIF, max 4 MB, magic-byte checked, needs `IMGBB_API_KEY`) |
| `POST` | `/api/uploads/document` | JWT role `operator` or `admin` | **Local private document upload** to `server/storage/documents/` (PDF/PNG/JPG/WebP, max 5 MB, magic-byte checked; **not ImgBB**) |
| `GET` | `/api/uploads/documents/:name` | JWT role `admin` or owning `operator` | **Stream a private local document** after ownership check (`inline` response, `private, no-store`) |
| `GET` | `/api/ai/status` | Public | Reports whether an AI provider is configured and which one |
| `POST` | `/api/ai/chat` | Public (optional JWT) | Non-diagnostic guidance and specialist suggestions (rate-limited; `503` if no AI key) |
| `POST` | `/api/contact` | Public (guest or signed in) | Support ticket creation (validated and rate-limited; stored in DB) |
| `GET` | `/api/admin/contact` | Admin | List support tickets |
| `PATCH` | `/api/admin/contact/:id/resolve` | Admin | Update ticket status (`open` or resolved; body `status` equal to `open` keeps it open, otherwise sets `resolved`) |

## Uploads and document storage

`src/routes/uploads.js` and `src/utils/documentStorage.js` implement two intentionally different storage paths. Only profile images use ImgBB; verification documents do **not**.

### Profile images — `POST /api/uploads/image` (ImgBB)

- **Auth:** any valid Bearer JWT (`verifyToken` applies to the whole uploads router).
- **Request:** JSON body `{ "image": "data:image/png;base64,..." }`.
- **Validation:** base64 data-URL pattern (`png`, `jpeg`/`jpg`, `webp`, `gif`), non-empty file, maximum **4 MB** decoded size, and magic-byte sniffing (`sniffImage`) so extension/MIME spoofing is rejected.
- **Storage:** forwarded over HTTPS to `https://api.imgbb.com/1/upload` using `IMGBB_API_KEY`, which stays on the server and is never exposed to the browser.
- **Response:** `{ "url": "<ImgBB URL>" }` (JSON response field; store that URL on the user's `image` field via `PATCH /api/users/me`).
- **If `IMGBB_API_KEY` is missing:** returns `503` — only this profile-image feature is unavailable.

### Verification documents — `POST /api/uploads/document` (local filesystem)

- **Auth:** valid Bearer JWT **and** role `operator` or `admin` (`requireRole("operator", "admin")`). Patients (`user`) receive `403`. Operator approval is **not** required to upload, because applicants upload documents before verification.
- **Request:** JSON body `{ "document": "data:application/pdf;base64,...", "filename": "license.pdf" }` (`filename` is optional and only used as a sanitized display name in the response).
- **Allowed types and size:** **PDF, PNG, JPG/JPEG or WebP** (no GIF for documents), maximum **5 MB** decoded. Validation checks data-URL MIME, non-empty/canonical base64, 5 MB size limit, file magic bytes (`%PDF-`, PNG, JPEG or WebP headers) and MIME-to-content match.
- **Storage location:** `server/storage/documents/` (computed in `src/utils/documentStorage.js` as the `storage/documents` directory inside this server app). The directory is created on demand with `fs.mkdirSync(..., { recursive: true })` and files are written with an unguessable random hex name using exclusive creation (`wx`).
- **Filename and response:** stored filenames are 32 lowercase hex characters plus extension (for example `<32-hex-chars>.pdf`), returned inside `url` as `/api/uploads/documents/<generated-name>`. The JSON response is HTTP `201` with `{ url, kind, name, size }`, where `kind` is `pdf` or `image`, `name` is the sanitized original filename, and `size` is the byte count.
- **Ownership:** for an operator upload, the generated filename is added (`$addToSet`) to `User.uploadedDocumentNames` in MongoDB. If recording ownership fails, the just-written file is deleted (best-effort cleanup) and the API returns `500`.
- **ImgBB is not involved:** this route never calls `api.imgbb.com`, never reads `IMGBB_API_KEY` and returns no external ImgBB URL.

### Retrieving local documents — `GET /api/uploads/documents/:name`

- Requires a valid Bearer JWT and role `admin` or `operator`.
- Admins can download any valid stored document for review.
- Operators pass an ownership check based on their `User.uploadedDocumentNames` or a document reference already attached to their own `Doctor.licenseDocumentUrl` / `certificateUrls`. Non-owners receive `403`; invalid filenames receive `400`; missing files receive `404`.
- The server validates the filename against a strict random-hex pattern (`safeDocumentName`), sets the matching `Content-Type`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store` and `Content-Disposition: inline`, and streams the file from disk.
- This `storage/` folder is **not** mounted with `express.static`. Only this authenticated route serves the files. Browser `<img>` tags or plain address-bar links do not send the Bearer header for protected downloads; the React client uses `openProtectedDocument` to fetch with the token and open a Blob URL.

### Local disk persistence and deployment implications

- `server/storage/` is listed in `.gitignore`, so uploaded documents are **not committed or pushed to GitHub**.
- Files remain on the local machine running Express and survive normal `nodemon` restarts as long as that folder is not deleted.
- On platforms with an ephemeral filesystem (such as a default Render web service), locally stored files can disappear on redeploy, restart or instance replacement, and are not shared across multiple instances. For production deployment either attach a persistent disk mounted at the server's `storage/` directory (or `storage/documents/`) and back it up, or change storage to a persistent object store. The doctor application also accepts external `http(s)` document URLs as an alternative to uploading a file.

## Authentication

Protected endpoints expect:

```text
Authorization: Bearer <Better Auth JWT>
```

The server fetches JWKS from `${AUTH_BASE_URL}/api/auth/jwks`, verifies issuer/audience/signature, then loads the current user from MongoDB so role and blocked status are always fresh. Roles are `user` (patient), `operator` (doctor/clinic) and `admin`. Doctor identity for operator routes is derived from the session's `Doctor` record, never from request input. Blocked users and suspended operators are rejected with `403`; invalid or missing tokens return `401`; insufficient role returns `403`.

User IDs are stored as string UUIDs to match Better Auth's `generateId` configuration on the client.

## Payment verification

- **Stripe:** `POST /api/payments/webhook` is mounted with `express.raw()` before `express.json()` and verifies the `stripe-signature` header with `STRIPE_WEBHOOK_SECRET`. It handles `checkout.session.completed` and `checkout.session.async_payment_succeeded` only when `payment_status` is `paid`, `appointmentId` metadata is present, and patient/amount checks pass (within a 0.01 fee tolerance). If an appointment was cancelled while checkout was in flight, the handler attempts an automatic Stripe refund instead of confirming it. Expired or failed checkout events mark unpaid pending transactions/appointments accordingly.
- **Stripe status page reads:** `GET /api/payments/session/:id` retrieves Stripe session status read-only for the owning patient. Refunds on paid Stripe cancellations call Stripe's refund API before marking transactions/appointments refunded.
- **SSLCommerz Sandbox:** `success` and `ipn` callbacks call the gateway's `validationserverAPI.php` (`validateOrder`) and verify `tran_id`, `VAL_ID` and exact amount before writing a paid transaction and confirming the appointment. `fail` and `cancel` never confirm payment; they only record unsuccessful statuses on non-paid transactions and redirect the browser.
- **Client redirects:** `/payment/success`, `/payment/fail` and `/payment/cancel` on the Next.js client are user-interface redirects only and never independently confirm payment.
- **SSLCommerz callback URL caveat (current implementation):** `initSslCommerz` uses `getClientUrl()` (the first value in `CLIENT_URL`) as `baseUrl` for `success_url`, `fail_url`, `cancel_url` and `ipn_url`, producing `<CLIENT_URL>/api/payments/sslcommerz/...`. However, those endpoints live on this Express server, while Next.js serves pages at `CLIENT_URL`. In addition, post-verification redirects send browsers to `${CLIENT_URL}/payment/success?ref=...&verified=...` (or `${CLIENT_URL}/payment/fail?reason=...` for failed validation and `fail`/`cancel`). Therefore, for SSLCommerz sandbox/live testing you must route/proxy `<CLIENT_URL>/api/payments/sslcommerz/*` to Express while keeping frontend routes on Next.js (and expose a publicly reachable URL; gateways cannot call `localhost`). Review this before relying on SSLCommerz in production.

## Deployment (Render)

> **Deployment is pending.** This server is running locally and has **not** been deployed to Render or any other host yet.

1. Import the server repository (`https://github.com/tniha10/caresync-server`) as a new **Web Service** on Render. For the standalone repository, `package.json` is at the repository root; if importing a monorepo subfolder, set Root Directory to `server`.
2. Use Build Command `npm install` (or `npm ci`) and Start Command `npm start` (`node src/server.js`), with health check path `/api/health`.
3. Configure environment variable **names** in Render's dashboard (values only in Render's secret settings, never in README files):
   - Core: `MONGODB_URI`, `MONGODB_DB_NAME`, `CLIENT_URL` (deployed client origin), `AUTH_BASE_URL` (same deployed client origin, matching client `BETTER_AUTH_URL`), and optionally `TRUST_PROXY` (default `1` suits a reverse proxy).
   - Selected payment gateway: `PAYMENT_GATEWAY`, `CURRENCY`, and either Stripe keys (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`) or SSLCommerz keys (`SSLCOMMERZ_STORE_ID`, `SSLCOMMERZ_STORE_PASSWORD`, `SSLCOMMERZ_IS_SANDBOX`).
   - Optional integrations as used: `GEMINI_API_KEY`/`GEMINI_MODEL` or `OPENAI_API_KEY`/`OPENAI_MODEL`, `IMGBB_API_KEY` (profile images only), and support notification variables (`RESEND_API_KEY` or SMTP settings if `nodemailer` is installed via a custom build step).
4. On the Vercel client, set `NEXT_PUBLIC_API_URL` to this deployed Render origin and `BETTER_AUTH_URL` to the Vercel origin, then redeploy the client after environment changes.
5. Register the Stripe webhook at `<deployed Render origin>/api/payments/webhook` in the Stripe Dashboard and set the matching `STRIPE_WEBHOOK_SECRET` on Render. For SSLCommerz, use publicly reachable callback routing and review the `CLIENT_URL` callback caveat above.
6. Address document persistence before real use: because verification documents are stored on local disk under `storage/documents/` (and `storage/` is git-ignored), attach a Render Persistent Disk covering that `storage` directory (or migrate document storage to durable external storage) and back it up.
7. Do not run `npm run seed` against a production database unless you explicitly want 6 labelled demo specialist profiles; remove sample data before real clinical use.
8. Smoke-test `/api/health`, CORS from the deployed client origin, JWT verification/JWKS issuer matching, booking and slot collisions, protected document upload/download permissions, profile image uploads and payment callbacks after deployment.

## Notes

- Sample doctors seeded by `npm run seed` have `isSample: true`, `SAMPLE-BMDC-*` license numbers and no linked operator login accounts (`userId` values are synthetic `sample-*` strings, and no `users` records are created). Register an operator account and submit a doctor application to manage real profiles; remove seeded samples before any real clinical use.
- The server does not serve static frontend files, and it does not publicly serve `storage/` as static files. The client's `NEXT_PUBLIC_API_URL` points to this API, and private documents are streamed only through `GET /api/uploads/documents/:name` with JWT and role/ownership checks.
- `.env` is git-ignored; only `.env.example` is tracked. Keep secrets in local environment files or the hosting provider's secret settings, never in source control or README files.
