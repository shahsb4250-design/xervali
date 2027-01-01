# XERVALI — Vercel release 4.0.0

A complete storefront and administration application, including source, product imagery, API, hosted persistence, build configuration, migration and automated tests. This release uses Node.js 24 and Supabase PostgreSQL in production. No npm runtime dependencies are required.

## Release 4.0 — Commerce+ Studio

- **Product images:** Admin → Products → choose images or drag/drop from the device. JPEG, PNG and WebP images are resized to at most 1800px and compressed in the browser, uploaded through an authenticated server route, and stored in the public `xervali-public-media` Supabase Storage bucket. Up to eight images with previews, reordering, removal and first-image selection. The bucket is created on the first successful upload using the existing server-only Supabase key; no new env variable or SQL migration is needed. If bucket creation is denied, create a public bucket with that exact name in Supabase Storage and allow JPEG/PNG/WebP/MP4, max file size 3 MiB. Never allow anonymous writes. Uploaded objects may remain in storage when a form is abandoned; removal only detaches an image from the product, not from other references.
- **Banner Studio:** Admin → Banner studio. Configure each of the three hero slides, collection tiles, editorial feature, homepage promotion, shop and About banner; upload an image, edit the text and CTA, toggle visibility and schedule UTC dates. The top announcement is still edited in Admin → Settings. Blank values use defaults. Updates do not require redeployment.
- Animated product entrances, reveal and hover, bag drawer, quick preview, order timeline and interactive drag-through photo gallery. Ordered angle photos can simulate a rotation; this is not a generated 3D model.
- Compare four products, recently viewed, related product suggestions, catalogue preference guide, dark theme, English/Urdu toggle (common interface labels, not translated custom content), saved shopping bags, return requests, support tickets, restock watchlist, verified photo and short MP4 reviews, print/save invoice as PDF.
- Staff permission categories, session revocation, recent/new-browser sign-in history, basic high-value/unverified-payment flags, scheduled coupons, catalog import/backup/recovery, purchase receipts and suppliers, costs and expenses, refund workflow, customer cart reminders and new audit events.
- **Business settings:** select USD, PKR, EUR, GBP or AED as the default storefront and offline payment currency; enter and maintain the actual conversion rate per USD. Customers may choose their own display currency. Product/variant prices, costs, filters, coupons, checkout summaries and report/CSV displays follow the selected currency. The underlying USD-cent ledger remains unchanged; new price inputs are converted to the nearest USD cent. The checkout confirms the exact offline payment currency and amount, and the order/invoice records the original rate and amount. Stripe, if configured, remains USD. Default delivery fee is exactly PKR 500, with no minimum-order free shipping unless enabled. Admin may change the PKR-anchored flat fee/free-shipping threshold and set city overrides in the currently selected currency. Initial indicative rates are based on SBP 31 December 2026 bank customer selling rates (merchant can change them; no automatic rate feed). Historical invoices retain original payment currency and amount. Enable/disable the customer WhatsApp floating button, enter a Pakistani mobile number (03...) or international number (+92...), and customize its prefilled greeting. 
- **Payment methods (full administrators only):** independently rename, enable/disable and edit public customer instructions for COD, bank transfer, Easypaisa, JazzCash and other custom manual methods. Built-in card/COD availability still respects server configuration. Never enter secret keys, passwords or PINs in payment instructions. Manual payment receipt must be independently verified before shipping; custom methods are not automatic gateway integrations. Existing orders retain their original payment details when new settings change. No database migration is required.
- Optional AI shopping assistant: configure server-only `OPENAI_API_KEY` and `OPENAI_MODEL`; authenticated customers can explicitly choose AI matching instead of the local catalog guide. API usage may incur cost. Cart reminder email requires a configured Gmail or Resend sender and `PUBLIC_ORIGIN`; only consented customers and eligible saved carts can receive a reminder. No provider calls are made without configuration.
- Catalog backup restores only missing products/categories; use Supabase provider backups for complete disaster recovery. No destructive full-database restore endpoint is exposed. Full crawler-friendly multilingual product URLs and server-rendered SEO are not included in the hash-based storefront.

The existing Vercel settings, authentication and database data remain unchanged. New fields are initialized lazily. Do not re-run owner initialization or replace your live database. Live Google login, external payment/AI/email and first production image upload require verification using your account/configured credentials.

## What's new in 3.1 — Motion & Studio

