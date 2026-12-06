import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseAdminClient } from '@/lib/server/supabase-admin'
import { createSupabaseServerClient } from '@/lib/server/supabase'
import { isSameOriginRequest } from '@/lib/server/request-security'
import { BLOOD_REPORT_BUCKET } from '@/lib/blood/reports'
import { bloodRateLimitResponse } from '@/lib/server/blood-rate-limit'

export const dynamic = 'force-dynamic'

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ reportId: string }> },
) {
  if (!isSameOriginRequest(_request)) return NextResponse.json({ error: 'INVALID_ORIGIN' }, { status: 403 })
  const { reportId } = await params
  const userClient = await createSupabaseServerClient()
  const { data: { user }, error: authError } = await userClient.auth.getUser()
  if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const rateLimitResponse = await bloodRateLimitResponse(_request, user.id)
  if (rateLimitResponse) return rateLimitResponse

  const admin = createSupabaseAdminClient()
  if (!admin) return NextResponse.json({ error: 'REPORT_STORAGE_UNAVAILABLE' }, { status: 503 })

  const { data: storagePath, error: deleteError } = await admin.rpc('soft_delete_blood_report', {
    p_report_id: reportId,
    p_user_id: user.id,
  })
  if (deleteError) {
    console.error('[Blood Reports] Report deletion failed', { code: deleteError.code || 'unknown' })
    return NextResponse.json({ error: 'REPORT_DELETE_FAILED' }, { status: 503 })
  }
  if (!storagePath) return NextResponse.json({ error: 'REPORT_NOT_FOUND' }, { status: 404 })

  const { error: storageError } = await admin.storage.from(BLOOD_REPORT_BUCKET).remove([storagePath])
  if (storageError) {
    const { error: queueError } = await admin.from('blood_storage_cleanup_queue').upsert({
      user_id: user.id,
      storage_path: storagePath,
      reason: 'report_delete',
      last_error_code: storageError.name || 'storage_error',
    }, { onConflict: 'storage_path' })
    console.error('[Blood Reports] Deleted report object cleanup failed', { code: storageError.name || 'unknown' })
    if (queueError) {
      console.error('[Blood Reports] Failed to queue private object cleanup', { code: queueError.code || 'unknown' })
      return NextResponse.json({ error: 'REPORT_REMOVED_STORAGE_CLEANUP_FAILED' }, { status: 502 })
    }
    return NextResponse.json({ error: 'REPORT_REMOVED_STORAGE_CLEANUP_PENDING' }, { status: 202 })
  }
  return NextResponse.json({ deleted: true })
}
