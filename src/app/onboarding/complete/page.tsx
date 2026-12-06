'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import {
  buildCompletedProfilePatch,
  clearLocalOnboardingDraft,
  loadLocalOnboardingDraft,
  markReturningUser,
  validateOnboardingStep,
} from '@/lib/onboarding'

export default function CompleteOnboardingPage() {
  const router = useRouter()
  const started = useRef(false)
  const [message, setMessage] = useState('Saving your personalized profile…')
  const [error, setError] = useState('')

  const synchronizeProfile = useCallback(async () => {
    if (started.current) return
    started.current = true
    setError('')
    setMessage('Saving your personalized profile…')

    try {
      const { data: auth, error: authError } = await supabase.auth.getSession()
      if (authError) throw new Error('We could not confirm your account. Please try again.')
      if (!auth.session) {
        if (loadLocalOnboardingDraft()) {
          router.replace('/auth?mode=signup&next=%2Fonboarding%2Fcomplete')
        } else {
          router.replace('/onboarding')
        }
        return
      }

      markReturningUser()
      const { data: profile, error: profileError } = await supabase
        .from('profiles')
        .select('onboarding_completed_at')
        .eq('id', auth.session.user.id)
        .maybeSingle()
      if (profileError) throw new Error('We could not load your profile. Your answers are still saved on this device.')
      if (profile?.onboarding_completed_at) {
        clearLocalOnboardingDraft()
        router.replace('/dashboard')
        return
      }

      const draft = loadLocalOnboardingDraft()
      if (!draft) {
        router.replace('/onboarding')
        return
      }

      for (const requiredStep of [1, 2, 4, 5, 6]) {
        const errors = validateOnboardingStep(requiredStep, draft.answers)
        if (Object.keys(errors).length) {
          router.replace('/onboarding')
          return
        }
      }

      const completedAt = new Date().toISOString()
      const recommendations = buildCompletedProfilePatch(auth.session.user.id, draft.answers, completedAt)
      const waterAndActivity = recommendations.onboarding_data as { recommendations: { stepGoal: number } }
      const { error: preferencesError } = await supabase.from('health_tracking_preferences').upsert({
        user_id: auth.session.user.id,
        step_goal: waterAndActivity.recommendations.stepGoal,
        updated_at: completedAt,
      }, { onConflict: 'user_id' })
      if (preferencesError) throw new Error('We could not save your activity target. Your answers are still saved on this device.')

      const { error: saveError } = await supabase.from('profiles').upsert(recommendations, { onConflict: 'id' })
      if (saveError) throw new Error('We could not finish saving your profile. Your answers are still saved on this device.')

      clearLocalOnboardingDraft()
      router.replace('/dashboard')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'We could not save your profile. Please try again.')
    } finally {
      started.current = false
    }
  }, [router])

  useEffect(() => {
    void synchronizeProfile()
  }, [synchronizeProfile])

  return (
    <main className="ob-loading-error" aria-live="polite">
      <img src="/Kayven.PNG" alt="Kayven" width={48} height={48} />
      <h1>{error ? 'Your answers are safe' : 'Getting your Kayven profile ready'}</h1>
      <p>{error || message}</p>
      {error && <button className="ob-button ob-button-primary" type="button" onClick={() => void synchronizeProfile()}>Try again</button>}
      {error && <button className="ob-skip-intro" type="button" onClick={() => router.replace('/onboarding')}>Review my answers</button>}
    </main>
  )
}