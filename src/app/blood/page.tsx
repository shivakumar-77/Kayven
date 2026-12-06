'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import BottomNav from '@/components/BottomNav'
import PageHeader from '@/components/PageHeader'
import { supabase } from '@/lib/supabase'
import {
  BLOOD_REPORT_CONSENT_VERSION,
  BLOOD_REPORT_MAX_BYTES,
  classifyBiomarkerRange,
} from '@/lib/blood/reports'

type Consent = { id: string; consented_at: string; revoked_at: string | null }
type BloodReport = {
  id: string
  original_file_name: string
  size_bytes: number
  extraction_status: 'not_started' | 'pending' | 'completed' | 'failed'
  uploaded_at: string
}
type Biomarker = { id: string; code: string; name: string; category: string }
type BiomarkerResult = {
  id: string
  report_id: string
  biomarker_id: string
  measured_at: string | null
  value: number | null
  unit: string
  reference_low: number | null
  reference_high: number | null
  reference_range_text: string | null
  source: string
  source_page: number | null
  confirmation_status: string
  biomarker_name_as_reported: string | null
  biomarkers: { name: string; category: string } | null
  blood_reports: { original_file_name: string } | null
}
type RetestSchedule = {
  id: string
  due_on: string
  interval_months: 3 | 6 | null
  note: string | null
  status: 'scheduled' | 'completed' | 'cancelled'
  biomarker_id: string | null
  biomarkers: { name: string } | null
}

function formatSize(bytes: number) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function resultStatusLabel(result: BiomarkerResult) {
  if (result.value === null) return 'Text result'
  if (result.reference_range_text && result.reference_low === null && result.reference_high === null) {
    return 'Text range · not compared'
  }
  const status = classifyBiomarkerRange(result.value, result.reference_low, result.reference_high)
  if (status === 'no_reference_range') return 'No lab range'
  if (status === 'below_range') return 'Below lab range'
  if (status === 'above_range') return 'Above lab range'
  if (status === 'within_range') return 'Within lab range'
  return 'Within supplied boundary'
}

function resultStatusColor(result: BiomarkerResult) {
  const status = result.value === null
    ? 'no_reference_range'
    : classifyBiomarkerRange(result.value, result.reference_low, result.reference_high)
  if (status === 'below_range' || status === 'above_range') {
    return { background: 'var(--orange-bg)', color: 'var(--orange)' }
  }
  if (status === 'within_range') return { background: 'var(--green-bg)', color: 'var(--green)' }
  return { background: 'var(--card2)', color: 'var(--muted)' }
}

function displayReference(result: BiomarkerResult) {
  if (result.reference_range_text) return result.reference_range_text
  if (result.reference_low !== null && result.reference_high !== null) {
    return `${result.reference_low}–${result.reference_high} ${result.unit}`
  }
  if (result.reference_low !== null) return `≥ ${result.reference_low} ${result.unit}`
  if (result.reference_high !== null) return `≤ ${result.reference_high} ${result.unit}`
  return 'Not supplied by the lab'
}

