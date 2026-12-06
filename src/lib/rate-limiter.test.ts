import assert from 'node:assert/strict'
import { getRateLimiter } from './rate-limiter'

export async function runRateLimiterTests() {
  const key = `blood-test-${Date.now()}`
  const config = { points: 1, duration: 60 }
  const first = getRateLimiter(key, config)
  const second = getRateLimiter(key, config)
  assert.equal(first, second, 'memory rate limiter instances must be shared between requests')
  await first.consume('member')
  await assert.rejects(second.consume('member'))
}
