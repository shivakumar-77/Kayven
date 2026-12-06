import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseAdminClient } from '@/lib/server/supabase-admin'
import { createSupabaseServerClient } from '@/lib/server/supabase'
import { isSameOriginRequest } from '@/lib/server/request-security'
import { bloodRateLimitResponse } from '@/lib/server/blood-rate-limit'
import {
  BLOOD_REPORT_BUCKET,
  BLOOD_REPORT_CONSENT_VERSION,
  BLOOD_REPORT_MAX_BYTES,
  isValidBloodReport,
  safeBloodReportFileName,
} from '@/lib/blood/reports'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    if (!isSameOriginRequest(request)) return NextResponse.json({ error: 'INVALID_ORIGIN' }, { status: 403 })
    const userClient = await createSupabaseServerClient()
    const { data: { user }, error: authError } = await userClient.auth.getUser()
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const rateLimitResponse = await bloodRateLimitResponse(request, user.id)
    if (rateLimitResponse) return rateLimitResponse

    const contentLength = Number(request.headers.get('content-length'))
    if (Number.isFinite(contentLength) && contentLength > BLOOD_REPORT_MAX_BYTES + 1024 * 1024) {
      return NextResponse.json({ error: 'REPORT_TOO_LARGE' }, { status: 413 })
    }

    const { data: consent, error: consentError } = await userClient
      .from('health_data_consents')
      .select('id')
      .eq('user_id', user.id)
      .eq('purpose', 'report_storage')
      .eq('policy_version', BLOOD_REPORT_CONSENT_VERSION)
      .is('revoked_at', null)
      .limit(1)
      .maybeSingle()
    if (consentError) {
      console.error('[Blood Reports] Consent check failed', { code: consentError.code || 'unknown' })
      return NextResponse.json({ error: 'CONSENT_CHECK_FAILED' }, { status: 503 })
    }
    if (!consent) return NextResponse.json({ error: 'REPORT_STORAGE_CONSENT_REQUIRED' }, { status: 403 })

    const formData = await request.formData()
    const file = formData.get('file')
    if (!(file instanceof File)) return NextResponse.json({ error: 'PDF_FILE_REQUIRED' }, { status: 400 })
    if (file.size > BLOOD_REPORT_MAX_BYTES) return NextResponse.json({ error: 'REPORT_TOO_LARGE' }, { status: 413 })

    const bytes = new Uint8Array(await file.arrayBuffer())
    if (!isValidBloodReport(file.name, file.type, bytes)) {
      return NextResponse.json({ error: 'INVALID_PDF' }, { status: 415 })
    }

    const admin = createSupabaseAdminClient()
    if (!admin) return NextResponse.json({ error: 'REPORT_STORAGE_UNAVAILABLE' }, { status: 503 })

    const storagePath = `${user.id}/${randomUUID()}.pdf`
    const { error: uploadError } = await admin.storage
      .from(BLOOD_REPORT_BUCKET)
      .upload(storagePath, bytes, { contentType: 'application/pdf', cacheControl: '0', upsert: false })
    if (uploadError) {
      console.error('[Blood Reports] Private upload failed', { code: uploadError.name || 'storage_error' })
      return NextResponse.json({ error: 'REPORT_UPLOAD_FAILED' }, { status: 502 })
    }

    const { data: reportId, error: recordError } = await admin.rpc('create_blood_report_record', {
      p_user_id: user.id,
      p_storage_path: storagePath,
      p_original_file_name: safeBloodReportFileName(file.name),
      p_size_bytes: file.size,
    })
    if (recordError || !reportId) {
      const { error: cleanupError } = await admin.storage.from(BLOOD_REPORT_BUCKET).remove([storagePath])
      console.error('[Blood Reports] Metadata save failed', {
        code: recordError?.code || 'unknown',
        cleanupFailed: Boolean(cleanupError),
      })
      return NextResponse.json({ error: 'REPORT_RECORD_FAILED' }, { status: 503 })
    }

    return NextResponse.json({
      report: {
        id: reportId,
        originalFileName: safeBloodReportFileName(file.name),
        sizeBytes: file.size,
        extractionStatus: 'not_started',
      },
    }, { status: 201 })
  } catch (error) {
    console.error('[Blood Reports] Upload request failed', {
      errorType: error instanceof Error ? error.name : 'UnknownError',
    })
    return NextResponse.json({ error: 'REPORT_UPLOAD_FAILED' }, { status: 500 })
  }
}
