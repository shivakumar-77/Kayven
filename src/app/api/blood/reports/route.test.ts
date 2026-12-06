declare const require: (id: string) => any

const USER = { id: '00000000-0000-4000-8000-000000000001' }
const REPORT_ID = '00000000-0000-4000-8000-000000000002'
const PDF_BYTES = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF')

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

function install(options: { user?: typeof USER | null; consent?: boolean; failRecord?: boolean } = {}) {
  const uploads: Array<{ path: string; bytes: Uint8Array; options: Record<string, unknown> }> = []
  const removals: string[][] = []
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = []
  const user = options.user === undefined ? USER : options.user

  const query = {
    select() { return this },
    eq() { return this },
    is() { return this },
    limit() { return this },
    maybeSingle: async () => ({ data: options.consent ? { id: 'consent-1' } : null, error: null }),
  }
  ;(globalThis as any).__kayvenTestServerClient = {
    auth: { getUser: async () => ({ data: { user }, error: null }) },
    from: () => query,
  }
  ;(globalThis as any).__kayvenTestAdminClient = {
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string, bytes: Uint8Array, uploadOptions: Record<string, unknown>) => {
          assert(bucket === 'blood-reports-private', 'reports must use the private bucket')
          uploads.push({ path, bytes, options: uploadOptions })
          return { error: null }
        },
        remove: async (paths: string[]) => { removals.push(paths); return { error: null } },
      }),
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args })
      if (options.failRecord) return { data: null, error: { code: 'db_error' } }
      return { data: REPORT_ID, error: null }
    },
  }
  return { uploads, removals, rpcCalls }
}

async function post(
  outputRoot: string,
  file?: File,
  origin = 'http://localhost',
): Promise<{ status: number; body: any }> {
  const { NextRequest } = require('next/server')
  const route = require(`${outputRoot}/app/api/blood/reports/route.js`)
  const form = new FormData()
  if (file) form.set('file', file)
  const request = new NextRequest('http://localhost/api/blood/reports', {
    method: 'POST',
    headers: { origin },
    body: form,
  })
  const response = await route.POST(request)
  return { status: response.status, body: await response.json() }
}

export async function runBloodReportRouteTests(outputRoot: string): Promise<void> {
  const originalError = console.error
  const originalEnvironment = {
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  }
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key'
  console.error = () => undefined
  try {
    let harness = install({ user: null, consent: true })
    let response = await post(outputRoot, new File([PDF_BYTES], 'report.pdf', { type: 'application/pdf' }))
    assert(response.status === 401 && harness.uploads.length === 0, 'unauthenticated uploads must not reach storage')

    harness = install({ user: USER, consent: true })
    response = await post(outputRoot, new File([PDF_BYTES], 'report.pdf', { type: 'application/pdf' }), 'https://untrusted.example')
    assert(response.status === 403 && harness.uploads.length === 0, 'cross-origin uploads must be rejected before storage')

    harness = install({ user: USER, consent: false })
    response = await post(outputRoot, new File([PDF_BYTES], 'report.pdf', { type: 'application/pdf' }))
    assert(response.status === 403 && response.body.error === 'REPORT_STORAGE_CONSENT_REQUIRED', 'upload must require current report-storage consent')
    assert(harness.uploads.length === 0, 'uploads without consent must not reach storage')

    harness = install({ user: USER, consent: true })
    response = await post(outputRoot, new File([new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c])], 'report.pdf', { type: 'application/pdf' }))
    assert(response.status === 415 && response.body.error === 'INVALID_PDF', 'spoofed PDF MIME must be rejected')
    assert(harness.uploads.length === 0, 'invalid PDF must not reach storage')

    harness = install({ user: USER, consent: true })
    response = await post(outputRoot, new File([PDF_BYTES], 'report.pdf', { type: 'application/pdf' }))
    assert(response.status === 201 && response.body.report?.id === REPORT_ID, `authorized PDF upload must create a report record (${response.status}: ${response.body.error || 'no report'})`)
    assert(harness.uploads.length === 1 && harness.uploads[0].path.startsWith(`${USER.id}/`), 'private object path must be scoped to the signed-in user')
    assert(harness.rpcCalls.length === 1 && harness.rpcCalls[0].name === 'create_blood_report_record', 'metadata must be recorded only after object upload')

    harness = install({ user: USER, consent: true, failRecord: true })
    response = await post(outputRoot, new File([PDF_BYTES], 'report.pdf', { type: 'application/pdf' }))
    assert(response.status === 503 && harness.removals.length === 1, 'uploaded object must be cleaned up if report metadata cannot be saved')
  } finally {
    console.error = originalError
    if (originalEnvironment.supabaseUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL
    else process.env.NEXT_PUBLIC_SUPABASE_URL = originalEnvironment.supabaseUrl
    if (originalEnvironment.serviceRoleKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY
    else process.env.SUPABASE_SERVICE_ROLE_KEY = originalEnvironment.serviceRoleKey
  }
}
