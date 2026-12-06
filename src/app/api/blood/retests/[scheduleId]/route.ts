import { NextRequest, NextResponse } from 'next/server'
import { isSameOriginRequest } from '@/lib/server/request-security'
import { bloodRateLimitResponse } from '@/lib/server/blood-rate-limit'
import { createSupabaseServerClient } from '@/lib/server/supabase'

export const dynamic = 'force-dynamic'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ scheduleId: string }> },
) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: 'INVALID_ORIGIN' }, { status: 403 })
  const { scheduleId } = await params
  if (!UUID_PATTERN.test(scheduleId)) return NextResponse.json({ error: 'RETEST_NOT_FOUND' }, { status: 404 })

  const supabase = await createSupabaseServerClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const rateLimitResponse = await bloodRateLimitResponse(request, user.id)
  if (rateLimitResponse) return rateLimitResponse

  let status: unknown
  try {
    const body: unknown = await request.json()
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'INVALID_RETEST_STATUS' }, { status: 400 })
    }
    status = (body as Record<string, unknown>).status
  } catch {
    return NextResponse.json({ error: 'INVALID_RETEST_STATUS' }, { status: 400 })
  }
  if (status !== 'completed' && status !== 'cancelled') {
    return NextResponse.json({ error: 'INVALID_RETEST_STATUS' }, { status: 400 })
  }

  const { data, error } = await supabase
    .from('retest_schedules')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('id', scheduleId)
    .eq('user_id', user.id)
    .eq('status', 'scheduled')
    .select('id, due_on, status')
    .maybeSingle()
  if (error) {
    console.error('[Blood Retests] Schedule update failed', { code: error.code || 'unknown' })
    return NextResponse.json({ error: 'RETEST_UPDATE_FAILED' }, { status: 503 })
  }
  if (!data) return NextResponse.json({ error: 'RETEST_NOT_FOUND' }, { status: 404 })
  return NextResponse.json({ schedule: data }, { headers: { 'Cache-Control': 'no-store' } })
}
