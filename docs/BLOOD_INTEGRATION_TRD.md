# Kayven Blood Integration — Technical Requirements

## Current architecture audit

- Kayven is a Next.js 15.5 App Router application with React 18 and TypeScript, deployed as one application; blood features belong under the existing `src/app` and shared `src/components` architecture.
- Authentication uses Supabase Auth. Browser access is through the existing Supabase client; protected server routes use `createSupabaseServerClient()` and validate `auth.getUser()`.
- Supabase PostgreSQL migrations are under `supabase/migrations`. Existing user data tables use `user_id`, foreign keys to `profiles`, RLS, and authenticated least-privilege grants.
- Current health data includes nutrition, weight, workouts, supplements, water, sleep, and activity. The intelligence context already reads several sources, but does not include biomarker data.
- Existing AI paths include a metered AI wrapper and a health safety heuristic. The heuristic is not clinical validation; blood results must not be passed to AI until the separate consent, data-quality, clinical-safety, and governance gates are implemented.
- The existing visual system is defined in `src/app/globals.css` with Kayven indigo (`--primary`, `--primary-bg`), semantic states, dark mode, and shared navigation patterns.
- The bottom navigation is intentionally limited to five items, with Quick Log for secondary destinations; add Blood entry there rather than replacing core tabs.
- Existing storage documentation mentions an avatars bucket, but the codebase has no blood-report storage workflow, no private report bucket/policies, and no server upload API.
- There is no laboratory, OCR/PDF extraction, clinician credential verification, doctor assignment, coaching provider, or health-data-specific consent/audit integration.
- Recovered product/technical docs confirm the original PRD and TRD were not found. The recovered UI and app-flow docs are audit observations, not authoritative design specifications.
- The configured Supabase project region, India data residency, backup retention, and India-specific counsel approval cannot be established from repository code; verify these before production use.

## Phase 1 architecture

### Data model

Add an additive migration. Keep patient ownership explicit and enforce it in PostgreSQL, not only in the UI.

- `health_data_consents`: member, purpose, policy version, consent timestamp, revocation timestamp, and actor metadata. Storage, AI, clinician, coach, and provider purposes are distinct.
- `blood_reports`: member, private object path, sanitized original filename, MIME type, byte size, upload timestamp, and extraction state. A composite `(id, user_id)` key supports same-owner foreign keys.
- `biomarkers`: curated stable code/name/category and display metadata; authenticated read only. Do not seed fabricated clinical reference ranges.
- `biomarker_results`: member/report/biomarker, value, unit, optional lab-supplied reference bounds/text, source/provenance, source page, extraction confidence, confirmation state, and timestamps. Enforce report/member ownership with a composite foreign key.
- `blood_audit_events`: append-only, access-restricted audit metadata for consent/report/result actions. Never duplicate PDF contents or clinical values in audit payloads.
- `retest_schedules`: member-selected due date, optional biomarker/report reference, optional 3/6-month interval label, note, state, and audit events. No clinician source is accepted from a member.
- `blood_storage_cleanup_queue`: privileged retry queue for private Storage objects after deletion/metadata cascade; it deliberately has no profile foreign key so account deletion cannot erase outstanding cleanup work.

### Private report storage

- A dedicated private Supabase Storage bucket with a server-enforced size limit and PDF MIME allowlist.
- Store objects beneath an opaque user-owned path (`<auth uid>/<random uuid>.pdf`); never use a user-supplied path.
- RLS on `storage.objects` scopes reads to the owning UID and active report metadata. Authenticated direct object writes/deletes are not allowed; server routes perform uploads and owner-checked deletes with the service role. Upload requires active, current-version report-storage consent.
- Use an authenticated API route for upload: authenticate, validate consent, enforce byte limit and PDF signature, upload with server-only service role, then insert metadata. Do not expose service-role credentials.
- Use an authenticated owner-checked download route that issues a very short-lived signed URL. Do not make the bucket public.
- On metadata insertion failure, remove the just-uploaded object and log a redacted operational failure.

### API surface for Phase 1