export default function BloodPage() {
  const router = useRouter()
  const [userId, setUserId] = useState<string | null>(null)
  const [consent, setConsent] = useState<Consent | null>(null)
  const [reports, setReports] = useState<BloodReport[]>([])
  const [biomarkers, setBiomarkers] = useState<Biomarker[]>([])
  const [results, setResults] = useState<BiomarkerResult[]>([])
  const [retests, setRetests] = useState<RetestSchedule[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [consentChecked, setConsentChecked] = useState(false)
  const [consentSaving, setConsentSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [selectedReportId, setSelectedReportId] = useState('')
  const [selectedBiomarkerId, setSelectedBiomarkerId] = useState('')
  const [resultValue, setResultValue] = useState('')
  const [resultUnit, setResultUnit] = useState('')
  const [measuredAt, setMeasuredAt] = useState('')
  const [sourcePage, setSourcePage] = useState('')
  const [referenceLow, setReferenceLow] = useState('')
  const [referenceHigh, setReferenceHigh] = useState('')
  const [referenceRangeText, setReferenceRangeText] = useState('')
  const [biomarkerNameAsReported, setBiomarkerNameAsReported] = useState('')
  const [savingResult, setSavingResult] = useState(false)
  const [retestDueOn, setRetestDueOn] = useState('')
  const [retestInterval, setRetestInterval] = useState<'3' | '6' | ''>('')
  const [retestBiomarkerId, setRetestBiomarkerId] = useState('')
  const [retestNote, setRetestNote] = useState('')
  const [savingRetest, setSavingRetest] = useState(false)
  const loadedUserId = useRef<string | null>(null)

  const activeConsent = consent !== null && consent.revoked_at === null
  const orderedBiomarkers = useMemo(
    () => [...biomarkers].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name)),
    [biomarkers],
  )
  const biomarkerTrends = useMemo(() => {
    const groups = new Map<string, BiomarkerResult[]>()
    for (const result of results) {
      const key = `${result.biomarker_id}:${result.unit}`
      groups.set(key, [...(groups.get(key) ?? []), result])
    }
    return [...groups.entries()].map(([key, entries]) => {
      const chronological = [...entries].reverse()
      const numeric = chronological.filter((entry): entry is BiomarkerResult & { value: number } =>
        typeof entry.value === 'number' && Number.isFinite(entry.value))
      const values = numeric.map(entry => entry.value)
      const min = Math.min(...values)
      const max = Math.max(...values)
      const span = max - min || 1
      const points = numeric.map((entry, index) => {
        const x = numeric.length === 1 ? 50 : (index / (numeric.length - 1)) * 100
        const y = 30 - ((entry.value - min) / span) * 24
        return `${x},${y}`
      }).join(' ')
      return {
        key,
        entries: chronological,
        latest: numeric[numeric.length - 1] ?? null,
        previous: numeric.length > 1 ? numeric[numeric.length - 2] : null,
        points,
      }
    })
  }, [results])
  const currentResults = useMemo(() => {
    const seen = new Set<string>()
    return results.filter(result => {
      const key = `${result.biomarker_id}:${result.unit}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }, [results])
  const trendResults = useMemo(
    () => biomarkerTrends.filter(group => group.entries.length > 1 && group.latest !== null),
    [biomarkerTrends],
  )
  const selectedBiomarker = biomarkers.find(item => item.id === selectedBiomarkerId)

  const loadData = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser()
      if (authError) throw authError
      if (!user) {
        loadedUserId.current = null
        setUserId(null)
        setConsent(null)
        setReports([])
        setBiomarkers([])
        setResults([])
        setRetests([])
        router.replace('/auth?next=%2Fblood')
        return
      }
      if (loadedUserId.current && loadedUserId.current !== user.id) {
        setConsent(null)
        setReports([])
        setBiomarkers([])
        setResults([])
        setRetests([])
      }
      loadedUserId.current = user.id
      setUserId(user.id)
      const [consentResponse, reportResponse, biomarkerResponse, resultResponse, retestResponse] = await Promise.all([
        supabase.from('health_data_consents')
          .select('id, consented_at, revoked_at')
          .eq('user_id', user.id)
          .eq('purpose', 'report_storage')
          .eq('policy_version', BLOOD_REPORT_CONSENT_VERSION)
          .order('consented_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
        supabase.from('blood_reports')
          .select('id, original_file_name, size_bytes, extraction_status, uploaded_at')
          .eq('user_id', user.id)
          .is('deleted_at', null)
          .order('uploaded_at', { ascending: false }),
        supabase.from('biomarkers')
          .select('id, code, name, category')
          .eq('active', true)
          .order('category')
          .order('name'),
        supabase.from('biomarker_results')
          .select('id, report_id, biomarker_id, measured_at, value, unit, reference_low, reference_high, reference_range_text, source, source_page, confirmation_status, biomarker_name_as_reported, biomarkers(name, category), blood_reports(original_file_name)')
          .eq('user_id', user.id)
          .order('measured_at', { ascending: false, nullsFirst: false })
          .order('created_at', { ascending: false }),
        supabase.from('retest_schedules')
          .select('id, due_on, interval_months, note, status, biomarker_id, biomarkers(name)')
          .eq('user_id', user.id)
          .order('due_on'),
      ])
      const failedQuery = [consentResponse, reportResponse, biomarkerResponse, resultResponse, retestResponse].find(query => query.error)
      if (failedQuery?.error) throw failedQuery.error

      const loadedReports = (reportResponse.data ?? []) as BloodReport[]
      setConsent(consentResponse.data as Consent | null)
      setReports(loadedReports)
      setBiomarkers((biomarkerResponse.data ?? []) as Biomarker[])
      setResults((resultResponse.data ?? []) as unknown as BiomarkerResult[])
      setRetests((retestResponse.data ?? []) as unknown as RetestSchedule[])
      setSelectedReportId(current => loadedReports.some(report => report.id === current)
        ? current
        : loadedReports[0]?.id ?? '')
    } catch (loadError) {
      console.error('[Blood Reports] Failed to load member data', {
        code: typeof loadError === 'object' && loadError && 'code' in loadError ? String(loadError.code) : 'unknown',
      })
      setError('We could not load your blood reports. Check your connection and try again.')
    } finally {
      setLoading(false)
    }
  }, [router])

  useEffect(() => { void loadData() }, [loadData])

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!session?.user) {
        loadedUserId.current = null
        setUserId(null)
        setConsent(null)
        setReports([])
        setBiomarkers([])
        setResults([])
        setRetests([])
        router.replace('/auth?next=%2Fblood')
        return
      }
      if (loadedUserId.current && loadedUserId.current !== session.user.id) {
        setConsent(null)
        setReports([])
        setBiomarkers([])
        setResults([])
        setRetests([])
        window.setTimeout(() => { void loadData() }, 0)
      }
    })
    return () => subscription.unsubscribe()
  }, [loadData, router])

  async function grantConsent() {
    if (!userId || !consentChecked) return
    setConsentSaving(true)
    setError('')
    setNotice('')
    try {
      const { error: consentError } = await supabase.from('health_data_consents').insert({
        user_id: userId,
        purpose: 'report_storage',
        policy_version: BLOOD_REPORT_CONSENT_VERSION,
      })
      if (consentError) throw consentError
      setConsentChecked(false)
      setNotice('Report storage consent saved. You can now securely upload a report.')
      await loadData()
    } catch (consentError) {
      const errorCode = typeof consentError === 'object' && consentError && 'code' in consentError
        ? String(consentError.code)
        : 'unknown'
      console.error('[Blood Reports] Consent could not be saved', {
        code: errorCode,
      })
      if (['42P01', 'PGRST204', 'PGRST205'].includes(errorCode)) {
        setError('Blood report setup is incomplete. Apply both Blood database migrations to this Supabase project, then refresh.')
      } else if (errorCode === '42501') {
        setError('Supabase denied the consent save. Check that both Blood migrations and their access policies are applied to this project.')
      } else if (errorCode === '23503') {
        setError('Your account profile is not ready for Blood reports. Complete profile setup, then try again.')
      } else {
        setError('We could not save your consent. No report was uploaded. Check the browser console for the Supabase error code.')
      }
    } finally {
      setConsentSaving(false)
    }
  }

  async function revokeConsent() {
    setError('')
    setNotice('')
    const { error: revokeError } = await supabase.rpc('revoke_blood_report_consent')
    if (revokeError) {
      console.error('[Blood Reports] Consent revocation failed', { code: revokeError.code || 'unknown' })
      setError('We could not update your consent. Please try again.')
      return
    }
    setNotice('New uploads are disabled. Your existing reports remain available until you delete them.')
    await loadData()
  }

  async function uploadReport(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!activeConsent) {
      setError('Give report-storage consent before uploading.')
      return
    }
    if (!selectedFile) {
      setError('Choose a PDF report to upload.')
      return
    }
    if (selectedFile.size > BLOOD_REPORT_MAX_BYTES) {
      setError('The PDF must be 20 MB or smaller.')
      return
    }

    setUploading(true)
    setError('')
    setNotice('')
    try {
      const formData = new FormData()
      formData.set('file', selectedFile)
      const response = await fetch('/api/blood/reports', { method: 'POST', body: formData })
      const payload = await response.json()
      if (!response.ok) {
        const messages: Record<string, string> = {
          REPORT_STORAGE_CONSENT_REQUIRED: 'Give report-storage consent before uploading.',
          REPORT_STORAGE_UNAVAILABLE: 'Private report storage is not configured on the server. Check SUPABASE_SERVICE_ROLE_KEY in .env.local, then restart the dev server.',
          REPORT_UPLOAD_FAILED: 'Supabase could not store this PDF. Check the server logs and confirm the private bucket is available.',
          REPORT_RECORD_FAILED: 'The PDF could not be added to your report history. Check the server logs before retrying.',
          CONSENT_CHECK_FAILED: 'We could not verify report-storage consent. Refresh the page and try again.',
          PDF_FILE_REQUIRED: 'Choose a PDF report to upload.',
          REPORT_TOO_LARGE: 'The PDF must be 20 MB or smaller.',
          INVALID_PDF: 'This file does not appear to be a valid PDF report.',
        }
        throw new Error(messages[payload.error] || 'The report could not be uploaded. Please try again.')
      }
      setSelectedFile(null)
      const input = document.getElementById('blood-report-file') as HTMLInputElement | null
      if (input) input.value = ''
      setNotice('Report uploaded privately. It has not been read or interpreted.')
      await loadData()
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : 'The report could not be uploaded.')
    } finally {
      setUploading(false)
    }
  }

  async function openReport(report: BloodReport) {
    setError('')
    try {
      const response = await fetch(`/api/blood/reports/${report.id}/download`)
      const payload = await response.json()
      if (!response.ok || typeof payload.signedUrl !== 'string') {
        throw new Error('The private report could not be opened. Please try again.')
      }
      const link = document.createElement('a')
      link.href = payload.signedUrl
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      link.click()
    } catch (downloadError) {
      setError(downloadError instanceof Error ? downloadError.message : 'The private report could not be opened.')
    }
  }

  async function deleteReport(report: BloodReport) {
    if (!window.confirm(`Permanently delete "${report.original_file_name}" and its stored PDF?`)) return
    setError('')
    setNotice('')
    try {
      const response = await fetch(`/api/blood/reports/${report.id}`, { method: 'DELETE' })
      const payload = await response.json()
      if (!response.ok) {
        throw new Error(payload.error === 'REPORT_REMOVED_STORAGE_CLEANUP_PENDING'
          ? 'The report was removed from your history. Secure file cleanup is queued for retry.'
          : payload.error === 'REPORT_REMOVED_STORAGE_CLEANUP_FAILED'
            ? 'The report was removed from your history, but its stored PDF could not be queued for cleanup. Contact support.'
          : 'The report could not be deleted. Please try again.')
      }
      setNotice('Report and its stored PDF were deleted.')
      await loadData()
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'The report could not be deleted.')
      await loadData()
    }
  }

  async function saveBiomarkerResult(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSavingResult(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch('/api/blood/biomarker-results', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reportId: selectedReportId,
          biomarkerId: selectedBiomarkerId,
          value: resultValue,
          unit: resultUnit,
          measuredAt,
          sourcePage,
          referenceLow,
          referenceHigh,
          referenceRangeText,
          biomarkerNameAsReported,
        }),
      })
      const payload = await response.json()
      if (!response.ok) {
        throw new Error(payload.error === 'REPORT_NOT_FOUND'
          ? 'Choose a report that is still in your history.'
          : 'The biomarker value could not be saved. Check the fields and try again.')
      }
      setResultValue('')
      setResultUnit('')
      setMeasuredAt('')
      setSourcePage('')
      setReferenceLow('')
      setReferenceHigh('')
      setReferenceRangeText('')
      setBiomarkerNameAsReported('')
      setNotice('Value saved as manually entered and confirmed by you. It is not a diagnosis.')
      await loadData()
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'The biomarker value could not be saved.')
    } finally {
      setSavingResult(false)
    }
  }

  async function createRetestSchedule(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSavingRetest(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch('/api/blood/retests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dueOn: retestDueOn,
          intervalMonths: retestInterval,
          biomarkerId: retestBiomarkerId,
          note: retestNote,
        }),
      })
      if (!response.ok) throw new Error('The reminder could not be saved. Check the date and try again.')
      setRetestDueOn('')
      setRetestInterval('')
      setRetestBiomarkerId('')
      setRetestNote('')
      setNotice('Your in-app retest reminder is saved. It is a personal reminder, not medical advice.')
      await loadData()
    } catch (scheduleError) {
      setError(scheduleError instanceof Error ? scheduleError.message : 'The reminder could not be saved.')
    } finally {
      setSavingRetest(false)
    }
  }

  async function updateRetestSchedule(scheduleId: string, status: 'completed' | 'cancelled') {
    setError('')
    setNotice('')
    try {
      const response = await fetch(`/api/blood/retests/${scheduleId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      })
      if (!response.ok) throw new Error('The reminder could not be updated. Please try again.')
      setNotice(status === 'completed' ? 'Retest reminder marked complete.' : 'Retest reminder cancelled.')
      await loadData()
    } catch (scheduleError) {
      setError(scheduleError instanceof Error ? scheduleError.message : 'The reminder could not be updated.')
    }
  }

  return (
    <main style={{ minHeight: '100dvh', paddingBottom: 'calc(120px + env(safe-area-inset-bottom, 0px))', background: 'var(--surface)' }}>
      <PageHeader title="Blood reports" href="/dashboard" subtitle="Your private health records" />
      <div style={{ width: 'min(100% - 32px, 760px)', margin: '0 auto', padding: '18px 0 32px' }}>
        <header style={{ marginBottom: 18 }}>
          <p style={{ margin: 0, color: 'var(--primary)', fontSize: 11, fontWeight: 800, letterSpacing: '.09em', textTransform: 'uppercase' }}>KAYVEN HEALTH RECORDS · INDIA</p>
          <h1 style={{ margin: '7px 0', color: 'var(--text)', fontSize: 27, lineHeight: 1.15, letterSpacing: '-.035em' }}>Blood reports, kept private</h1>
          <p style={{ margin: 0, maxWidth: 620, color: 'var(--muted)', fontSize: 14, lineHeight: 1.55 }}>
            Store original lab PDFs and record values exactly as printed. Kayven does not read or interpret uploaded reports in this version.
          </p>
        </header>

        {error && <div role="alert" style={{ marginBottom: 12, padding: 12, borderRadius: 12, background: 'var(--red-bg)', color: 'var(--red)', fontSize: 13 }}>{error}</div>}
        {notice && <div role="status" aria-live="polite" style={{ marginBottom: 12, padding: 12, borderRadius: 12, background: 'var(--primary-bg)', color: 'var(--primary-dark)', fontSize: 13 }}>{notice}</div>}
        {loading && <div className="card" aria-busy="true" style={{ height: 110, marginBottom: 14 }} />}
        {!loading && currentResults.length > 0 && (
          <section aria-label="Biomarker overview" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8, marginBottom: 14 }}>
            {[
              { label: 'Tracked', value: currentResults.length },
              { label: 'Outside supplied range', value: currentResults.filter(result =>
                result.value !== null
                && ['below_range', 'above_range'].includes(classifyBiomarkerRange(result.value, result.reference_low, result.reference_high)),
              ).length },
              { label: 'With history', value: trendResults.length },
            ].map(metric => (
              <div key={metric.label} className="card" style={{ padding: 12, textAlign: 'center' }}>
                <strong style={{ display: 'block', color: 'var(--text)', fontSize: 20 }}>{metric.value}</strong>
                <span style={{ display: 'block', marginTop: 3, color: 'var(--muted)', fontSize: 10, lineHeight: 1.35 }}>{metric.label}</span>
              </div>
            ))}
          </section>
        )}

        {!loading && !activeConsent && (
          <section className="card" aria-labelledby="blood-consent-heading" style={{ marginBottom: 14, padding: 17 }}>
            <h2 id="blood-consent-heading" style={{ margin: 0, color: 'var(--text)', fontSize: 17 }}>Choose whether to store reports</h2>
            <p style={{ margin: '8px 0 12px', color: 'var(--text-2)', fontSize: 13, lineHeight: 1.55 }}>
              If you agree, Kayven will store the PDF in private, account-scoped storage on its configured Supabase project. This consent is only for report storage. It does not authorize AI analysis, clinician or coach access, laboratory sharing, or communications. Reports are not automatically extracted or reviewed.
            </p>
            <ul style={{ display: 'grid', gap: 5, margin: '0 0 12px', paddingLeft: 19, color: 'var(--muted)', fontSize: 12, lineHeight: 1.5 }}>
              <li>Only your signed-in account can access reports in the app; authorized infrastructure operators may have technical access.</li>
              <li>Kayven has not verified this project's India data residency or established a published retention period for this pilot. Do not upload if India-only residency is required.</li>
              <li>Revoking consent stops new uploads; existing reports remain until you delete them. Deletion removes the report from your history and requests removal of its stored PDF.</li>
            </ul>
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: 9, color: 'var(--text)', fontSize: 13, lineHeight: 1.45 }}>
              <input type="checkbox" checked={consentChecked} onChange={event => setConsentChecked(event.target.checked)} style={{ marginTop: 2, accentColor: 'var(--primary)' }} />
              <span>I understand and agree to private report storage as described above. I can revoke this consent at any time.</span>
            </label>
            <button type="button" disabled={!consentChecked || consentSaving} onClick={() => void grantConsent()} style={{ minHeight: 44, marginTop: 13, padding: '10px 15px', border: 0, borderRadius: 12, background: 'var(--primary)', color: 'var(--primary-contrast)', font: 'inherit', fontWeight: 750, cursor: !consentChecked || consentSaving ? 'not-allowed' : 'pointer', opacity: !consentChecked || consentSaving ? .55 : 1 }}>
              {consentSaving ? 'Saving consent…' : 'Agree and continue'}
            </button>
          </section>
        )}

        {activeConsent && (
          <section className="card" aria-labelledby="blood-upload-heading" style={{ marginBottom: 14, padding: 17 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', gap: 12 }}>
              <div>
                <h2 id="blood-upload-heading" style={{ margin: 0, color: 'var(--text)', fontSize: 17 }}>Add a lab report</h2>
                <p style={{ margin: '5px 0 0', color: 'var(--muted)', fontSize: 12, lineHeight: 1.5 }}>Private PDF storage · up to 20 MB · manual entry only</p>
              </div>
              <button type="button" onClick={() => void revokeConsent()} style={{ minHeight: 36, padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 10, background: 'var(--card)', color: 'var(--muted)', font: 'inherit', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>Revoke consent</button>
            </div>
            <form onSubmit={event => void uploadReport(event)} style={{ display: 'grid', gap: 10, marginTop: 14 }}>
              <label htmlFor="blood-report-file" style={{ color: 'var(--text-2)', fontSize: 12, fontWeight: 700 }}>PDF report</label>
              <p style={{ margin: 0, color: 'var(--muted)', fontSize: 11, lineHeight: 1.45 }}>
                PDF malware scanning and OCR are not configured. Only upload a report you trust; review values yourself before entering them.
              </p>
              <input
                id="blood-report-file"
                type="file"
                accept="application/pdf,.pdf"
                onChange={event => setSelectedFile(event.target.files?.[0] ?? null)}
                style={{ width: '100%', padding: 11, border: '1px solid var(--border)', borderRadius: 12, background: 'var(--surface)', color: 'var(--text)', font: 'inherit', fontSize: 13 }}
              />
              <button type="submit" disabled={!selectedFile || uploading} style={{ minHeight: 44, padding: '11px 15px', border: 0, borderRadius: 12, background: 'var(--primary)', color: 'var(--primary-contrast)', font: 'inherit', fontWeight: 750, cursor: !selectedFile || uploading ? 'not-allowed' : 'pointer', opacity: !selectedFile || uploading ? .55 : 1 }}>
                {uploading ? 'Uploading securely…' : 'Upload private report'}
              </button>
            </form>
          </section>
        )}

        <section className="card" aria-labelledby="blood-reports-heading" style={{ marginBottom: 14, padding: 17 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <h2 id="blood-reports-heading" style={{ margin: 0, color: 'var(--text)', fontSize: 17 }}>Your reports</h2>
            <span style={{ padding: '5px 9px', borderRadius: 999, background: 'var(--primary-bg)', color: 'var(--primary)', fontSize: 10, fontWeight: 800 }}>PRIVATE</span>
          </div>
          {loading
            ? <div className="skeleton" aria-busy="true" style={{ height: 65, marginTop: 12, borderRadius: 12 }} />
            : reports.length === 0
              ? <p style={{ margin: '11px 0 0', color: 'var(--muted)', fontSize: 13 }}>No reports uploaded yet. Reports are never shared or interpreted automatically.</p>
              : <ul style={{ display: 'grid', gap: 9, padding: 0, margin: '12px 0 0', listStyle: 'none' }}>
                {reports.map(report => (
                  <li key={report.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: 12, border: '1px solid var(--border)', borderRadius: 13, background: 'var(--surface)' }}>
                    <div style={{ minWidth: 0 }}>
                      <strong style={{ display: 'block', overflow: 'hidden', color: 'var(--text)', fontSize: 13, textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{report.original_file_name}</strong>
                      <span style={{ display: 'block', marginTop: 4, color: 'var(--muted)', fontSize: 11 }}>
                        {new Date(report.uploaded_at).toLocaleDateString()} · {formatSize(report.size_bytes)} · Not extracted
                      </span>
                    </div>
                    <div style={{ display: 'flex', flexShrink: 0, gap: 7 }}>
                      <button type="button" onClick={() => void openReport(report)} aria-label={`Open ${report.original_file_name}`} style={{ minHeight: 38, padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 10, background: 'var(--card)', color: 'var(--primary)', font: 'inherit', fontSize: 11, fontWeight: 750, cursor: 'pointer' }}>Open</button>
                      <button type="button" onClick={() => void deleteReport(report)} aria-label={`Delete ${report.original_file_name}`} style={{ minHeight: 38, padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 10, background: 'var(--card)', color: 'var(--muted)', font: 'inherit', fontSize: 11, fontWeight: 750, cursor: 'pointer' }}>Delete</button>
                    </div>
                  </li>
                ))}
              </ul>}
        </section>

        {activeConsent && reports.length > 0 && (
          <section className="card" aria-labelledby="biomarker-entry-heading" style={{ marginBottom: 14, padding: 17 }}>
            <h2 id="biomarker-entry-heading" style={{ margin: 0, color: 'var(--text)', fontSize: 17 }}>Record a value from your report</h2>
            <p style={{ margin: '6px 0 0', color: 'var(--muted)', fontSize: 12, lineHeight: 1.5 }}>Enter the value and units as printed. Reference ranges are optional and must come from this lab report.</p>
            <form onSubmit={event => void saveBiomarkerResult(event)} style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10, marginTop: 13 }}>
              <label style={{ display: 'grid', gap: 5, color: 'var(--text-2)', fontSize: 11, fontWeight: 700 }}>
                Report
                <select required value={selectedReportId} onChange={event => setSelectedReportId(event.target.value)} style={fieldStyle}>
                  <option value="">Choose report</option>
                  {reports.map(report => <option key={report.id} value={report.id}>{report.original_file_name}</option>)}
                </select>
              </label>
              <label style={{ display: 'grid', gap: 5, color: 'var(--text-2)', fontSize: 11, fontWeight: 700 }}>
                Biomarker
                <select required value={selectedBiomarkerId} onChange={event => {
                  const biomarkerId = event.target.value
                  setSelectedBiomarkerId(biomarkerId)
                  if (biomarkers.find(item => item.id === biomarkerId)?.code !== 'other') setBiomarkerNameAsReported('')
                }} style={fieldStyle}>
                  <option value="">Choose biomarker</option>
                  {orderedBiomarkers.map(biomarker => <option key={biomarker.id} value={biomarker.id}>{biomarker.name} · {biomarker.category}</option>)}
                </select>
              </label>
              {selectedBiomarker?.code === 'other' && (
                <label style={{ ...labelStyle, gridColumn: '1 / -1' }}>Biomarker name (as printed)
                  <input required maxLength={120} value={biomarkerNameAsReported} onChange={event => setBiomarkerNameAsReported(event.target.value)} style={fieldStyle} />
                </label>
              )}
              <label style={labelStyle}>Value
                <input required inputMode="decimal" type="number" step="any" value={resultValue} onChange={event => setResultValue(event.target.value)} style={fieldStyle} />
              </label>
              <label style={labelStyle}>Unit (as printed)
                <input required maxLength={80} value={resultUnit} onChange={event => setResultUnit(event.target.value)} placeholder="e.g. mg/dL" style={fieldStyle} />
              </label>
              <label style={labelStyle}>Test date (optional)
                <input type="date" value={measuredAt} onChange={event => setMeasuredAt(event.target.value)} style={fieldStyle} />
              </label>
              <label style={labelStyle}>Report page (optional)
                <input type="number" min="1" step="1" value={sourcePage} onChange={event => setSourcePage(event.target.value)} placeholder="Page" style={fieldStyle} />
              </label>
              <label style={labelStyle}>Lab range lower bound (optional)
                <input type="number" step="any" value={referenceLow} onChange={event => setReferenceLow(event.target.value)} style={fieldStyle} />
              </label>
              <label style={labelStyle}>Lab range upper bound (optional)
                <input type="number" step="any" value={referenceHigh} onChange={event => setReferenceHigh(event.target.value)} style={fieldStyle} />
              </label>
              <label style={{ ...labelStyle, gridColumn: '1 / -1' }}>Reference text (optional, as printed)
                <input maxLength={500} value={referenceRangeText} onChange={event => setReferenceRangeText(event.target.value)} style={fieldStyle} />
              </label>
              <div style={{ gridColumn: '1 / -1', padding: 10, borderRadius: 10, background: 'var(--primary-bg)', color: 'var(--text-2)', fontSize: 11, lineHeight: 1.45 }}>
                Saving confirms that you entered this value from the selected report. Kayven does not verify the entry or provide a diagnosis.
              </div>
              <button type="submit" disabled={savingResult || !selectedReportId || !selectedBiomarkerId} style={{ gridColumn: '1 / -1', minHeight: 44, padding: 10, border: 0, borderRadius: 12, background: 'var(--primary)', color: 'var(--primary-contrast)', font: 'inherit', fontWeight: 750, cursor: savingResult ? 'wait' : 'pointer', opacity: savingResult ? .6 : 1 }}>
                {savingResult ? 'Saving value…' : 'Save confirmed value'}
              </button>
            </form>
          </section>
        )}

        <section className="card" aria-labelledby="biomarker-history-heading" style={{ marginBottom: 14, padding: 17 }}>
          <h2 id="biomarker-history-heading" style={{ margin: 0, color: 'var(--text)', fontSize: 17 }}>Biomarker history</h2>
          {loading
            ? <div className="skeleton" aria-busy="true" style={{ height: 65, marginTop: 12, borderRadius: 12 }} />
            : results.length === 0
              ? <p style={{ margin: '10px 0 0', color: 'var(--muted)', fontSize: 13 }}>Values you enter from your reports will appear here. No ranges or results are supplied by Kayven.</p>
              : <ul style={{ display: 'grid', gap: 9, padding: 0, margin: '12px 0 0', listStyle: 'none' }}>
                {results.map(result => (
                  <li key={result.id} style={{ padding: 12, border: '1px solid var(--border)', borderRadius: 13, background: 'var(--surface)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                      <div>
                        <strong style={{ color: 'var(--text)', fontSize: 13 }}>{result.biomarker_name_as_reported || result.biomarkers?.name || 'Biomarker'}</strong>
                        <p style={{ margin: '4px 0 0', color: 'var(--muted)', fontSize: 11 }}>
                          {result.measured_at ? new Date(`${result.measured_at}T12:00:00`).toLocaleDateString() : 'Test date not recorded'}
                          {' · '}{result.blood_reports?.original_file_name ?? 'Report'}
                          {result.source_page ? ` · page ${result.source_page}` : ''}
                        </p>
                      </div>
                      <span style={{ padding: '5px 8px', borderRadius: 999, fontSize: 10, fontWeight: 750, ...resultStatusColor(result) }}>{resultStatusLabel(result)}</span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginTop: 12 }}>
                      <strong style={{ color: 'var(--text)', fontSize: 22, letterSpacing: '-.03em' }}>{result.value ?? '—'}</strong>
                      <span style={{ color: 'var(--muted)', fontSize: 12 }}>{result.unit}</span>
                    </div>
                    <p style={{ margin: '5px 0 0', color: 'var(--muted)', fontSize: 11 }}>
                      Lab reference: {displayReference(result)} · Entered by you
                    </p>
                  </li>
                ))}
              </ul>}
        </section>

        {trendResults.length > 0 && (
          <section className="card" aria-labelledby="biomarker-trends-heading" style={{ marginBottom: 14, padding: 17 }}>
            <h2 id="biomarker-trends-heading" style={{ margin: 0, color: 'var(--text)', fontSize: 17 }}>Change across reports</h2>
            <p style={{ margin: '6px 0 0', color: 'var(--muted)', fontSize: 12, lineHeight: 1.5 }}>
              Lines compare entries with the same recorded units. They show reported values only and are not a clinical assessment.
            </p>
            <div style={{ display: 'grid', gap: 10, marginTop: 12 }}>
              {trendResults.map(trend => {
                const latest = trend.latest
                const previous = trend.previous
                const label = latest?.biomarker_name_as_reported || latest?.biomarkers?.name || 'Biomarker'
                const delta = latest && previous ? latest.value - previous.value : null
                return (
                  <article key={trend.key} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', alignItems: 'center', gap: 10, padding: 12, border: '1px solid var(--border)', borderRadius: 13, background: 'var(--surface)' }}>
                    <div>
                      <strong style={{ color: 'var(--text)', fontSize: 13 }}>{label}</strong>
                      <p style={{ margin: '4px 0 0', color: 'var(--muted)', fontSize: 11 }}>
                        {previous?.value} → {latest?.value} {latest?.unit}
                        {delta !== null ? ` · change ${delta > 0 ? '+' : ''}${Number(delta.toFixed(4))} ${latest?.unit}` : ''}
                      </p>
                      {latest && <span style={{ display: 'block', marginTop: 4, color: 'var(--muted)', fontSize: 10 }}>
                        Latest: {latest.measured_at ? new Date(`${latest.measured_at}T12:00:00`).toLocaleDateString() : 'date not recorded'}
                      </span>}
                    </div>
                    <svg viewBox="0 0 100 36" role="img" aria-label={`${label} recorded values trend`} style={{ width: 84, height: 34, overflow: 'visible' }}>
                      <polyline points={trend.points} fill="none" stroke="var(--primary)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                      <circle cx="100" cy={trend.points.split(' ').at(-1)?.split(',')[1] ?? '18'} r="3" fill="var(--primary)" />
                    </svg>
                  </article>
                )
              })}
            </div>
          </section>
        )}

        <section className="card" aria-labelledby="blood-retest-heading" style={{ marginBottom: 14, padding: 17 }}>
          <h2 id="blood-retest-heading" style={{ margin: 0, color: 'var(--text)', fontSize: 17 }}>Retest reminders</h2>
          <p style={{ margin: '6px 0 0', color: 'var(--muted)', fontSize: 12, lineHeight: 1.5 }}>
            Choose a date for your own in-app reminder. Three- and six-month options are configurable only; they are not medical guidance and do not send push/email reminders.
          </p>
          <form onSubmit={event => void createRetestSchedule(event)} style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10, marginTop: 13 }}>
            <label style={labelStyle}>Reminder date
              <input required type="date" min={new Date().toISOString().slice(0, 10)} value={retestDueOn} onChange={event => setRetestDueOn(event.target.value)} style={fieldStyle} />
            </label>
            <label style={labelStyle}>Optional interval
              <select value={retestInterval} onChange={event => setRetestInterval(event.target.value as '3' | '6' | '')} style={fieldStyle}>
                <option value="">Date only</option>
                <option value="3">3 months (chosen by me)</option>
                <option value="6">6 months (chosen by me)</option>
              </select>
            </label>
            <label style={{ ...labelStyle, gridColumn: '1 / -1' }}>Optional biomarker
              <select value={retestBiomarkerId} onChange={event => setRetestBiomarkerId(event.target.value)} style={fieldStyle}>
                <option value="">Any / not specified</option>
                {orderedBiomarkers.map(biomarker => <option key={biomarker.id} value={biomarker.id}>{biomarker.name}</option>)}
              </select>
            </label>
            <label style={{ ...labelStyle, gridColumn: '1 / -1' }}>Optional note
              <input maxLength={500} value={retestNote} onChange={event => setRetestNote(event.target.value)} placeholder="Personal context, not medical advice" style={fieldStyle} />
            </label>
            <button type="submit" disabled={savingRetest || !retestDueOn} style={{ gridColumn: '1 / -1', minHeight: 42, border: 0, borderRadius: 11, background: 'var(--primary)', color: 'var(--primary-contrast)', font: 'inherit', fontWeight: 750, cursor: savingRetest ? 'wait' : 'pointer', opacity: savingRetest || !retestDueOn ? .55 : 1 }}>
              {savingRetest ? 'Saving reminder…' : 'Save in-app reminder'}
            </button>
          </form>
          {retests.length > 0 && (
            <ul style={{ display: 'grid', gap: 8, padding: 0, margin: '12px 0 0', listStyle: 'none' }}>
              {retests.map(schedule => (
                <li key={schedule.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: 11, border: '1px solid var(--border)', borderRadius: 12, background: 'var(--surface)' }}>
                  <div>
                    <strong style={{ color: 'var(--text)', fontSize: 12 }}>{new Date(`${schedule.due_on}T12:00:00`).toLocaleDateString()} · {schedule.biomarkers?.name || 'General retest reminder'}</strong>
                    <p style={{ margin: '3px 0 0', color: 'var(--muted)', fontSize: 10 }}>
                      {schedule.status === 'scheduled' ? 'In-app reminder' : schedule.status}
                      {schedule.interval_months ? ` · ${schedule.interval_months}-month interval selected by you` : ''}
                      {schedule.note ? ` · ${schedule.note}` : ''}
                    </p>
                  </div>
                  {schedule.status === 'scheduled' && (
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button type="button" onClick={() => void updateRetestSchedule(schedule.id, 'completed')} style={smallButtonStyle}>Done</button>
                      <button type="button" onClick={() => void updateRetestSchedule(schedule.id, 'cancelled')} style={smallButtonStyle}>Cancel</button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card" aria-labelledby="blood-services-heading" style={{ padding: 16, border: '1px solid color-mix(in srgb, var(--primary) 22%, var(--border))' }}>
          <h2 id="blood-services-heading" style={{ margin: 0, color: 'var(--text)', fontSize: 16 }}>Testing and professional review</h2>
          <p style={{ margin: '7px 0 0', color: 'var(--text-2)', fontSize: 12, lineHeight: 1.55 }}>
            No diagnostic lab, OCR service, verified clinician partner, or coaching provider is connected. No prices, test availability, appointments, booking, consultation, or medical review are offered.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8, marginTop: 12 }}>
            {['Lab marketplace', 'Sample tracking', 'Doctor review', 'Nutrition & fitness coaching'].map(service => (
              <button key={service} type="button" disabled aria-disabled="true" style={{ minHeight: 42, padding: 9, border: '1px solid var(--border)', borderRadius: 11, background: 'var(--surface)', color: 'var(--muted)', font: 'inherit', fontSize: 11, fontWeight: 700, cursor: 'not-allowed', opacity: .8 }}>
                {service} · unavailable
              </button>
            ))}
          </div>
        </section>
        <button type="button" onClick={() => void loadData()} style={{ display: 'block', margin: '14px auto 0', minHeight: 40, padding: '8px 13px', border: '1px solid var(--border)', borderRadius: 10, background: 'var(--card)', color: 'var(--primary)', font: 'inherit', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>Refresh records</button>
      </div>
      <BottomNav />
    </main>
  )
}

const fieldStyle: React.CSSProperties = {
  width: '100%',
  minHeight: 42,
  padding: '9px 10px',
  border: '1px solid var(--border)',
  borderRadius: 10,
  background: 'var(--surface)',
  color: 'var(--text)',
  font: 'inherit',
  fontSize: 13,
}

const labelStyle: React.CSSProperties = {
  display: 'grid',
  gap: 5,
  color: 'var(--text-2)',
  fontSize: 11,
  fontWeight: 700,
}

const smallButtonStyle: React.CSSProperties = {
  minHeight: 34,
  padding: '6px 9px',
  border: '1px solid var(--border)',
  borderRadius: 9,
  background: 'var(--card)',
  color: 'var(--primary)',
  font: 'inherit',
  fontSize: 10,
  fontWeight: 750,
  cursor: 'pointer',
}