- Cinematic, responsive storefront with a manually controlled collection carousel, animated hero, staggered reveal and image hover transitions. Reduced-motion settings disable nonessential motion.
- Quick add-to-bag from product cards, availability and sale filters, clear checkout and existing customer workflows.
- Dedicated admin studio with sales reports for 7, 30, 90 and 365 days; paid revenue by payment date, previous-period comparison, average paid order, order pipeline and gross best-selling item sales.
- Inventory overview, low-stock and sold-out filters, transactional signed bulk adjustments with reason, actor history, retry protection and CSV export.
- Global search across products, orders, customers and coupons; order status/payment filters; product search; customer segments, lifetime paid sales and CSV.
- Admin-only order notes, pause/re-enable coupon controls and recent administrative activity history.
- Homepage headline, label, description and hero image can be edited under Settings. Blank values restore the original design.

**Upgrade existing Vercel installations:** deployment is automatic from the updated GitHub branch. Keep the current Supabase database and environment variables unchanged. New optional fields are initialized when used, so no SQL migration, new environment variable, owner re-bootstrap or data reset is required. The activity and manual stock history starts with actions made using this version, and does not reconstruct earlier events. Activity and inventory histories are bounded (500 records each; UI shows the most recent 200/100 respectively).

## Deploy once to Vercel

**Do not upload only the static build or use a static-only ZIP deploy.** The backend, authentication, roles, payments and persistent data require the complete project and Vercel Node.js Functions.

### 1. Prepare the database (one time)
1. Create a new dedicated project at https://supabase.com/dashboard.
2. Open SQL Editor, create a query, paste the contents of `database/supabase.sql` and run it. The migration creates the state and rate-limit tables and grants access to the privileged server role only. Do not delete these tables during later deployments.
3. In the project's API settings, copy the Project URL and a **secret** key (sb_secret_...) or legacy **service_role** key. Never use a publishable/anon key for the backend. Never share these values or put them into browser code.
4. Keep database backups and enable strong MFA on your Supabase and Vercel accounts.

### 2. Prepare deployment environment variables
Extract the ZIP to a folder. At its root you should see `package.json`, `vercel.json`, `api/`, `client/`, `database/`. Import that entire folder into your own private Git repository and connect it to Vercel, or use the Vercel CLI from the extracted root (see below). Select **Other** as the framework preset and Node.js **24.x**. The included vercel.json specifies the install command, build command, output directory and API function rewrite.

Before the first production deployment, in Vercel Project Settings → Environment Variables, add the following server-only values to the **Production** environment:

| Variable | Value |
| --- | --- |
| SUPABASE_URL | Your HTTPS Supabase Project URL |
| SUPABASE_SECRET_KEY | Your secret or service_role key |
| APP_ENCRYPTION_KEY | A unique random 64-character hexadecimal key |
| OWNER_PASSWORD | Initial owner password (choose a new strong unique one; never commit it) |
| PUBLIC_ORIGIN | Exact production URL, for example https://your-store.vercel.app, no trailing slash |
| COD_ENABLED | true if your business supports cash-on-delivery; otherwise false |

Generate the encryption key on your own computer:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Keep APP_ENCRYPTION_KEY stable and backed up; changing it invalidates encrypted authenticator secrets. All secret values belong in Vercel's environment settings, not in project files. Never use NEXT_PUBLIC_ or VITE_ prefixes for them.

The application defaults to the requested public Google client ID. If you prefer another public ID, set GOOGLE_CLIENT_ID. To disable Google login, provide an empty override (or change the public OAuth configuration). See below.

Do not share the production database with Preview deployments. Set separate credentials for Preview if testing is needed, or disable Preview deployment access. Vercel's automatically injected URL is a fallback, but the exact PUBLIC_ORIGIN is recommended for a fixed domain, payment callbacks and email links.

### 3. Deploy
**Option A — Vercel dashboard:** import the extracted project's private Git repository and configure the production variables before deploying. Use the project root, not the client folder.

**Option B — CLI:** from the extracted project root:
```bash
npm ci
npm test
npx vercel link
```
After linking, configure the environment variables in the dashboard, then:
```bash
npx vercel --prod
```
The CLI may require a Vercel login. The build generates the static storefront in client/dist and Vercel registers api/index.mjs as the API function. No background server or database file must be uploaded. An initial Vercel project may be created during configuration; the complete source needs no code changes after the settings are provided.

### 4. Verify the live environment
Visit your deployed URL followed by `/api/health`. It should return JSON with status online and database PostgreSQL (Supabase). If it returns 503, check the SQL migration, server environment variables and Vercel function logs before accepting orders.

Sign in at `/#login` with the exact email **the configured owner email** (verify the spelling matches your real address) and the OWNER_PASSWORD you set. On a fresh database only this account is created as admin. The password is securely hashed; the application will never expose it. Enable two-factor authentication under Account → Security. Change the bootstrap password using that page if necessary.

