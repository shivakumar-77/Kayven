import { NextRequest, NextResponse } from 'next/server'
import { BLOOD_REPORT_CONSENT_VERSION } from '@/lib/blood/reports'
import { isSameOriginRequest } from '@/lib/server/request-security'
import { bloodRateLimitResponse } from '@/lib/server/blood-rate-limit'
import { createSupabaseServerClient } from '@/lib/server/supabase'

export const dynamic = 'force-dynamic'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

function optionalNumber(value: unknown): number | null {
  if (value === '' || value === null || value === undefined) return null
  if (typeof value === 'number') return value
  if (typeof value === 'string' && value.trim()) return Number(value)
  return Number.NaN
}

function isValidDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export async function POST(request: NextRequest) {
  try {
    if (!isSameOriginRequest(request)) return NextResponse.json({ error: 'INVALID_ORIGIN' }, { status: 403 })
    const supabase = await createSupabaseServerClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const rateLimitResponse = await bloodRateLimitResponse(request, user.id)
    if (rateLimitResponse) return rateLimitResponse

    const body = await request.json()
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'INVALID_BIOMARKER_RESULT' }, { status: 400 })
    }
    const reportId = typeof body.reportId === 'string' ? body.reportId : ''
    const biomarkerId = typeof body.biomarkerId === 'string' ? body.biomarkerId : ''
    const biomarkerNameAsReported = typeof body.biomarkerNameAsReported === 'string'
      ? body.biomarkerNameAsReported.trim()
      : ''
    const unit = typeof body.unit === 'string' ? body.unit.trim() : ''
    const referenceRangeText = typeof body.referenceRangeText === 'string' ? body.referenceRangeText.trim() : ''
    const measuredAt = body.measuredAt === '' || body.measuredAt == null ? null : body.measuredAt
    const sourcePage = optionalNumber(body.sourcePage)
    const value = optionalNumber(body.value)
    const referenceLow = optionalNumber(body.referenceLow)
    const referenceHigh = optionalNumber(body.referenceHigh)

    if (!UUID_PATTERN.test(reportId) || !UUID_PATTERN.test(biomarkerId)
      || value === null || !Number.isFinite(value)
      || !unit || unit.length > 80
      || (body.referenceRangeText != null && typeof body.referenceRangeText !== 'string')
      || (referenceRangeText && referenceRangeText.length > 500)
      || (body.biomarkerNameAsReported != null && typeof body.biomarkerNameAsReported !== 'string')
      || biomarkerNameAsReported.length > 120
      || (referenceLow !== null && !Number.isFinite(referenceLow))
      || (referenceHigh !== null && !Number.isFinite(referenceHigh))
      || (referenceLow !== null && referenceHigh !== null && referenceLow > referenceHigh)
      || (measuredAt !== null && (typeof measuredAt !== 'string' || !isValidDate(measuredAt)))
      || (sourcePage !== null && (!Number.isFinite(sourcePage) || !Number.isInteger(sourcePage) || sourcePage < 1))) {
      return NextResponse.json({ error: 'INVALID_BIOMARKER_RESULT' }, { status: 400 })
    }

    const { data: consent, error: consentError } = await supabase
      .from('health_data_consents')
      .select('id')
      .eq('user_id', user.id)
      .eq('purpose', 'report_storage')
      .eq('policy_version', BLOOD_REPORT_CONSENT_VERSION)
      .is('revoked_at', null)
      .limit(1)
      .maybeSingle()
    if (consentError) {
      console.error('[Blood Reports] Biomarker consent check failed', { code: consentError.code || 'unknown' })
      return NextResponse.json({ error: 'CONSENT_CHECK_FAILED' }, { status: 503 })
    }
    if (!consent) return NextResponse.json({ error: 'REPORT_STORAGE_CONSENT_REQUIRED' }, { status: 403 })

    const { data: biomarker, error: biomarkerError } = await supabase
      .from('biomarkers')
      .select('code')
      .eq('id', biomarkerId)
      .eq('active', true)
      .maybeSingle()
    if (biomarkerError) {
      console.error('[Blood Reports] Biomarker lookup failed', { code: biomarkerError.code || 'unknown' })
      return NextResponse.json({ error: 'BIOMARKER_LOOKUP_FAILED' }, { status: 503 })
    }
    if (!biomarker) return NextResponse.json({ error: 'BIOMARKER_NOT_FOUND' }, { status: 400 })
    if ((biomarker.code === 'other' && !biomarkerNameAsReported)
      || (biomarker.code !== 'other' && biomarkerNameAsReported)) {
      return NextResponse.json({ error: 'INVALID_BIOMARKER_RESULT' }, { status: 400 })
    }

    const { data: report, error: reportError } = await supabase
      .from('blood_reports')
      .select('id')
      .eq('id', reportId)
      .eq('user_id', user.id)
      .is('deleted_at', null)
      .maybeSingle()
    if (reportError) {
      console.error('[Blood Reports] Biomarker report lookup failed', { code: reportError.code || 'unknown' })
      return NextResponse.json({ error: 'REPORT_LOOKUP_FAILED' }, { status: 503 })
    }
    if (!report) return NextResponse.json({ error: 'REPORT_NOT_FOUND' }, { status: 404 })

    const { data: result, error: insertError } = await supabase
      .from('biomarker_results')
      .insert({
        user_id: user.id,
        report_id: reportId,
        biomarker_id: biomarkerId,
        biomarker_name_as_reported: biomarkerNameAsReported || null,
        measured_at: measuredAt,
        value,
        unit,
        reference_low: referenceLow,
        reference_high: referenceHigh,
        reference_range_text: referenceRangeText || null,
        source: 'member_entered',
        source_page: sourcePage,
        confirmation_status: 'member_confirmed',
      })
      .select('id, report_id, biomarker_id, measured_at, value, unit, reference_low, reference_high, reference_range_text, source, source_page, confirmation_status, created_at')
      .single()
    if (insertError) {
      console.error('[Blood Reports] Biomarker result save failed', { code: insertError.code || 'unknown' })
      if (insertError.code === '23503') {
        return NextResponse.json({ error: 'BIOMARKER_NOT_FOUND' }, { status: 400 })
      }
      return NextResponse.json({ error: 'BIOMARKER_SAVE_FAILED' }, { status: 503 })
    }
    return NextResponse.json({ result }, { status: 201 })
  } catch (error) {
    console.error('[Blood Reports] Biomarker request failed', {
      errorType: error instanceof Error ? error.name : 'UnknownError',
    })
    return NextResponse.json({ error: 'BIOMARKER_SAVE_FAILED' }, { status: 500 })
  }
}
