# EstateNest authentication architecture

## Session model

EstateNest keeps a 15-minute HS256 access JWT in React memory and adds one
MongoDB-backed refresh session per browser/device. The refresh credential is a
cryptographically random opaque value, stored only as a SHA-256 hash. It is
transmitted only in an HttpOnly, SameSite=Strict cookie (Secure in production);
the frontend never reads or persists it. Each access JWT is bound to one
session ID, so logout revokes that device immediately. `User.tokenVersion`
remains an emergency account-wide revocation counter and is advanced after
password reset.

Refresh rotates the stored hash atomically. A short concurrency grace window
recognizes a duplicate in-flight use without revoking the winning session;
later presentation of any rotated hash revokes that session as token reuse.
Refresh and logout are rate-limited. Refresh requires a per-session HMAC CSRF
value obtained from a credentialed, exact-origin endpoint and echoed in
`X-CSRF-Token`; the session stores its hash. The refresh cookie is SameSite
Strict, and credentialed CORS allows only the configured frontend origin.
Access tokens remain bearer credentials and are not stored in localStorage.

## Email and account recovery

Email verification and password recovery use independent, cryptographically
random, single-use tokens. MongoDB stores only their SHA-256 hashes and
expiration times. Mail is sent through configurable SMTP. With email disabled,
account/token state is still maintained, but APIs and UI explicitly report
that delivery is unavailable; no delivery is claimed. Email must be verified
before a user can enable advertiser access, create or edit drafts, or submit a
draft for review. A verified user can explicitly transition the existing
`User.role` from `user` to `advertiser`; the backend derives the account ID
from the authenticated session and never accepts a client role. The operation
issues a replacement short-lived access token with the new role. An existing
`admin` remains `admin`. Draft submission changes status to `pending_review`;
only a separate administrative moderation operation should publish a listing.
Public property search and detail routes continue to query `status: published`.

The advertiser listing API scopes each read and update to the authenticated
owner. Draft edits require `status: draft`, and strict request validation
rejects client attempts to set owner, status, featured state, or image data.
The editor currently supports the established property fields but not image
upload, deletion, or administrator review tooling.

Forgot-password responses are generic. A successful reset invalidates every
refresh session and increments the account-wide token version. Logout revokes
only the current session. Email delivery failures are logged by event type and
error class only, never with addresses, links, or tokens.

## Configuration

Set `EMAIL_ENABLED=true` and configure `EMAIL_HOST`, `EMAIL_PORT`,
`EMAIL_USER`, `EMAIL_PASSWORD`, `EMAIL_FROM`, and `FRONTEND_URL` to send mail.
Keep these settings in the backend environment, never in Vite variables.

## Deployment transition

Access tokens issued before the session-ID claim was introduced are rejected;
users must sign in again after deployment. Existing accounts without
`verifiedAt` remain unverified and must use the verification resend flow after
SMTP is configured. They are not silently marked verified by the upgrade.
Refresh sessions have a 30-day absolute lifetime; rotation does not extend it.
