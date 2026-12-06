import assert from 'node:assert/strict'
import {
  INITIAL_ANSWERS, buildCompletedProfilePatch, buildDraftPatch, calculateTargets,
  getWorkoutRecommendation, isMissingOnboardingSchema, parseLocalOnboardingDraft,
  restoreOnboarding, safeReturnPath, validateOnboardingStep,
} from './onboarding'

export function runOnboardingTests() {
  assert.equal(isMissingOnboardingSchema({
    code: 'PGRST204',
    message: "Could not find the 'onboarding_data' column in the schema cache",
  }), true)
  assert.equal(isMissingOnboardingSchema({ code: '42703', message: 'column onboarding_completed_at does not exist' }), true)
  assert.equal(isMissingOnboardingSchema({ code: 'PGRST204', message: "Could not find the 'name' column" }), false)

  assert.equal(safeReturnPath('/dashboard'), '/dashboard')
  assert.equal(safeReturnPath('//evil.example'), null)
  assert.equal(safeReturnPath('https://evil.example'), null)
  assert.equal(safeReturnPath('/auth/callback'), null)
  assert.equal(safeReturnPath('/onboarding'), null)
  assert.equal(safeReturnPath('/onboarding/complete'), '/onboarding/complete')
  assert.equal(safeReturnPath('/onboarding/other'), null)

  const answers = {
    ...INITIAL_ANSWERS,
    goal: 'lose' as const,
    age: '31', height: '172', weight: '78', activity: 'moderate' as const,
    diet: 'none' as const, experience: 'beginner' as const,
    trainingLocation: 'home' as const, trainingDays: '3',
  }
  assert.deepEqual(validateOnboardingStep(1, answers), {})
  assert.deepEqual(validateOnboardingStep(2, answers), {})
  assert.equal(validateOnboardingStep(5, { ...answers, diet: '' }).diet, undefined)
  assert.equal(validateOnboardingStep(6, { ...answers, trainingDays: '' }).trainingDays, undefined)
  assert.equal(validateOnboardingStep(6, { ...answers, experience: '' }).experience !== undefined, true)
  assert.equal(calculateTargets(answers)?.calories && calculateTargets(answers)!.calories >= 1200, true)
  assert.equal(calculateTargets(answers)?.waterMl, 2250)
  assert.equal(calculateTargets(answers)?.stepGoal, 9000)
  assert.match(getWorkoutRecommendation(answers).title, /Strength/)
  assert.equal(validateOnboardingStep(3, { ...answers, targetWeight: '95' }).targetWeight !== undefined, true)

  const serializedDraft = JSON.stringify({ version: 1, currentStep: 5, answers: { ...answers, allergies: 'peanuts' }, savedAt: 10_000 })
  assert.equal(parseLocalOnboardingDraft(serializedDraft, 11_000)?.answers.allergies, 'peanuts')
  assert.equal(parseLocalOnboardingDraft(serializedDraft, 10_000 + 8 * 24 * 60 * 60 * 1000), null)
  assert.equal(parseLocalOnboardingDraft('{bad json', 11_000), null)

  const restored = restoreOnboarding({ onboarding_data: { currentStep: 5, answers: { ...answers, allergies: 'peanuts' } } })
  assert.equal(restored.step, 5)
  assert.equal(restored.answers.allergies, 'peanuts')
  assert.equal(restoreOnboarding({ age: 31, height: 172, current_weight_kg: 78 }).answers.sex, '')

  const draftPatch = buildDraftPatch('user-id', answers, 2)
  assert.equal(draftPatch.gender, null, 'the auth-trigger default gender is cleared until the user chooses one')
  const patch = buildCompletedProfilePatch('user-id', answers, '2026-10-24T00:00:00.000Z')
  assert.equal(patch.onboarding_completed_at, '2026-10-24T00:00:00.000Z')
  assert.equal(patch.gender, null, 'optional sex is never inferred')
  assert.equal(patch.current_weight_kg, 78)
  assert.equal(patch.goal, 'lose')
  assert.equal(patch.water_goal, calculateTargets(answers)?.waterMl)
  assert.equal(patch.weight_goal, null, 'an optional target is not filled from the database default')
  assert.equal((patch.onboarding_data as { recommendations: { workout: { title: string } } }).recommendations.workout.title, getWorkoutRecommendation(answers).title)
  console.log('Onboarding validation, persistence and completion checks passed.')
}
