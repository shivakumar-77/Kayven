# Kayven — Smart Nutrition Tracker

## Setup

1. **Install dependencies**
```bash
npm install
```

2. **Set environment variables**
```bash
cp .env.example .env.local
# Fill in your keys
```

3. **Set up Supabase**
- Apply the baseline in `supabase-schema.sql` to a new project using Supabase SQL Editor.
- Link the project with the Supabase CLI and run `supabase db push` to apply the timestamped migrations in `supabase/migrations`. These migrations contain the current feature schema and security policies not present in the baseline SQL file.
- For the Blood report pilot, configure `SUPABASE_SERVICE_ROLE_KEY` only as a server secret. Configure a separate random `CRON_SECRET` and schedule an authenticated `POST /api/internal/blood-storage-cleanup` to retry private-file deletions. Never expose either secret to browser code.
- The food-catalogue schema, search integration, and USDA CSV importer are documented in [`docs/FOOD_CATALOG.md`](./docs/FOOD_CATALOG.md). Apply the catalogue migration only after verifying a database recovery point; the importer requires explicit target-project and license confirmations.

4. **Run locally**
```bash
npm run dev
```

5. **Deploy to Vercel**
- Connect GitHub repo to Vercel
- Add environment variables in Vercel dashboard
- Set root directory to `/` (repo root)
- Deploy!

## Environment Variables
```
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
ANTHROPIC_API_KEY=
CRON_SECRET=
```

### Blood Integration readiness

- The `/blood` module currently provides consent-gated private PDF storage, manually confirmed biomarker values, history/trend views, and member-selected in-app retest reminders.
- No diagnostic partner, lab inventory/pricing/booking, PDF malware scanner, OCR provider, clinician verification/review partner, coaching provider, AI health interpretation, or external notification service is configured. Those actions remain unavailable; do not show fabricated data or accept payments.
- Before enabling production report uploads, approve India-specific privacy/clinical terms and retention, verify Supabase region and backups, add PDF malware scanning, and operationalize account-deletion storage cleanup. The current account-profile control signs out; it does not delete the Supabase account. The cleanup queue is a storage-removal safety mechanism, not a complete account-deletion workflow.
- Do not apply new Blood migrations to a production project until they have been reviewed and deployment is explicitly authorized.
