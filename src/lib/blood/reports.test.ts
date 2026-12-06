import assert from 'node:assert/strict'
import {
  BLOOD_REPORT_MAX_BYTES,
  classifyBiomarkerRange,
  isValidBloodReport,
  safeBloodReportFileName,
} from './reports'

export function runBloodReportTests() {
  const pdf = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF')
  assert.equal(isValidBloodReport('lab-report.pdf', 'application/pdf', pdf), true)
  assert.equal(isValidBloodReport('lab-report.txt', 'application/pdf', pdf), false)
  assert.equal(isValidBloodReport('lab-report.pdf', 'text/plain', pdf), false)
  assert.equal(isValidBloodReport('lab-report.pdf', 'application/pdf', new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c])), false)
  assert.equal(isValidBloodReport('lab-report.pdf', 'application/pdf', new TextEncoder().encode('%PDF-1.7\ntruncated')), false)
  assert.equal(isValidBloodReport('lab-report.pdf', 'application/pdf', new Uint8Array()), false)
  assert.equal(isValidBloodReport('lab-report.pdf', 'application/pdf', new Uint8Array(BLOOD_REPORT_MAX_BYTES + 1)), false)
  assert.equal(safeBloodReportFileName('../../private/report.pdf'), '.._.._private_report.pdf')
  assert.equal(safeBloodReportFileName('report'), 'blood-report.pdf')
  assert.equal(classifyBiomarkerRange(10, null, null), 'no_reference_range')
  assert.equal(classifyBiomarkerRange(2, 3, 8), 'below_range')
  assert.equal(classifyBiomarkerRange(9, 3, 8), 'above_range')
  assert.equal(classifyBiomarkerRange(5, 3, 8), 'within_range')
  assert.equal(classifyBiomarkerRange(5, 3, null), 'within_available_boundary')
}
