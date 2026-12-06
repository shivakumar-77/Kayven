export const BLOOD_REPORT_BUCKET = 'blood-reports-private'
export const BLOOD_REPORT_MAX_BYTES = 20 * 1024 * 1024
export const BLOOD_REPORT_CONSENT_VERSION = 'india-blood-report-storage-v1'

function hasPdfEndMarker(bytes: Uint8Array): boolean {
  const marker = [0x25, 0x25, 0x45, 0x4f, 0x46]
  const start = Math.max(0, bytes.byteLength - 1024)
  for (let index = start; index <= bytes.byteLength - marker.length; index++) {
    if (marker.every((byte, offset) => bytes[index + offset] === byte)) return true
  }
  return false
}

export type BiomarkerRangeStatus =
  | 'no_reference_range'
  | 'below_range'
  | 'above_range'
  | 'within_range'
  | 'within_available_boundary'

export function isValidBloodReport(fileName: string, mimeType: string, bytes: Uint8Array): boolean {
  return fileName.toLowerCase().endsWith('.pdf')
    && mimeType === 'application/pdf'
    && bytes.byteLength >= 16
    && bytes.byteLength <= BLOOD_REPORT_MAX_BYTES
    && bytes[0] === 0x25
    && bytes[1] === 0x50
    && bytes[2] === 0x44
    && bytes[3] === 0x46
    && bytes[4] === 0x2d
    && hasPdfEndMarker(bytes)
}

export function safeBloodReportFileName(value: string): string {
  const name = value
    .replace(/[\\/\u0000-\u001f\u007f]/g, '_')
    .trim()
    .slice(0, 180)
  return name.toLowerCase().endsWith('.pdf') ? name : 'blood-report.pdf'
}

export function classifyBiomarkerRange(
  value: number,
  low: number | null,
  high: number | null,
): BiomarkerRangeStatus {
  if (low === null && high === null) return 'no_reference_range'
  if (low !== null && value < low) return 'below_range'
  if (high !== null && value > high) return 'above_range'
  return low !== null && high !== null ? 'within_range' : 'within_available_boundary'
}
