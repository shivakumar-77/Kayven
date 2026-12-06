import { timingSafeEqual } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseAdminClient } from '@/lib/server/supabase-admin'
import { BLOOD_REPORT_BUCKET } from '@/lib/blood/reports'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

function isAuthorized(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET
  const authorization = request.headers.get('authorization') || ''
  const supplied = authorization.startsWith('Bearer ') ? authorization.slice(7) : ''
  if (!secret || !supplied || secret.length !== supplied.length) return false
  return timingSafeEqual(Buffer.from(secret), Buffer.from(supplied))
}

export async function POST(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json(
      { error: process.env.CRON_SECRET ? 'Unauthorized' : 'CLEANUP_NOT_CONFIGURED' },
      { status: process.env.CRON_SECRET ? 401 : 503 },
    )
  }

  const admin = createSupabaseAdminClient()
  if (!admin) return NextResponse.json({ error: 'REPORT_STORAGE_UNAVAILABLE' }, { status: 503 })
  const { data: queued, error: listError } = await admin
    .from('blood_storage_cleanup_queue')
    .select('id, storage_path, attempts')
    .is('completed_at', null)
    .order('created_at')
    .limit(100)
  if (listError) {
    console.error('[Blood Cleanup] Queue read failed', { code: listError.code || 'unknown' })
    return NextResponse.json({ error: 'CLEANUP_QUEUE_UNAVAILABLE' }, { status: 503 })
  }

  let cleaned = 0
  let failed = 0
  for (const item of queued ?? []) {
    const { error: removeError } = await admin.storage.from(BLOOD_REPORT_BUCKET).remove([item.storage_path])
    const { error: updateError } = await admin
      .from('blood_storage_cleanup_queue')
      .update(removeError
        ? { attempts: item.attempts + 1, last_error_code: removeError.name || 'storage_error', updated_at: new Date().toISOString() }
        : { completed_at: new Date().toISOString(), last_error_code: null, updated_at: new Date().toISOString() })
      .eq('id', item.id)
    if (updateError) {
      console.error('[Blood Cleanup] Queue update failed', { code: updateError.code || 'unknown' })
      return NextResponse.json({ error: 'CLEANUP_QUEUE_UPDATE_FAILED' }, { status: 503 })
    }
    if (removeError) failed++
    else cleaned++
  }
  return NextResponse.json({ processed: (queued ?? []).length, cleaned, failed }, { headers: { 'Cache-Control': 'no-store' } })
}
