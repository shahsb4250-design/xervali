# XERVALI 3.0 — Vercel release validation
Date: 29 December 2026

## Outcome
38 automated test groups passed, 0 failed, 0 skipped. These groups contain many individual assertions; the count is of groups, not every assertion. Node 24.24.0. Tests use disposable data, synthetic passwords and mock integrations. No production customer data, owner password, private key or hosted database secret is included.

| Area | Validation outcome |
|---|---|
| Unit tests | PASS — owner creation and password hashing, role transitions, validators, checkout calculation, payment idempotency, cancellation, TOTP, encryption and Vercel URL normalization |
| Customer API | PASS — signup/login/logout, authentication, wishlist, search/filter/sort, orders, reviews, coupons, loyalty, concierge, serial verification |
| Admin API | PASS — product/category/coupon CRUD, order status, cash payment confirmation, customer access, notifications, settings, analytics and export |
| Security | PASS — access-control boundaries, role injection, wrong password, CSRF/origin, invalid IDs and input, request size, session revocation, rate limits, MFA replay, private paths, CSV formula escaping |
| Admin ownership transfer | PASS — exact initial email, one owner, no duplicate bootstrapping, failed unauthorized elevation, promotion, self-demotion after promoting backup, last-admin protection, fresh login, password change, audit, cold-start persistence, concurrent demotion |
| Store transactions | PASS — SQLite durability/rollback, hosted-adapter optimistic writes/rollback and concurrent inventory reservations, order and payment idempotency |
| Frontend | PASS — real storefront JavaScript executed against HTTP API with a DOM-adapter harness: public views, checkout, customer and admin forms, roles, password changes |
| Hosted-system integration | PASS (simulated PostgREST) — two independent Vercel handler instances, shared state, rewrite/query forwarding, cold-start bootstrap, role races, database outage, catalog, COD, wishlist, chat, revenue, loyalty, staff operations, competing orders |
| HTTP concurrency | PASS — 60 parallel catalog/health requests on a local disposable instance; not a production capacity benchmark |
| Google | PASS (mock signed credentials) — signature, issuer/audience, verified email, expiry, spoofed credential/account collision rejection; supplied public client ID and headers verified |
| Stripe | PASS (mock provider/webhook) — signed events, amount and session validation, replay, failure/retry and stock release |
| Recovery | PASS (mock email provider) — single-use reset code, old-session revocation |
| Responsive CSS/browser E2E | NOT VERIFIED — attempted Playwright Chromium run; the installed launcher references missing /usr/lib/chromium/chromium, so the browser could not start |
| Production Vercel/Supabase | NOT LIVE-TESTED — no deployment project or credentials supplied; protocol, configuration and SQL reviewed, database transport simulated; migration must be run and live deployment checked by owner |
| Real Google sign-in, Stripe, email | NOT LIVE-TESTED — require the real deployed domain, authorized OAuth origin and provider account settings |

## Test matrix
The exact named test groups and pass/fail results are in TEST_RESULTS.txt. Re-run independently with Node.js 24.x:

    npm ci
    npm test

The final archive was independently extracted into a fresh directory; offline npm ci, production build and all 38 test groups passed again. No npm runtime dependencies are installed. The optional real browser script is in scripts/browser-test.py and requires a functioning Chromium installation.

## Acceptance steps before public launch
1. Run database/supabase.sql in a new dedicated Supabase project and configure the server-only variables in Vercel.
2. Deploy the complete project, not the static build alone. Check /api/health returns PostgreSQL (Supabase).
3. Confirm the sole initial admin signs in with the password set in OWNER_PASSWORD. New accounts must be customers. Test promotion with a disposable password account, logout/login, and then demotion. Keep at least one administrator.
4. Confirm roles/users/orders persist after a fresh function cold start. Review role-change history.
5. Check the actual UI on desktop and mobile; exercise customer signup, catalog, basket, COD, delivery workflow, wishlist, chat, account security.
6. Authorize the deployed origin in Google Console and perform an actual Google sign-in using a test customer.
7. If using Stripe or recovery email, use provider test mode first and confirm real delivery/webhooks.
8. Replace sample products and verify actual prices, stock, currency, taxes, delivery, business terms and privacy requirements before taking orders.

## Design decisions and remaining risks
- The requested owner email is fixed and reserved. Its initial password is deliberately NOT hardcoded or included in this release; it is read from a private server-side deployment setting and hashed when the database is initialized. A password already shared in chat should be replaced before going live.
- Prevent removing the final administrator to protect against accidental lockout. Every admin can manage roles, including self-demotion, as long as another admin remains. Only password-sign-in accounts can become administrators.
- Hosted PostgreSQL uses one JSON state record with compare-and-swap for correctness and rate-limit rows for shared throttling. Suitable only as a small-store starter; scalability and persistent database backup/restore require separate evaluation.
- Production deployment and the actual browser were not completed here; the green automated suite does not establish zero defects or universal production readiness.
