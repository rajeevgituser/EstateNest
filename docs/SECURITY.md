# Security controls and operational limits

This document describes the controls present in this repository. It is not a penetration-test report or a security certification.

## Authentication and authorization

- Passwords are hashed with bcrypt. The backend issues short-lived bearer access tokens and stores only hashes of refresh credentials in MongoDB sessions. Refresh credentials travel in an HttpOnly cookie; frontend JavaScript does not read them.
- Refresh requests rotate credentials, detect reuse, and support current-session and account-wide revocation. Password reset revokes existing sessions. Email verification and recovery delivery depend on the configured backend email provider; the test sink is not production delivery.
- State-changing requests that use the refresh cookie require the CSRF token/header flow. Credentialed CORS is restricted to the configured frontend origin. Production must use HTTPS so Secure cookies are sent.
- Admin APIs check `User.role === "admin"` on the server. Advertiser APIs check authenticated ownership and allowed property state. Public property APIs query only `published` records. Admin role provisioning is an operational responsibility; no public admin signup exists.
- Inquiry and favorite APIs scope reads/writes to the owning user or property advertiser. Public advertiser data is limited to display name, type, and business description; phone, address, account email, password hashes, and session/token hashes are not part of public property responses.

## Property moderation

Advertisers can submit their own draft or rejected listing for review. Only administrators can approve or reject a `pending_review` listing; rejection requires a reason. Published listings can be archived by an administrator with a required reason. The backend uses conditional status updates and records reviewer, action, timestamp, and reason in property moderation history. Public reads exclude every state except `published`.

## Uploads

Property image upload is authenticated and owner-scoped. Files are stored through the configured storage abstraction, use opaque identifiers, are bounded by count and size, and are checked for supported image content. Draft image bytes are private to the owner and administrators; published image access follows public listing status. The current configured local provider is for development. Production object storage, CDN policy, malware scanning, and edge-level abuse controls have not been independently exercised here.

## HTTP, validation, and rate limits

The Express app uses Helmet, JSON request-size limits, Zod validation, Mongo identifier parsing, centralized error handling, and route-specific rate limits for sensitive flows. Search text is escaped before regular-expression use, and public results are paginated. CORS must be configured with the exact deployed frontend origin; do not use a wildcard with credentials.

## Secrets and deployment

Keep backend `.env` files out of source control. Configure `JWT_SECRET`, MongoDB credentials, exact frontend origin, cookie settings, and email-provider credentials only in the deployment secret manager. Never expose backend credentials through `VITE_*` variables. Use TLS, restricted database network access, least-privilege database accounts, backups, and log redaction in deployment. Review `.env.example` for the current configuration surface.

## Known gaps and unverified controls

- The SPA serves a generic HTML shell. Client-side metadata helps sharing after JavaScript runs, but it does not guarantee crawler indexing; server rendering or prerendered public pages would be needed for dependable SEO.
- Email delivery, deployed HTTPS/cookie behavior, object storage, backups, and production monitoring require real environment configuration and were not tested here.
- Security checks are implementation review plus automated tests. There has been no independent penetration test, external vulnerability assessment, or production traffic/load test.
