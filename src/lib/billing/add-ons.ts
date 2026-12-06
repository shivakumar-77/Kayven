export type AddOnCategory = 'coaching' | 'programs' | 'health_services'
export type AddOnCadence = 'monthly' | 'three_months' | 'one_time'

export interface AddOnOffer {
  id: string
  name: string
  category: AddOnCategory
  priceInr: number
  cadence: AddOnCadence
  markerLabel?: string
}

export const INDIA_ADD_ONS: readonly AddOnOffer[] = [
  { id: 'nutritionist', name: 'Nutritionist', category: 'coaching', priceInr: 2799, cadence: 'monthly' },
  { id: 'workout-coach', name: 'Workout Coach', category: 'coaching', priceInr: 2599, cadence: 'monthly' },
  { id: 'all-in-one-coach', name: 'One Coach for All + Priority Support', category: 'coaching', priceInr: 9999, cadence: 'three_months' },
  { id: 'glp-1-program', name: 'GLP-1 Program', category: 'programs', priceInr: 4999, cadence: 'monthly' },
  { id: 'essential-blood-test', name: 'Essential Blood Test', category: 'health_services', priceInr: 1499, cadence: 'one_time', markerLabel: '60+ markers' },
  { id: 'advanced-blood-test', name: 'Advanced Blood Test', category: 'health_services', priceInr: 3499, cadence: 'one_time', markerLabel: '100+ markers' },
  { id: 'blood-retest', name: 'Blood Retest', category: 'health_services', priceInr: 1199, cadence: 'one_time', markerLabel: '60 markers' },
]

export function formatAddOnPrice(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount)
}

export function addOnCadenceLabel(cadence: AddOnCadence): string {
  if (cadence === 'monthly') return 'per month'
  if (cadence === 'three_months') return 'per 3 months'
  return 'one-time'
}