- `POST /api/blood/reports`: multipart PDF upload; requires an authenticated user and active report-storage consent.
- `GET /api/blood/reports/[id]/download`: verify owner through the session client and create a short-lived URL.
- `DELETE /api/blood/reports/[id]`: authenticated, same-origin request; soft-delete/audit event first, then private object cleanup. A cleanup error is explicit and queued for authenticated retry; if queue persistence also fails, authorized operator cleanup is required.
- `POST /api/blood/biomarker-results`: authenticated, same-origin, owner/report/consent-checked manual numeric value entry; RLS restricts members to confirmed manual entries.
- `GET/POST /api/blood/retests` and `PATCH /api/blood/retests/[scheduleId]`: authenticated, owner-scoped in-app reminders; status transitions are audited. No push/email is sent.
- `GET /api/blood/marketplace`: returns `DIAGNOSTIC_PROVIDER_NOT_CONFIGURED` (503) until a real adapter is configured; it never returns invented catalog rows.
- `POST /api/internal/blood-storage-cleanup`: batch retry for queued private-object removals; requires server-only `CRON_SECRET` bearer authentication and should be scheduled only after operational review.
- User-scoped listing and consent use the session-bound Supabase client with RLS; any elevated operation must have explicit server authorization.
- Return stable error codes for missing consent, invalid type, too-large upload, unauthorized access, and storage failure. Never return storage paths to other users or log report contents.
- Browser mutations reject absent or cross-origin `Origin` headers. Signed download responses use `Cache-Control: no-store`; the storage URL expires after 60 seconds.

### Phase 1 implementation status

- Implemented in `20261030000000_blood_report_foundation.sql`, `/blood`, and the blood API routes. Report-storage consent is independent from AI, clinician, coach, provider-sharing, and communications purposes.
- The upload route checks authentication, same-origin request, current consent, 20 MB limit, PDF extension/MIME, and the `%PDF-` signature; it uses the server-only service role and compensating object cleanup if metadata persistence fails.
- PDF validation also requires a trailing `%%EOF` marker in the final 1 KB. This is a lightweight integrity check, not a secure PDF parser or malware scanner; the upload UI discloses that scanning is absent.
- Report PDFs are private, user-path-scoped, soft-deleted through an audited service function, and served only with short-lived owner-checked signed URLs.
- Biomarker catalog entries are names only; no reference ranges or values are seeded. Member-entered values retain units, optional source page/date/ranges, and an explicit member-confirmed provenance state.
- Current report extraction fallback is manual entry only. `provider-adapters.ts` defines typed boundaries for diagnostic, OCR, malware scanning, clinician verification/review, and coaching. No concrete adapters or credentials are configured.
- The member dashboard shows histories and simple comparisons only when units match, includes an expanded marker catalog plus a member-entered “other” label, and allows member-selected retest reminders. The reminders are in-app records only, not medical guidance or notification delivery.
- No PDF malware/content scanning, OCR, lab ordering, clinician review, coaching, AI interpretation, or international service is enabled. India privacy/residency/retention review, account-deletion operation, and production cleanup scheduling remain launch gates.

### Deferred product capabilities

- Automated extraction remains disabled because there is no approved PDF/OCR provider or malware scanner. A functional manual-entry fallback exists; the upload pilot itself is not production-ready until a scanner and privacy/retention approvals are in place.
- Health AI and adaptive health plans remain disabled. No biomarker, report, or other sensitive health data is sent to the existing external AI provider until a separate AI-health consent flow, approved data-processing terms, clinical content governance, and output validation are implemented.
- Clinician review and coaching remain UI-disabled; typed adapter contracts do not verify credentials, assign patients, or provide services. No clinical or coaching tables/routes are created until partners, consent, and governance are real.
- Marketplace inventory, location/pricing, appointment slots, and booking are not persisted or fabricated. The provider interface and fail-closed 503 endpoint are preparation only.

### Follow-up migration and cleanup operation

- `20261030010000_blood_longitudinal_foundation.sql` expands the curated catalog, supports a report-specific custom marker label, creates owner-scoped retest schedules, and adds a service-role-only object cleanup queue. Account-row deletion enqueues paths through a trigger.
- Configure `CRON_SECRET` as a server secret, then schedule `POST /api/internal/blood-storage-cleanup` with `Authorization: Bearer <CRON_SECRET>`. Monitor `processed`, `cleaned`, and `failed`; failures stay queued for the next run.
- The existing profile “delete account” action only signs out; it does not delete the Supabase Auth user. Do not describe the queue as a complete account-erasure implementation.

