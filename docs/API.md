# EstateNest API

Base URL: `http://localhost:4000/api`. JSON responses use `{ error }` for failures and return validation issues on HTTP 400. Protected routes use `Authorization: Bearer <accessToken>`; access tokens expire after 15 minutes.

| Method | Path | Access | Behavior |
| --- | --- | --- | --- |
| GET | `/health` | Public | API process health |
| POST | `/auth/register` | Public, rate limited | Create an unverified account, hash the password, and request a verification email; returns `verificationRequired` and whether delivery was available |
| POST | `/auth/login` | Public, rate limited | Sign in only after email verification; returns a short-lived access token and sets an HttpOnly refresh cookie |
| GET | `/auth/csrf` | Exact configured frontend origin | Get the CSRF token associated with the refresh-cookie session |
| POST | `/auth/refresh` | Refresh cookie + CSRF + exact origin | Rotate the refresh credential and issue a new short-lived access token |
| POST | `/auth/logout` | Signed in | Revoke the current device session |
| GET | `/auth/me` | Signed in | Return current user |
| POST | `/auth/verify-email` | Public, single-use token | Verify an account; expired and reused tokens are rejected |
| POST | `/auth/resend-verification` | Public, rate limited | Request verification instructions; response does not reveal account existence |
| POST | `/auth/forgot-password` | Public, rate limited | Request recovery instructions with a generic response |
| POST | `/auth/reset-password` | Public, single-use token | Set a new password and revoke all active sessions |
| GET | `/properties` | Public | Search published listings, sort and paginate |
| GET | `/properties/:id` | Public | Read a published listing only |
| POST | `/properties` | Advertiser/admin | Create a draft listing |
| PATCH | `/properties/:id/submit` | Listing owner | Submit a draft/rejected listing for review |
| POST | `/inquiries` | Public, rate limited | Persist an inquiry for a published listing; consent is required |
| GET | `/inquiries/mine` | Signed in | Read leads for listings owned by the caller |
| PATCH | `/inquiries/:id` | Listing owner | Set lead status (`new`, `contacted`, `closed`) |
| GET | `/favorites` | Signed in | Read saved published listings |
| PUT | `/favorites/:propertyId` | Signed in | Save a listing idempotently |
| DELETE | `/favorites/:propertyId` | Signed in | Remove a saved listing |

Search accepts `type`, `city`, `locality`, `pinCode`, `category`, `minPrice`, `maxPrice`, `bedrooms`, `furnishing`, comma-separated `amenities`, `sort` (`newest`, `price_asc`, `price_desc`), `page`, `limit` (maximum 50), and `featured`. Results contain `items`, `total`, `page`, `limit`, and `pages`.

Registration and login validate emails case-insensitively; email values are trimmed, while passwords are never trimmed or normalized. Password hashes are stored in `passwordHash` and are excluded from normal Mongoose queries. Login deliberately returns the same generic 401 for unknown emails, incorrect passwords, and unverified accounts to limit account enumeration. The login page explains that newly registered accounts require verification and links to the resend flow without changing the API response contract.

Refresh credentials are opaque values stored only as hashes in MongoDB and sent in an HttpOnly, SameSite=Strict cookie (Secure in production). Access JWTs are short-lived and held in frontend memory. Credentialed CORS is restricted to `FRONTEND_URL`; refresh requires a CSRF token and that exact origin. Email delivery requires the backend SMTP environment variables documented in `.env.example`; when delivery is disabled or unavailable, the API and UI do not claim that an email was sent. Test email capture is in-process only and is not enabled by production code.

Administrator provisioning remains an operational task; there is no public administrator registration or role assignment route.
