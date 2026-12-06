import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseServerClient } from '@/lib/server/supabase'
import { BLOOD_REPORT_BUCKET } from '@/lib/blood/reports'
import { bloodRateLimitResponse } from '@/lib/server/blood-rate-limit'

export const dynamic = 'force-dynamic'

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ reportId: string }> },
) {
  const { reportId } = await params
  const supabase = await createSupabaseServerClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const rateLimitResponse = await bloodRateLimitResponse(_request, user.id)
  if (rateLimitResponse) return rateLimitResponse

  const { data: report, error: reportError } = await supabase
    .from('blood_reports')
    .select('storage_path, original_file_name')
    .eq('id', reportId)
    .eq('user_id', user.id)
    .is('deleted_at', null)
    .maybeSingle()
  if (reportError) {
    console.error('[Blood Reports] Report lookup failed', { code: reportError.code || 'unknown' })
    return NextResponse.json({ error: 'REPORT_LOOKUP_FAILED' }, { status: 503 })
  }
  if (!report) return NextResponse.json({ error: 'REPORT_NOT_FOUND' }, { status: 404 })

  const { data, error: signedUrlError } = await supabase.storage
    .from(BLOOD_REPORT_BUCKET)
    .createSignedUrl(report.storage_path, 60, { download: report.original_file_name })
  if (signedUrlError || !data?.signedUrl) {
    console.error('[Blood Reports] Private download link failed', { code: signedUrlError?.name || 'unknown' })
    return NextResponse.json({ error: 'REPORT_DOWNLOAD_UNAVAILABLE' }, { status: 503 })
  }
  return NextResponse.json(
    { signedUrl: data.signedUrl },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
