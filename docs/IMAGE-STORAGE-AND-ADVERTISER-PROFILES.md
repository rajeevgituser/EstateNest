# Image storage and advertiser profile policy

## Property image storage

Property documents keep image metadata and a generated API URL, not binary image content. `ImageStorage` in `backend/src/imageStorage.ts` defines the `put`, `get`, and `delete` boundary. The configured implementation for this phase is local disk only. It writes randomly named files under `PROPERTY_IMAGE_STORAGE_DIR`; the default is `backend/storage/property-images`, which is ignored by Git. Set `PROPERTY_IMAGE_STORAGE_PROVIDER=local`. Unsupported providers fail backend startup rather than silently falling back.

Uploads require an authenticated, verified advertiser/admin who owns an editable draft. Multer accepts up to 8 files per request, 8 MiB per file; a listing can contain up to 20 images. The server checks JPEG, PNG, or WebP signatures and selected container structure, derives MIME type and extension from content, and generates an opaque UUID file name. The submitted file name and MIME type are not trusted. SVG is rejected. Storage keys are excluded from normal API projections. Draft content is served only to its owner; published listing image content is public. Images are ordered by integer metadata and exactly one image is designated primary when a draft has images.

Image bytes are not decoded and re-encoded by an image library in this phase; structural signature checks are not a malware scan or complete decoder validation. Production should add decode/re-encode limits and scanning as appropriate, HTTPS, durable object storage, backup/retention policy, and cleanup monitoring. No cloud storage provider has been configured or tested.

Removing an image first saves its removal from the listing and then deletes its local file. Archiving an eligible draft/rejected listing clears its image references and then attempts file cleanup. Cleanup failures are logged without exposing storage paths or credentials; an operational reconciliation job is not included. Published listings cannot use advertiser image-management routes.

## Advertiser profile privacy

The existing advertiser role remains the authorization source; no client-supplied role or owner ID is trusted. Profile fields live on the user record:

| Field | Visibility |
| --- | --- |
| `displayName` | Included on published property detail responses |
| `advertiserType` | Included on published property detail responses |
| `businessDescription` | Included on published property detail responses |
| `contactNumber` | Private; returned only by the authenticated advertiser profile endpoint |
| `businessAddress` | Private; returned only by the authenticated advertiser profile endpoint |

Public property endpoints select only the three public profile fields and do not return the owning account's email, legal account name, contact number, or business address. The authenticated profile endpoint is limited to the signed-in advertiser/admin. Fields are trimmed and validated server-side. Email verification remains required for profile changes and listing submissions.

## Listing fields

Existing area/unit, furnishing, amenities, locality, city, and PIN code fields are reused. `possessionStatus` (`ready_to_move` or `under_construction`) was added because the schema had no equivalent. Only published listings are visible through public search and public property detail APIs; upload/manage operations are restricted to owned drafts and ordinary advertisers cannot publish directly.
