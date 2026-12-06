# Kayven Blood Integration — Product Requirements

## Status and launch decisions

- Product: a native health-data feature in the existing Kayven application.
- Initial market: India. International laboratory operations are out of scope until each market's regulatory, privacy, and provider requirements are reviewed.
- Laboratory partner: none selected or contracted. The marketplace must not accept real bookings or show invented prices, locations, appointment slots, or availability.
- Clinician workflow: a partner must supply identities and credentials that Kayven can verify. No clinician review may be represented as available until this process and clinical governance are operational.
- First implementation phase: secure report consent, private report upload, and provenance-aware biomarker records.
- Supabase project region, India data residency, retention/deletion policy, and India-specific counsel approval remain unverified launch gates.
- There is no confirmed PDF malware scanning, OCR, clinician or coaching provider, diagnostic partner, third-party health-data processing approval, or notification integration.

## Product intent

Let users keep original blood reports and structured, traceable biomarker results in Kayven, then safely build toward genuine diagnostic bookings and consented health guidance without misrepresenting demo data as a medical service.

## Users

- **Member:** signs in with Kayven, controls health-data consent, uploads and views their own reports, and reviews biomarker values with their source and uncertainty visible.
- **Verified clinician (future phase):** receives only explicitly assigned reports after the partner verification process and member consent are in place.
- **Operations/admin (future phase):** manages provider catalogs and integration health through a separately authorized server-side workflow.

## Scope and phases

### Phase 1 — reports and structured biomarkers

- Require explicit, versioned consent before accepting a report for storage.
- Upload PDF reports into private user-scoped storage; list, download, and delete only the signed-in member's reports.
- Preserve the original file and metadata. No OCR/extraction provider is configured, so uploaded PDFs remain “Not extracted”; never imply that values were read.
- Support structured biomarker records with value, unit, optional lab-supplied low/high/text reference range, source, provenance, and confirmation state. The seeded catalog covers common blood-count, metabolic, heart, hormonal, liver, kidney, and nutritional markers; members can enter other markers by the report's label.
- Permit only manual value entry from an uploaded report; mark it as member-entered and member-confirmed, not independently verified by Kayven.
- Do not derive missing reference ranges, convert units silently, diagnose, or recommend treatment.
- A value without a trustworthy reference range is displayed without low/normal/high classification.
- Show report-to-report history/trend only for entries with the same recorded units. This is a visual comparison of entered values, not a clinical interpretation.

### Phase 2 — laboratory discovery and bookings

- Provider-neutral laboratory adapter for catalog, packages, test descriptions/biomarkers, region-specific price, collection method, genuine location/serviceability, slots, booking, cancellation, and status events.
- Real bookings stay disabled until a contracted provider API and sandbox credentials are supplied and verified end to end.
- Demo catalog entries, if shown for design/testing, must be prominently marked “Demo — not available to book”; no fake availability, confirmations, prices, or status progression.
- Booking and collection statuses: pending confirmation, confirmed, phlebotomist assigned, collection scheduled, sample collected, processing, report ready, and cancelled.

### Phase 3 — report extraction

- Add a contracted, security-reviewed PDF/OCR extraction provider only after data-processing terms and retention are approved.
- Store extraction provider/version, source page/location, confidence, and raw-to-normalized mapping.
- Low-confidence or ambiguous values remain unconfirmed until the member confirms them; preserve the original report.
- Never infer values, units, or laboratory ranges absent from the source.
- Current behavior is manual entry only; there is no PDF text parser or OCR provider. A typed extractor/scanner boundary exists for a future approved provider, not a functional extractor.

### Phase 4 — clinician review

- Partner-provided clinician identity and qualification verification is mandatory before role assignment.
- Provide assignment, review notes, observations, recommendations, status, audit trail, and member follow-up.
- Only the verified clinician assigned to a report may complete its review. Admins cannot impersonate a clinician.
- No review service is advertised until partner verification, consent, clinical governance, and escalation procedures are live.

### Phase 5 — optional coaching

- Optional nutritionist/fitness coach services, explicit purpose-specific consent, assignment, recommendations, progress, and communication history.
- Coaching access is separate from clinician access and limited to the minimum data needed.

### Phase 6 — Kayven health intelligence

**Status: disabled pending separate consent, third-party processing approval, and clinical governance.**

- Opt-in, provenance-aware context may combine biomarker results with available nutrition, workouts, weight, activity, sleep, water, and supplements.
- Explanations are educational, identify missing/context-dependent data, cite the source/range, and encourage qualified care when appropriate.
- The AI does not diagnose, prescribe, independently recommend treatment, or override clinician advice. Clinician-approved recommendations remain distinguishable from AI education.

### Phase 7 — adaptive plan

**Status: not implemented.**

- Track nutrition, workout, and daily wellness actions, with progress and clinician-approved items distinguished.
- Plans evolve only when new, consented, sufficiently reliable data is available; no treatment plan is generated.

### Phase 8 — retesting

- Support clinician-appropriate 3- or 6-month reminders, report comparison, and rebooking only when a real lab integration is available.
- A reminder is not a medical instruction; clinician rationale and member preferences are visible.
- Current behavior supports member-selected in-app reminder dates and optional 3/6-month labels. It does not provide push/email reminders or imply clinician approval.

## Member-facing safety and privacy requirements

- Consent is explicit, purpose-specific, versioned, and revocable. Report storage consent does not grant AI, clinician, coach, or provider access.
- The original report remains the source of truth. Every structured value retains provenance and an uncertainty/confirmation state.
- Only the member and explicitly authorized future recipients can access health data.
- Health data must not be used for advertising, eligibility, or subscription enforcement.
- Users must be able to understand report status, access history, and available deletion/retention actions.
- Do not promise compliance or retention periods until India-specific legal, privacy, and clinical review has approved them.
- Uploaded PDFs are not malware-scanned in this pilot. Members are informed before upload; production uploads require a real scanning integration.

## Success criteria

- A member without active storage consent cannot upload.
- A signed-in member can upload a valid PDF, find it in report history, access it privately, and delete it.
- Another member, anonymous user, or unverified clinician cannot view or mutate the report or biomarker data.
- No absent or uncertain value/range is fabricated; provenance and confirmation status are visible.
- No user can mistake an unavailable/demo laboratory for a real service or a Kayven explanation for a diagnosis.
- Existing Kayven nutrition, workout, dashboard, plans, sleep, and account flows continue to pass regression checks.

## External dependencies and release blockers

- India-based diagnostic laboratory/aggregator contract, API documentation, sandbox, pricing/availability feed, booking and cancellation semantics, report delivery, webhook authentication, support/escalation process.
- Approved PDF malware-scanning and OCR/text-extraction provider contracts, data-processing terms, credentials, and sandbox.
- Qualified clinician partner and a documented process to validate credentials, scope, assignment, and clinical accountability.
- India-specific counsel/security review for health-data processing, consent, residency, retention, deletion, incident response, and clinical claims before production launch.
- OCR/PDF processing provider and approved data-processing terms before automated extraction.
- Notification/communication provider and consent policy before reminders, WhatsApp, or consultation communications.
- No such lab, clinician, OCR, or communication integration is currently configured in this repository.
- Account deletion is not implemented by the current profile control (it signs the user out). A database queue and protected cleanup endpoint support retrying private Storage removal after report-row/account deletion, but a real account-deletion workflow and scheduled cleanup must be configured and verified before production.