## Staff access management
- Public email/password registration and verified Google sign-in create **customers**, never admins.
- The reserved owner email cannot be registered or impersonated via Google; it uses password login.
- Sign in as an admin and open Admin → Customers & staff.
- Have the future administrator create a normal password account first. Choose Make administrator and confirm your own current password (and a fresh authenticator code if enabled).
- The affected user's sessions are revoked; they must sign in again. Google-only accounts cannot be promoted until a password sign-in method exists.
- Any authorized admin can remove another admin or their own admin status, after confirming their password and fresh MFA if active. To remove your own access, at least one other admin must remain. The system rejects last-admin removal, including simultaneous attempts; otherwise the management area would become orphaned.
- The role history records changes with time and actor/target. Roles, password changes, order history and sessions persist across redeployments and cold starts.
- OWNER_PASSWORD is bootstrap-only. Changing its environment value will not silently replace an existing account's password, create a second owner, or re-grant admin access. Active admins change passwords through Account → Security. Recovery depends on configured email delivery.

## Google sign-in
Your client ID is preconfigured in client/api_server/data/oauth-config.json. It is a public identifier, not a secret. In Google Cloud Console → Google Auth Platform → Clients, edit the web application OAuth client and add the exact production domain to **Authorized JavaScript origins**. Add http://localhost:3000 for local testing if desired. Configure the consent screen and eligible test users or publish the consent screen, as appropriate. This app accepts Google Identity Services credentials and validates Google's signature, audience, issuer, expiry and verified email on the server. Google admin sign-in is intentionally disabled. A successful real Google sign-in must be verified against your deployed domain and actual OAuth settings.

## Optional live payment and recovery services
- COD is available only if COD_ENABLED=true in production. Orders start unpaid; an admin must confirm cash was received after marking the order delivered.
- To enable card payments, set STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET, configure a Stripe endpoint at https://your-domain/api/payments/stripe/webhook for checkout.session.completed, checkout.session.async_payment_succeeded, checkout.session.expired and checkout.session.async_payment_failed. Test before switching to live credentials. Server-side prices and webhook signatures are verified. Stripe eligibility, account configuration, fraud and refunds are business matters; do not process live orders until verified.
- To enable password recovery, configure Gmail (GMAIL_USER and GMAIL_APP_PASSWORD) or Resend (RESEND_API_KEY and RESET_FROM_EMAIL, verified domain/sender). Test email delivery. Without this configuration, the feature is disabled.
- The store uses USD and configurable TAX_RATE_BPS (default 0); configure the correct currency, tax, shipping and legal policies for your actual business before public launch. The supplied catalog is sample content, not verified inventory.

## Local development and testing
Install Node.js 24.x. Set the initial owner password privately as a local environment variable or create an untracked .env file from .env.example.

```bash
npm ci
npm run build
npm test
npm start
```

Visit http://localhost:3000. Local development uses SQLite with a generated local encryption key. Its data lives in private/ and must never be committed or uploaded. The API automatically creates the owner on the first request to a fresh database if OWNER_PASSWORD is set. Production on Vercel refuses SQLite.

`npm test` runs unit, integration, request-level security, storefront JS interaction and simulated serverless-hosted system tests. A separate `scripts/browser-test.py` can run real browser E2E after installing Python Playwright and Chromium. The browser is not included in the project.

```bash
python -m pip install playwright
python -m playwright install chromium
python scripts/browser-test.py
```

See TEST_REPORT.md and TEST_RESULTS.txt for the exact validation outcome. Provider mocks do not replace live Vercel, Supabase, Google, Stripe or email smoke tests.

## Operational limits
This small-store architecture stores application state in a database JSON record and uses optimistic version checks for atomic updates, with independent shared rate-limit records. It preserves consistency across concurrent serverless instances but is not an enterprise-scale database design; high-volume stores should migrate to normalized tables and independently benchmark load. Use provider backups, review laws and policies, and perform independent security assessment before accepting real payments. No application can be guaranteed free of every possible bug or vulnerability.

### 4.1 account, Google sign-in, password recovery and QA

The account icon opens a keyboard-accessible menu: sign in, register, orders, wishlist, shopping tools, concierge, support, account security, forgot password and (only for administrators) Admin Studio. Guest and authenticated account overview pages offer matching navigation tiles.

The redesigned login and registration screens render Google's official Identity Services button (not a simulated sign-in). Existing password and privileged accounts still require password sign-in; Google-only customers who registered with a verified consumer Gmail address can establish a XERVALI password using the email recovery code, and can continue to sign in with Google. Google customers using other email domains must use Google Account recovery. Administrator Google sign-in remains disabled. Google sign-in must use the exact authorized JavaScript origin in the Google Cloud Console.

