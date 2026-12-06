import assert from 'node:assert/strict'
import { isValidBloodRetestDueDate } from './retests'

export function runBloodRetestTests() {
  const now = new Date('2026-10-30T12:00:00.000Z')
  assert.equal(isValidBloodRetestDueDate('2026-10-30', now), true)
  assert.equal(isValidBloodRetestDueDate('2027-01-30', now), true)
  assert.equal(isValidBloodRetestDueDate('2026-02-30', now), false)
  assert.equal(isValidBloodRetestDueDate('2026-99-99', now), false)
  assert.equal(isValidBloodRetestDueDate('2026-10-29', now), false)
  assert.equal(isValidBloodRetestDueDate('2031-10-31', now), false)
  assert.equal(isValidBloodRetestDueDate(20261030, now), false)
}
