# XERVALI 4.1 — Account experience and QA
Date: 31 December 2026

## Release validation
- **65 automated tests passed, 0 failed, 0 skipped**; production build and dependency install passed.
- All 61 previous tests retained. New groups cover recovery throttling, token hashing, delivery failure and session revocation; guest and signed-in account navigation and password confirmation; and content staff media upload permissions; refreshed storefront settings in an already-open customer tab.
- Live pre-release check verified the Google Identity Services button renders with the configured client ID. Email recovery was not configured at that time.
- The GitHub workflow runs local Chromium browser QA and public live smoke tests at 1440, 768, 390 and 360 pixel widths. Results are separate from the 65 local tests; consult GitHub Actions after deployment.
- Live read-only Chromium guest checks passed at all four viewport sizes. The local browser job exposed a reduced-motion quick-preview positioning bug; base CSS centering was fixed and the test now checks the dialog bounds at each size. The next run confirmed responsive quick-view and reached the banner publication stage after successful device-image upload and all admin views. It caught stale banners in an already-open customer tab; storefront navigation now refreshes public settings and catalog. The latest browser job must verify the fix.
- Authenticated production Google sign-in, actual Supabase uploads/banner publishing, and live password-reset email delivery require authorized sign-in and configured provider credentials. No claim is made that these operations have passed on production yet. The previous mock/local tests cover the server paths; actual production data must not be altered without controlled test scope.

## Prior release coverage (retained)

# XERVALI 4.0 — Commerce+ Studio release validation
Date: 31 December 2026

## Automated result
61 test groups passed, 0 failed, 0 skipped on Node 24.24.0. The production build and syntax checks passed. The 49 existing groups were retained, and 12 new groups exercised the 4.0 release. Tests use isolated SQLite databases, mock hosted PostgREST/Storage, synthetic accounts and simulated external providers. No real production customer data, bank transfer, email, payment, AI request or order was changed.

| Module | Validation |
|---|---|
| Media | Real WebP bytes uploaded and retrieved in local integration test; anonymous/customer upload denied; SVG rejected; mocked hosted bucket provisioning and authenticated binary upload; product image URL saved |
| Banners | Independent slots, public settings, schedule validation, invalid CTA rejection, administrator authorization, originating form handler rendering slide changes |
| Variants | Exact variant selection required, separate prices and stock, inventory consistency, reservation/cancellation and invalid variant removal, cost privacy |
| Business/payment | Configurable rates and PK city shipping quotes, stale total rejection, manual payment awaiting receipt, verified reference, blocked premature shipping, delivery tracking |
| Finance/procurement | Historical unit cost snapshot, revenue and cost/deduction arithmetic, suppliers, stock receipts, expense and estimated contribution totals |
| Returns/reviews | Verified delivered purchase required for photo upload, attachment ownership check, valid approval/receipt/refund transitions, external refund confirmation |
| Tickets/restock/cart | Account isolation, customer and staff replies, stock availability, saved carts, opt-in abandoned cart eligibility, email unavailable cleanly |
| Staff/security | Existing owner bootstrap and 2FA, password recovery and provider mocks preserved; restricted staff route permissions, permission-change session revocation, active session revocation, no credentials in responses |
| Import/backup/promotions | Atomic CSV/JSON service import, rollback, catalog-only backup, non-overwriting recovery, scheduled coupon eligibility |
| Optional AI/email | Mock Responses API parsed and only valid product IDs returned; opted-in reminder uses provider idempotency key; configuration gate |
| Customer UX | Actual storefront JS/form/action VM with real HTTP API: guide, comparison, recently viewed, support, invoice and shopping tools; all new admin routes and banner publishing; local CSS syntax and motion styles |
| Existing modules | Registration, login, Google signature validation, CSRF, order/checkout, Stripe webhook, coupons, roles, concurrency, analytics, past storefront and admin workflows |

## Visual test limitation
The local Chromium executable was unavailable (the installed launcher pointed to a missing binary). Browser-driven desktop/tablet/mobile tests could not complete in this environment. The JS VM tests do not substitute for visual QA. Production deployment and public smoke checks are performed separately; authenticated production image upload, checkout and external provider calls must be verified by the owner.

## Notes
The API has no npm runtime dependencies. Supabase Storage is provisioned on first image upload with server-only credentials. Image-type validation is based on signatures plus size limits; client compression is performed in a browser. Uploaded media may be retained even if detached from a product. Reviews are public attachments. Full database recovery, automated provider refunds/merchant-wallet processing, real 3D models, full catalog translation and crawler-rendered multilingual pages require additional setup or scope. Finance reports are estimates where historical costs are missing. Exchange rates are configured by the owner, and checkout is USD. Cart reminders are explicit staff actions, not unsolicited campaigns. All previous configuration and existing data remain intact.
