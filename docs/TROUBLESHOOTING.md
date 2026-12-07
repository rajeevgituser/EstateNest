# Troubleshooting

## Windows `npm run dev` fails in `tsx`

On the current Windows + Node.js 24.19.0 environment, `npm run dev` (`tsx watch src/server.ts`) fails before application startup. The reproduced error is `uv_os_get_passwd returned ENOMEM` from `node:os.userInfo`, called by the `tsx` temporary-directory helper. This is an environment/dependency-runtime incompatibility; application startup and Mongo configuration are not reached. The project does not catch or suppress this error.

Use the documented build-and-run path while this host remains affected:

```powershell
cd backend
npm run build
npm start
```

`npm start` launches `node dist/server.js`. It was verified in this environment with an isolated MongoDB instance and returned HTTP 200 from `/api/health`. Development watch mode should be retried after the Node/tsx environment issue is resolved or compatible upstream versions are available.

## MongoDB integration and browser tests

Set `MONGODB_TEST_URI` and `MONGODB_TEST_DB_NAME` only to an isolated test database; the name must end in `_test`. The browser setup starts its own frontend/backend processes and expects the test database to be reachable. Never point either variable at production data. If MongoDB is unavailable, tests should be treated as blocked rather than passing.

## Email and image delivery

Email verification and recovery logic require an enabled backend email provider for real delivery. Local tests use a sink and do not demonstrate external delivery. Local image storage is configured by `PROPERTY_IMAGE_STORAGE_PROVIDER=local`; cloud object storage is not configured in this project.