**Email recovery:** in the existing Vercel project, configure `GMAIL_USER` (dedicated Gmail address) and sensitive server-only `GMAIL_APP_PASSWORD` (Google-generated 16-character app password, requires 2-Step Verification). Gmail sends over TLS and is suitable only for low-volume use; Google sending limits and security restrictions apply. Alternatively set `RESEND_API_KEY` (sending permission) and `RESET_FROM_EMAIL` (verified sender such as `XERVALI <accounts@your-domain>`). Gmail takes priority when both providers are configured. Keep the existing exact HTTPS `PUBLIC_ORIGIN`, then deploy. The Forgot password link is always visible; the form explicitly indicates when delivery is not configured. When enabled, the server creates a 10-minute, single-use six-digit code (keyed hash, five wrong attempts per challenge, 60-second resend cooldown, three sends per 30 minutes, newest successfully sent code only), rate-limits requests, does not reveal account existence in message text, and invalidates all previous links and sessions after a successful reset. If delivery fails, an earlier valid code remains usable. No password is sent via email.

Automated browser QA (desktop 1440, tablet 768, mobile 390 and 360) is defined in `scripts/browser-qa41.py` and the GitHub Validate workflow. The isolated local suite covers client sign-in/registration, account, ordering, all admin views, real image picking/compression/reordering and public banner publication. The live suite is intentionally read-only except browser-local controls; it validates the active release and public screens including Google's rendered button. It does not impersonate real customers, send real email, place real orders, or edit live banners. Authenticated Google/admin and real provider delivery require permitted test accounts/session and verified service configuration.

Staff with content permission can now upload campaign images without obtaining product-management privileges. Staff with catalog permission retain product image uploads.


### Dynamic homepage merchandising

Under **Admin → Homepage layout**, rename or hide/reorder Top Selling, New Arrivals, Trending Now, Special Offers, Top Rated, Recommended for You, Recently Viewed, and Shop by Category. Choose 2–8 product cards per product section; categories follow the live catalogue. Top Selling counts paid, non-refunded, non-cancelled quantities. Trending uses recent paid sales (30 days) and unique customer wishlist interest; Top Rated requires actual reviews. New products receive a creation date; older catalogue items use their existing insertion order where dates are unavailable. Recommendations use the current browser's recent views plus the signed-in customer's wishlist categories. Empty sections are hidden rather than fabricating popularity or reviews. The public merchandising API exposes only ranked product IDs and public section settings, not customer or order details.

Use **Admin → Banner studio → Hero slide 1/2/3** to replace the hero image from your device or HTTPS URL, edit its heading, text, CTA and destination, enable/disable or schedule it. **Homepage layout** also allows changing the order of the hero slides. The existing hero assets are retained until the administrator replaces them. Existing data is preserved; no SQL migration is required.

### Order-received emails

New orders automatically send a transactional order confirmation to the customer's registered email and a new-order alert to the active owner administrator (or an active full/order-authorized administrator if the owner no longer has access). The emails use the existing Gmail/Resend configuration and show the immutable order payment currency, totals, items, and actual payment status. Orders are committed before email delivery and are never rolled back because a mail provider fails. Each recipient has a durable delivery claim, preventing checkout retries from sending duplicate emails. Admin → Orders → Order emails shows provider acceptance or failure and allows an explicit retry after a cooldown, with a duplicate warning for uncertain SMTP delivery. A provider acceptance is not proof of inbox delivery. Pre-existing orders are not emailed retroactively.

### Packing and order cancellation

Fulfilment progresses from Processing → Packed → Shipped → Delivered (prepaid orders must first be paid). Admin → Orders → Mark packed locks customer cancellation immediately on the server, including stale browsers and direct API requests. Customers see the Packed stage and a support message rather than a cancellation button. An authorized administrator may still cancel an eligible unpaid packed order and restore inventory; previously paid orders remain subject to the existing payment/reconciliation rules. Packed orders are protected from product/variant deletion and included in admin status reports.

Order confirmation and administrator notification emails now include responsive, branded HTML receipts and a plain-text alternative. Customers and order-authorized admins can explicitly resend the customer confirmation (including a previously provider-accepted message or a historical order with no delivery record). Resends target the order's registered address only, require authentication, have a per-order cooldown and attempt cap, and use a new message ID when an accepted message is intentionally resent. Gmail acceptance does not prove the customer received the mail in their inbox; users should check Spam and Promotions as well.

### Customer order transactional email routing

When both Gmail and Resend are configured, customer order confirmations (including resends) use Resend, while administrator order notifications and other email flows keep Gmail. Configure the server-only `RESEND_API_KEY` and `RESET_FROM_EMAIL` using a verified sending domain and redeploy. Without a complete Resend configuration, customer order confirmations continue through Gmail. An ambiguous provider failure never automatically submits the same message to a second provider. Provider acceptance is not proof of inbox delivery; use the transactional provider dashboard to check delivery and bounce events.
