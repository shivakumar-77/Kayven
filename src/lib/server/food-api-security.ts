import { NextRequest, NextResponse } from 'next/server'
import { getClientIdentifier, rateLimitMiddleware } from '@/lib/rate-limiter'

export async function enforceFoodApiRateLimit(
  request: NextRequest,
  endpoint: 'search' | 'barcode'
): Promise<NextResponse | null> {
  try {
    await rateLimitMiddleware(request, 'general', req => `food-${endpoint}:${getClientIdentifier(req)}`)
    return null
  } catch (error) {
    if (!error || typeof error !== 'object' || !('status' in error) || error.status !== 429) throw error
    const retryAfter = 'retryAfter' in error && typeof error.retryAfter === 'number' ? error.retryAfter : 1
    return NextResponse.json(
      { error: 'Too many requests. Please try again later.', retryAfter },
      { status: 429, headers: { 'Retry-After': String(retryAfter) } }
    )
  }
}
