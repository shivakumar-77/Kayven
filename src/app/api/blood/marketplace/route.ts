import { NextResponse } from 'next/server'
import { createSupabaseServerClient } from '@/lib/server/supabase'
import { getDiagnosticProvider } from '@/lib/blood/provider-adapters'

export const dynamic = 'force-dynamic'

export async function GET() {
  const supabase = await createSupabaseServerClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const provider = getDiagnosticProvider()
  if (!provider) {
    return NextResponse.json(
      { error: 'DIAGNOSTIC_PROVIDER_NOT_CONFIGURED', tests: [] },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    )
  }
  return NextResponse.json({ error: 'DIAGNOSTIC_PROVIDER_UNAVAILABLE', tests: [] }, { status: 503 })
}
