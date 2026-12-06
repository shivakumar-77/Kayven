import { NextRequest, NextResponse } from 'next/server'
import { rateLimitMiddleware } from '@/lib/rate-limiter'

export async function bloodRateLimitResponse(
  request: NextRequest,
  userId: string,
): Promise<NextResponse | null> {
  try {
    await rateLimitMiddleware(request, 'general', () => userId)
    return null
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'status' in error && error.status === 429) {
      const retryAfter = 'retryAfter' in error && typeof error.retryAfter === 'number'
        ? error.retryAfter
        : 60
      return NextResponse.json(
        { error: 'RATE_LIMITED', retryAfter },
        { status: 429, headers: { 'Retry-After': String(retryAfter), 'Cache-Control': 'no-store' } },
      )
    }
    throw error
  }
}
