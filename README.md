# J & M Designs — storefront development

This branch replaces the holding-page server with a server-rendered Node.js storefront while preserving the original root logo.png. It is a pre-launch implementation, not a production-readiness certification. Payments intentionally remain disabled. Unpaid requests are not completed purchases and do not reserve inventory.

## Run locally
Node.js 22 or 24. Run npm install, npm run check, npm test, npm audit --omit=dev, then npm start. Without configuration, the homepage and health endpoint are available; account/catalog operations require Redis. Do not use real customer information in an unverified staging environment.

## Railway
Deploy the development branch into a separate Railway staging service first. Set NODE_ENV=production, PUBLIC_URL to the exact HTTPS service origin, and configure the environment variables below. Railway supplies PORT. The server binds 0.0.0.0. Health checks use /health. Production requires the core configuration to be present. The original main branch is intentionally untouched.

## Configuration
Copy .env.example values into Railway variables, not into source control. For local use, Node can load a private environment file with node --env-file=.env server.js.

- PUBLIC_URL: exact HTTPS storefront origin, no trailing path.
- NODE_ENV: production.
- SESSION_SECRET: stable, high-entropy secret, at least 32 characters. Generate with node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))".
- ENCRYPTION_KEY: base64 encoding of 32 random bytes. Generate with node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))". Retain securely; losing it makes stored customer records unreadable. Changing it without migration is not supported.
- ADMIN_EMAIL: administrator email, not a customer account.
- ADMIN_PASSWORD_HASH: bcrypt cost 12–16 hash; never a plaintext password. Use npm run hash-admin and paste the resulting hash as a Railway variable.
- UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN: HTTPS REST credentials for a dedicated Upstash database. Choose a persistence plan and no-eviction policy appropriate for permanent business data.
- B2_KEY_ID, B2_APPLICATION_KEY, B2_BUCKET, B2_REGION: scoped Backblaze B2 S3 credentials for a private bucket. Grant only the necessary read/write/delete permissions. Configure object lifecycle cleanup for unfinished multipart uploads and obsolete object versions.
- EMAIL_API_KEY, EMAIL_FROM: optional Resend credentials and verified sender. Missing credentials disable verification/reset email; no fabricated deliveries.
- PAYMENT_PROVIDER: disabled. Any other setting is unsupported until a payment adapter is implemented and verified.
- SHIPPING_CENTS: default estimated shipping charge in USD cents.
- TAX_BPS: estimated flat tax rate in basis points, e.g. 625 means 6.25%. This is not a complete jurisdiction-specific tax engine. Configure applicable taxes and shipping rules before accepting payment.

## Administration
Sign in via My account using the environment administrator email and original password. Admin links and server routes are restricted to administrator sessions. Products support variants, stock, pricing, draft/published status, featured/new/coming soon flags and B2 media. Save a product before uploading media. Images are limited to 12 MB and re-encoded as WebP; supported videos are streamed with a 100 MB cap. Products and media are not stored as binary files in Redis.

## Pre-launch limitations and required follow-up
- No Square payment adapter or live payment webhooks; payment status cannot be marked paid through fulfillment controls. Checkout creates explicitly unpaid order requests; atomic stock reservations/deductions and promotion redemption must be completed and tested with the real payment provider before launch.
- Catalog filtering/sorting currently applies to each paginated batch, not the full catalog; implement indexed global filters, search and popularity, related and recently viewed products before expanding catalog.
- Admin product variations currently use a structured JSON editor. Upload progress, drag/drop, cropping controls, video thumbnail generation and complete media reordering are not implemented.
- Customer support is text-only with manual refresh; image attachments, live polling, conversation search and read acknowledgments remain open.
- Single saved address, optional email configuration, basic wishlist, initial admin metrics and audit logs are implemented. Account-wide session invalidation, MFA, complete security testing, admin settings editing and advanced reporting are required before launch.
- Shipping, returns, privacy and terms are provisional notices, not finalized legal policies. Product structured data, complete paginated sitemap, accessibility audit and mobile browser verification remain open.
- Redis permanent record updates and concurrent account edits need additional integration testing and transaction design. Do not enable payments until inventory and promotion concurrency are validated.
- Media deletion failure records require operator reconciliation. Configure a recurring cleanup job and storage lifecycle policy.
- No provider credentials or real transactions are included. Verify B2 upload and download behavior with the actual bucket. Run tests and security audit before merging to main.
- Use dedicated staging credentials and a staging database. Do not expose a production service before completing security review and all outstanding requirements.

## Data and backups
Redis keys use jm:v1: prefixes with sorted indexes and bounded pages. Sessions and one-time tokens expire automatically. Accounts, messages and orders do not expire. Personal profiles, shipping addresses and message content use AES-256-GCM with record-specific associated data. Maintain encrypted provider backups and test restoring them to an isolated database; keep the encryption key and session secret in separate restricted secret storage. B2 objects require their own backup/versioning policy. Keep backup files outside the repository. Test restoration regularly. The data-access module is the migration boundary for a future relational backend.

## Launch gate
Run dependency audit, review the lockfile, verify HTTPS/proxy behavior and CSRF, test cross-account isolation, authentication, admin authorization, concurrent updates, B2 operations, real email delivery, and mobile accessibility. Complete the limitations above, add and certify payment processing and test the Railway staging deployment before merging. 
