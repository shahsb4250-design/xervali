# XERVALI 3.1 — Motion & Studio release validation
Date: 31 December 2026

## Automated result
49 test groups passed, zero failed, zero skipped on Node 24.24.0. A fresh dependency-free install and production build passed. The original 38 groups were retained; 11 new groups validate this version. Tests use isolated SQLite databases, fake hosted PostgREST, synthetic accounts and mocked external providers.

| Module | Validation |
|---|---|
| Storefront | Existing public and account pages, manual collection carousel navigation, quick add, bag persistence, wishlist, filters, checkout, order history, review, concierge and safe text encoding |
| Motion and responsive design | Styles include hero animation, reveal, hover and reduced-motion support; automated source/DOM tests pass. Visual QA requires a real browser. |
| Analytics | Actual paid-order totals by payment date, 7/30/90/365-day date ranges, prior period, AOV, order status, paid item sales, empty data, invalid period rejection |
| Inventory | Signed multi-product changes, validate-without-partial-write, rollback, repeated operation idempotency, movement history, catalogue consistency, CSV and concurrent remote mock writes |
| Orders | Existing checkout and fulfillment, private notes accessible to administrators only, customer isolation, status/payment search filters and exports |
| Customers | Search, role protection, segmentation, lifetime paid order statistics and CSV; protected credentials never returned |
| Promotions | Existing coupon validation/creation, pause and enable changes checkout discount eligibility, malformed status rejection |
| Settings | Homepage merchandising inputs, URL validation, escaped text, clearing restores fallback theme, existing settings preserved |
| Activity | Human administrator actions, resource/actor/date and bounded history; private note text not exposed in general audit |
| Security | Server role checks for all new reads and writes, session revocation, MFA, password hashing, CSRF, request limits, rate limiting, token and webhook validation |
| Hosted-system tests | Two serverless handler instances share simulated persistent DB, concurrent stock adjustments and replay protection, consistent role changes and order reservation |
| Real production data | No live writes or test orders performed during automated tests; new fields are additive and do not require resetting database or re-bootstrap |
| External providers | Real Google sign-in, Stripe payment and recovery delivery were not tested by this release's automated suite. Existing provider mock tests retained. |

## Reference patterns
The feature selection was informed by the documentation of established commerce platforms, not their proprietary designs:
- Shopify admin search and activity logs: https://help.shopify.com/en/manual/shopify-admin/admin-search and https://help.shopify.com/en/manual/shopify-admin/activity-logs
- Shopify bulk actions: https://help.shopify.com/en/manual/shopify-admin/productivity-tools/bulk-actions
- WooCommerce analytics and order reports: https://woocommerce.com/document/woocommerce-analytics/ and https://woocommerce.com/document/woocommerce-analytics/orders-report/

## Release acceptance
- See TEST_RESULTS.txt for exact named test groups, result and timing.
- Re-run: npm ci; npm test. Build output: client/dist.
- Real browser layout and production administrator workflow should be smoke-tested on the final deployed URL (desktop/mobile, administrator sign-in, reports, search, safe test stock adjustment with reconciliation).
- Historic activity is not backfilled; new actions create new log records. Paid revenue includes order totals; best-seller gross item sales are before order discounts/tax/shipping adjustments. Reports use UTC dates. No sales forecasts or artificial revenue are generated.
- Inventory adjustment history and administrative activity are bounded; operation retry keys are retained for the most recent 500 inventory adjustments. The store remains a small-store architecture using a shared versioned JSON record.
- Vercel deployment uses existing environment settings. Do not drop the database or rerun bootstrap.