### Biomarker correctness and provenance

- Store supplied values and units as represented by the source. Store each laboratory's reference range with that result; ranges are not global constants.
- Below/within/above supplied bounds is displayable only when numeric source-provided bounds exist. A textual range is shown verbatim and is not interpreted; otherwise render “No lab range.”
- No unit conversion, OCR, interpretation, trend recommendation, or AI summary is implemented.
- Keep original report immutable; future OCR records must retain provider/model version, confidence, page/location, and user confirmation.

### Authorization and auditing

- RLS enabled on all new tables. Members can read/manage only their own consents, reports, and biomarker results.
- Biomarker catalog is read-only to authenticated members; mutations are controlled migrations/operations.
- Report and result writes must validate consent and matching ownership. Clients cannot assign roles or clinician IDs.
- Audit events are insert-only for trusted database triggers/server paths; clients cannot read or alter audit logs.
- No doctor, coach, provider, or admin health-data access is introduced in Phase 1.

## Future adapter boundaries

- Define a `DiagnosticProvider` server-side interface for catalogs, package details, biomarkers, regional pricing/currency, serviceability, genuine slots, booking, cancel/refund, tracking events, and report delivery. Persist provider IDs and raw event provenance; normalize without assuming India-only global behavior.
- Each provider implementation owns authentication, signature verification, idempotency, timeout/retry rules, event deduplication, and reconciliation. Provider status—not UI action—drives booking/sample state.
- Define a separate `ClinicianVerificationProvider`/operations workflow; only server-controlled verified status may grant clinician claims.
- Define an OCR adapter separately from lab integrations. It returns candidates with page location/confidence and never writes an unconfirmed value as verified.
- No adapters or fake provider implementations may be enabled in production without real contracts and credentials.

## Security, privacy, and operations

- Threat-model private storage, signed-link leakage, session misuse, account deletion, audit-log access, PDF malware, file bombs, CSRF, and service-role compromise.
- Upload and biomarker/retest APIs use the shared rate limiter; in-memory limits are process-local unless Redis is configured. Add malware/content scanning before production storage, external parsing, or clinician viewing.
- Minimize file metadata in logs; never log report bytes, extracted values, signed URLs, or access tokens.
- Define retention/deletion, consent evidence, breach response, residency, and legal basis with India-specific counsel before production rollout; do not encode an unapproved retention promise.
- Account deletion currently cascades relational metadata but does not remove private Storage objects. A privileged storage cleanup workflow must be integrated and verified before offering account deletion or production use of report uploads.
- Add monitoring for rejected uploads, storage errors, consent failures, abnormal access, and failed cleanup without collecting report contents.
- International expansion requires per-market legal, privacy, provider, localization, and operational review; no international booking is enabled by shared schema alone.

## Testing and rollout

- SQL tests for table constraints, composite ownership, RLS/grants, consent gating, immutable/audited changes, and storage object isolation.
- API tests for auth, consent, malformed/oversized/non-PDF uploads, ownership, upload cleanup, and private download links.
- UI tests for consent, upload progress/errors, empty/loading states, private report history, uncertainty labels, deletion, responsive layout, and keyboard/screen-reader access.
- Regression: `npm test`, `npm run test:sql`, TypeScript typecheck, production build, plus existing Nutrition, Workout, Home, Plans, and Account smoke tests.
- Deploy migrations before the feature. Feature-flag routes/UI until security tests, storage policy review, legal approval, and operational rollback are complete.

## Deferred phases

1. Contracted India diagnostic provider: real catalog, serviceability, appointments, booking, status history, and booking support.
2. India-verified clinician partner: role provisioning, assignment, review, recommendations, and follow-up.
3. Optional coaching provider: purpose-specific consent and data minimization.
4. Consented Kayven intelligence/adaptive health plan: safe, sourced education only; no diagnosis or prescribing.
5. Clinician-appropriate retesting/reminders and real rebooking.
6. Market-by-market expansion after separate regulatory and compliance approvals.
