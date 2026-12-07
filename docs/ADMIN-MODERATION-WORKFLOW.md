# Administrator moderation workflow

## Status transitions

| Current status | Action | Result | Authority |
| --- | --- | --- | --- |
| `draft` | Submit | `pending_review` | Verified owner advertiser/admin |
| `rejected` | Correct listing or images | `draft` | Verified owner advertiser/admin |
| `rejected` | Resubmit unchanged | `pending_review` | Verified owner advertiser/admin |
| `pending_review` | Approve | `published` | Administrator only |
| `pending_review` | Reject with reason | `rejected` | Administrator only |
| `published` | Archive with reason | `archived` | Administrator only |
| `draft` or `rejected` | Archive | `archived` | Verified owner advertiser/admin |

Approve/reject operations require `pending_review`; admin archival requires `published`. Conditional MongoDB updates prevent repeated or concurrent decisions from changing a different state. Rejection and admin archive reasons are required (10–1000 trimmed characters). Every admin decision appends reviewer ID, action, timestamp, and optional reason to `moderationHistory`. Property API views omit reviewer IDs; the admin audit endpoint is protected. Advertisers see rejection reasons and can edit/re-submit. Published listings cannot be edited by advertisers, so changes do not bypass re-review.

Only the existing `User.role === "admin"` role authorizes moderation. There is no public admin assignment route; provisioning is a trusted operational task. Advertisers cannot set status in request bodies. Public search, details, and image access expose only published content (apart from owner/admin access to private listing images).

## API

- `GET /api/admin/properties?status=pending_review|published|rejected|archived` lists a queue; defaults to pending review.
- `GET /api/admin/properties/:id` returns listing details, public advertiser profile fields, images, and decision history.
- `POST /api/admin/properties/:id/approve` publishes a pending listing.
- `POST /api/admin/properties/:id/reject` requires `{ "reason": "..." }`.
- `POST /api/admin/properties/:id/archive` requires a reason and archives a published listing.
- `GET /api/admin/stats`, `GET /api/admin/users`, and `GET /api/admin/audit` are admin-only. User responses omit credential and token fields.

Every endpoint requires authentication and the admin role. Admin review can access unpublished image bytes through the image endpoint. Ordinary users and advertisers receive 403 for admin operations.

## Test isolation

Integration tests require a database name ending in `_test` and remove only IDs created by the test run. Browser tests use the dedicated E2E database and `.playwright/property-images`; teardown removes recorded fixture IDs and that dedicated image directory. No database is dropped.
