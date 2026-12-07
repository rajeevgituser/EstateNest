# EstateNest

EstateNest is a React and TypeScript property marketplace frontend with an Express, TypeScript, and MongoDB API. The existing Vite frontend was preserved and extended.

## Current implementation status

Implemented: responsive home and search pages; API-backed published property search and details; registration, login and durable refresh sessions; email verification and password recovery token workflows; account pages; server-validated advertiser onboarding for verified accounts; owner-scoped draft listing creation, editing, preview, image management and submission for review; administrator review, approval, rejection, archival, dashboard counts, user listing, and audit history; private advertiser profile fields with a restricted public projection; published-only public property endpoints; favorites and advertiser inquiry pages; and Playwright browser coverage. Keyword, location, category, transaction, price, bedrooms, bathrooms, area, furnishing, possession, amenities, sort, and pagination filters are backed by MongoDB queries.

Advertiser access uses the existing `User.role` field. A verified signed-in user can explicitly enable advertiser access; this does not grant administrator privileges. Advertisers can manage only their own drafts and rejected listings; submitting moves a listing to `pending_review`. Only an administrator can approve or reject pending submissions. Approval publishes the listing; rejection requires a reason visible to the owner. Published listings cannot currently be edited by advertisers. Images are validated and stored on local disk through a replaceable storage interface; no cloud storage adapter is included. Profile display name, type, and business description can appear on published listing details; contact number and business address remain private to the advertiser. This is not production-ready.

## Requirements

- Node.js 20.19+ (Vite 8 requires a recent Node release)
- npm
- MongoDB local or Atlas connection

## Setup and run

```powershell
cd frontend
npm install
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
npm run dev
```

In another terminal:

```powershell
cd backend
npm install
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
# Edit backend/.env and set a private random JWT_SECRET and MONGODB_URI.
npm run dev
```

The frontend defaults to `http://localhost:4000/api`. Override it with `VITE_API_URL`. The backend defaults to port 4000 and allows the origin set by `FRONTEND_URL` (default `http://localhost:5173`). Set `PUBLIC_SITE_URL` to the canonical public site origin to enable the API sitemap at `/api/sitemap.xml`; unset configuration returns 503 instead of publishing localhost or a guessed host. Never commit `.env` or put API secrets in `VITE_` variables.

On Windows with Node.js 24.19.0, the backend `npm run dev` command currently fails inside `tsx` before application startup (`uv_os_get_passwd returned ENOMEM`). Use `cd backend; npm run build; npm start` on this host; the built-server health endpoint was verified. See [Troubleshooting](docs/TROUBLESHOOTING.md).

## Checks

```powershell
cd frontend
npm run build
npm run lint
cd ../backend
npm test
npm run typecheck
npm run build
npm run lint
npm run test:e2e
```

Database integration tests use a dedicated test database only. Set `MONGODB_TEST_URI` to a test-cluster URI and `MONGODB_TEST_DB_NAME` to a database name ending in `_test`, then run `npm run test:integration` from `backend`. The test suite refuses to run without both values and removes only records created during that run; it never drops the database.

## API outline

- `GET /api/health`
- `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`
- `GET /api/properties` (query: `q`, `type`, `city`, `locality`, `pinCode`, `category`, `minPrice`, `maxPrice`, `bedrooms`, `bathrooms`, `minArea`, `maxArea`, `furnishing`, `possessionStatus`, `amenities`, `sort`, `page`, `limit`, `featured`)
- `GET /api/properties/:id` (published only)
- `POST /api/advertiser/onboard` (authenticated, verified user; upgrades only `user` to `advertiser` and returns a renewed access token)
- `GET /api/advertiser/listings`, `GET /api/advertiser/listings/:id` (authenticated advertiser/admin; owner-scoped)
- `POST /api/properties`, `PATCH /api/properties/:id` (verified advertiser/admin; create or edit an owned draft; server controls owner/status)
- `PATCH /api/properties/:id/submit` (verified advertiser/admin; moves an owned draft to review, never directly publishes)
- `PATCH /api/properties/:id/archive` (owner-scoped archival of eligible drafts/rejected listings; removes image references and attempts file cleanup)
- `POST /api/properties/:id/images` (owner-scoped draft upload; JPEG/PNG/WebP, 8 MiB each, up to 8 per request and 20 per listing)
- `PATCH /api/properties/:id/images/order`, `DELETE /api/properties/:id/images/:imageId` (owner-scoped draft image ordering, cover selection, and removal)
- `GET /api/properties/:id/images/:imageId/content` (published images public; unpublished images owner-only)
- `GET /api/advertiser/profile`, `PUT /api/advertiser/profile` (authenticated advertiser profile)
- `GET /api/admin/properties?status=pending_review|published|rejected|archived` and `GET /api/admin/properties/:id` (admin-only queues and review details)
- `POST /api/admin/properties/:id/approve` and `POST /api/admin/properties/:id/reject` (admin-only decisions; rejection requires a reason)
- `POST /api/admin/properties/:id/archive` (admin-only archive of published listing with a reason)
- `GET /api/admin/stats`, `GET /api/admin/users`, `GET /api/admin/audit` (admin-only operational overview; user responses omit credential data)
- `GET /api/sitemap.xml` (published property URLs; requires configured `PUBLIC_SITE_URL`)
- `POST /api/inquiries`, `GET /api/inquiries/mine`, `PATCH /api/inquiries/:id`
- `GET /api/favorites`, `PUT /api/favorites/:propertyId`, `DELETE /api/favorites/:propertyId`

Authenticated routes use `Authorization: Bearer <accessToken>`. Validation failures return HTTP 400 with field issues. Public property endpoints never return drafts or other unpublished states. MongoDB integration and browser tests require a dedicated database name ending in `_test`. Configure HTTPS, trusted proxy/rate-limit behavior, email delivery, external image storage, database backups, and an operational process for granting administrator roles before deployment. See [Administrator moderation workflow](docs/ADMIN-MODERATION-WORKFLOW.md), [Security controls and limitations](docs/SECURITY.md), and [Troubleshooting](docs/TROUBLESHOOTING.md).

Local image storage uses `PROPERTY_IMAGE_STORAGE_PROVIDER=local` and `PROPERTY_IMAGE_STORAGE_DIR` (default `backend/storage/property-images`, ignored by Git). See [Image storage and advertiser profile policy](docs/IMAGE-STORAGE-AND-ADVERTISER-PROFILES.md) for validation and privacy details. Cloud object storage and image re-encoding/ malware scanning are not configured or verified.
