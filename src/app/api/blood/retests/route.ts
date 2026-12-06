import { NextRequest, NextResponse } from 'next/server'
import { isSameOriginRequest } from '@/lib/server/request-security'
import { bloodRateLimitResponse } from '@/lib/server/blood-rate-limit'
import { createSupabaseServerClient } from '@/lib/server/supabase'
import { isValidBloodRetestDueDate } from '@/lib/blood/retests'

export const dynamic = 'force-dynamic'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
export async function GET() {
  const supabase = await createSupabaseServerClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { data, error } = await supabase
    .from('retest_schedules')
    .select('id, due_on, interval_months, note, status, created_at, biomarker_id, biomarkers(name), report_id')
    .eq('user_id', user.id)
    .order('due_on')
  if (error) {
    console.error('[Blood Retests] Schedule listing failed', { code: error.code || 'unknown' })
    return NextResponse.json({ error: 'RETEST_LIST_FAILED' }, { status: 503 })
  }
  return NextResponse.json({ schedules: data ?? [] }, { headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(request: NextRequest) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: 'INVALID_ORIGIN' }, { status: 403 })
  const supabase = await createSupabaseServerClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const rateLimitResponse = await bloodRateLimitResponse(request, user.id)
  if (rateLimitResponse) return rateLimitResponse

  let body: Record<string, unknown>
  try {
    const parsed: unknown = await request.json()
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ error: 'INVALID_RETEST_SCHEDULE' }, { status: 400 })
    }
    body = parsed as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: 'INVALID_RETEST_SCHEDULE' }, { status: 400 })
  }

  const biomarkerId = body.biomarkerId === '' || body.biomarkerId == null ? null : body.biomarkerId
  const reportId = body.reportId === '' || body.reportId == null ? null : body.reportId
  const rawIntervalMonths = body.intervalMonths === '' || body.intervalMonths == null
    ? null
    : Number(body.intervalMonths)
  const intervalMonths = rawIntervalMonths === 3 || rawIntervalMonths === 6 ? rawIntervalMonths : null
  const note = typeof body.note === 'string' ? body.note.trim() : ''
  if (!isValidBloodRetestDueDate(body.dueOn)
    || (biomarkerId !== null && (typeof biomarkerId !== 'string' || !UUID_PATTERN.test(biomarkerId)))
    || (reportId !== null && (typeof reportId !== 'string' || !UUID_PATTERN.test(reportId)))
    || (rawIntervalMonths !== null && intervalMonths === null)
    || (body.note != null && typeof body.note !== 'string')
    || note.length > 500) {
    return NextResponse.json({ error: 'INVALID_RETEST_SCHEDULE' }, { status: 400 })
  }

  const { data, error } = await supabase
    .from('retest_schedules')
    .insert({
      user_id: user.id,
      biomarker_id: biomarkerId,
      report_id: reportId,
      due_on: body.dueOn,
      interval_months: intervalMonths,
      note: note || null,
      source: 'member_selected',
    })
    .select('id, due_on, interval_months, note, status, created_at, biomarker_id, biomarkers(name), report_id')
    .single()
  if (error) {
    console.error('[Blood Retests] Schedule creation failed', { code: error.code || 'unknown' })
    return NextResponse.json({ error: 'RETEST_SAVE_FAILED' }, { status: error.code === '23503' ? 400 : 503 })
  }
  return NextResponse.json({ schedule: data }, { status: 201, headers: { 'Cache-Control': 'no-store' } })
}
