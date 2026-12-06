export type DiagnosticTest = {
  providerTestId: string
  name: string
  description: string
  biomarkerCodes: string[]
  priceMinor: number
  currency: string
  collectionMethods: Array<'home' | 'clinic'>
  serviceability: 'available' | 'unavailable'
}

export type DiagnosticAppointment = {
  providerSlotId: string
  startsAt: string
  endsAt: string
  locationLabel: string
}

export interface DiagnosticProvider {
  listTests(region: string): Promise<DiagnosticTest[]>
  listSlots(testId: string, region: string): Promise<DiagnosticAppointment[]>
  createBooking(testId: string, slotId: string, idempotencyKey: string): Promise<{ providerBookingId: string }>
  cancelBooking(providerBookingId: string, idempotencyKey: string): Promise<void>
}

export interface ReportTextExtractor {
  readonly providerName: string
  extract(input: { bytes: Uint8Array; mimeType: 'application/pdf' }): Promise<Array<{
    page: number
    text: string
  }>>
}

export interface ReportMalwareScanner {
  scan(input: { bytes: Uint8Array; mimeType: 'application/pdf' }): Promise<'clean' | 'infected' | 'unknown'>
}

export interface ClinicianVerificationProvider {
  verifyCredential(input: { providerIdentity: string; credentialReference: string }): Promise<{
    verified: boolean
    expiresAt: string | null
  }>
}

export interface ClinicalReviewProvider {
  requestReview(input: { reportId: string; idempotencyKey: string }): Promise<{
    providerReviewId: string
  }>
}

export interface CoachingProvider {
  requestConsultation(input: { serviceId: string; idempotencyKey: string }): Promise<{
    providerRequestId: string
  }>
}

export function getDiagnosticProvider(): DiagnosticProvider | null {
  return null
}

export function getReportTextExtractor(): ReportTextExtractor | null {
  return null
}

export function getReportMalwareScanner(): ReportMalwareScanner | null {
  return null
}
