# Food catalogue implementation

## Database design

The additive migrations `20261104000000_food_catalog_foundation.sql` and `20261105000000_food_images.sql` keep the existing `foods` and `food_logs` relations. They add canonical food metadata, source records, source-specific nutrient facts, localized names, measured servings, barcode associations, imported product images, import jobs, and row-level rejection details. Existing food-log nutrition snapshots remain unchanged; nullable food/source links are used only for new catalogue-backed logs.

The catalogue tables expose reads only for approved records. The migration removes the existing public food insert policy and revokes direct catalogue writes from `anon` and `authenticated`; imports use the server-only service role. `food_import_jobs` and `food_import_rejections` are not readable by app users.

Search uses a bounded PostgreSQL RPC with full-text, substring, and trigram matching. Barcode lookup prefers a verified catalogue mapping, then retains the existing Open Food Facts lookup. Search responses are cached for 60 seconds; USDA API results for five minutes; Open Food Facts text search and barcode lookups for one hour. Cache expiry is intentionally short to limit stale catalogue results.

## USDA bulk import

The dedicated CLI imports USDA FoodData Central CSV archives without loading the complete nutrient table into memory. It streams CSV records, retains bounded lookup maps, rejects selections above 500,000 unique foods before writing, inserts in bounded batches, retries transient failures, isolates bad rows, records rejection reasons, and persists per-file checkpoints. Archive entry paths, symlink modes, entry counts, and expanded sizes are checked before extraction.

Each food, its source record, primary name, required macro facts, label serving, and barcode are written through the `import_food_catalog_batch` database RPC as one transaction. A bundle failure rolls those writes back and marks that food failed. Optional nutrient and serving rows are separate; rejected optional nutrients are reported but do not invalidate an otherwise complete food. Job totals are reconciled from persisted food states and relation counts rather than accumulated across retries. Deterministic identifiers make same-job resume idempotent. The importer is for an initial catalogue load and same-job resume; it does not refresh existing food summaries from a newer dataset release. Do not treat a newer release import as a catalogue update until versioned promotion logic is implemented.

USDA branded macro values and legacy `foods` summary values are stored per 100 g or 100 ml, matching the USDA nutrient basis. The label serving is stored separately in `food_servings`; a logging quantity of 30 g therefore scales a per-100-g value by 0.30. The serving unit retains the g/ml distinction.

Download or extract an official USDA FoodData Central CSV archive first. The archive URL option accepts HTTPS URLs hosted on a USDA domain and streams the ZIP into a temporary directory:

```bash
node scripts/import-usda-fdc.mjs \
  --download-url https://fdc.nal.usda.gov/fdc-datasets/<official-csv-archive>.zip \
  --dataset-version <release-version> \
  --project-ref <verified-project-ref> \
  --backup-confirmed \
  --license-confirmed
```

If a selected release contains more than 500,000 supported foods, split it into disjoint FDC-ID modulo shards with `--shard-count 2..32` and a zero-based `--shard-index`. Each shard is preflighted and must remain below the same 500,000-food limit. Use the same dataset version for every shard; each job records its shard identity and can be resumed with that same pair of flags. Run shards sequentially and inspect each completed job summary before starting the next. Do not approve any shard during bulk ingestion.

Alternatively, pass an extracted archive directory using `--input-dir`. The importer requires a matching explicit project reference, a verified recovery point, and operator confirmation that source terms and attribution were reviewed. By default, new foods and source records remain pending and are not publicly searchable; existing catalogue foods are not overwritten. `--approve` explicitly submits eligible imported USDA records to the database approval checks; use it only after validating the selected release and import results. Pending source-version records are excluded from public reads until approval. `--resume <job-uuid>` resumes a failed job against the same source, release, and approval mode.

`food_category.csv`, `food_portion.csv`, and `measure_unit.csv` add categories and sourced serving measures when present. `branded_food.csv` is required when the selected `food.csv` rows include Branded records because its explicit label serving is needed to validate and retain the product serving. Missing or unsupported measures are not inferred. `--approve` is accepted only for a fully reconciled job with no failed or untracked foods; the database approval RPC independently validates job identity, required macro codes/units/bases, provenance, primary name, and barcode uniqueness. Optional nutrient rejections do not block approval.

## Open Food Facts images

The image migration stores only image URLs, source product links, attribution, and license metadata; it does not copy or rehost image files. The service-role-only RPC matches an image to exactly one verified food barcode, validates the Open Food Facts image host and product URL, and exposes the image only while the food itself is approved. The log picker displays the product image with a link to its Open Food Facts page and attribution.

The streaming importer accepts the official tab-separated product export as plain TSV or gzip. It requires a verified recovery point and explicit confirmation that the source terms were reviewed. Images are attributed to Open Food Facts contributors under CC BY-SA 3.0; the official terms note that some images may contain separately copyrighted graphical elements. Review those terms and suitability for the product before importing:

```bash
npm run import:off-images -- \
  --input-file /path/to/en.openfoodfacts.org.products.csv.gz \
  --project-ref <verified-project-ref> \
  --backup-confirmed \
  --license-confirmed
```

The importer streams the export, sends bounded idempotent batches, and skips products without a unique verified barcode match. It does not import food descriptions or nutrition facts from Open Food Facts.

## Dataset boundaries

- **USDA FoodData Central:** A bulk CSV importer is provided. USDA API search remains a live fallback; it does not persist results.
- **IFCT 2017:** No IFCT source file was present in the workspace during implementation. No IFCT rows were created. Add an importer only after a structured source and commercial reuse/attribution permissions are confirmed.
- **Open Food Facts:** Existing text and barcode API lookups are retained. The app can import attributed front-image links for foods with verified barcode matches; it does not bulk import OFF records or nutrition data. The OFF database is ODbL, and its individual image terms are CC BY-SA 3.0, with possible third-party rights in some images.
- **Regional Indian foods:** The existing bundled records remain searchable. The schema supports locale, regional provenance, and aliases, but no new regional data is fabricated.

## Deployment and recovery

Apply the migration before deploying app code that writes the new optional log-link columns. First verify the target project and recovery point, then inspect the CLI's pending migration list and dry run; apply only when the food migration is the only intended pending change. For example:

```bash
supabase link --project-ref <verified-project-ref>
supabase migration list
supabase db push --dry-run
# Only after reviewing the dry-run output and verifying a recoverable backup:
supabase db push
```

The importer command above likewise requires the matching explicit project reference, a verified recovery point, and reviewed data terms. Omit `--approve` to import pending/private records only. The importer does not provide a separate post-import approval mode; any later approval must be a separately reviewed, service-role-only call to `approve_food_import_job` for a completed job. Never use a production service-role key in client-side code.

The linked project is `ykalxwedmzlbrqxbrfay`. The foundation and failure-RPC migrations are present in its remote migration history. The image migration `20261105000000_food_images.sql` is pending. `supabase db push --dry-run` currently cannot connect because the configured CLI database password is rejected; do not apply the image migration or run the image importer until the credential is corrected and the dry-run output confirms that only the image migration will be applied. A USDA import job is already running independently through the service-role REST API; do not start a duplicate job.

The current app rate limiter falls back to per-process memory when Redis is not configured. Configure a shared Redis store before relying on search/barcode limits across multiple production instances.

Run the local food migration, RLS, approval, provenance, barcode, and CSV parser checks with `npm run test:food-catalog`. These tests use disposable PGlite and temporary CSV fixtures; they do not connect to Supabase.
