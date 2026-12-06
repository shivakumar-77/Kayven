import type { BillingPeriod, PlanId } from './plans'

export type CustomerPlanId = 'pro' | 'pro_ai'
export type PricingCurrency = 'INR' | 'USD'

export const SUBSCRIPTION_PLAN_IDS = ['standard', 'pro'] as const satisfies readonly PlanId[]

export const CUSTOMER_PLAN_IDS: Record<Exclude<PlanId, 'free' | 'basic' | 'premium'>, CustomerPlanId> = {
  standard: 'pro',
  pro: 'pro_ai',
}

export const APPROVED_SUBSCRIPTION_PRICES: Record<CustomerPlanId, Record<PricingCurrency, Record<BillingPeriod, number>>> = {
  pro: {
    INR: { monthly: 299, yearly: 1599 },
    USD: { monthly: 9.99, yearly: 69.99 },
  },
  pro_ai: {
    INR: { monthly: 899, yearly: 3799 },
    USD: { monthly: 19.99, yearly: 99.99 },
  },
}

export function getApprovedSubscriptionPrice(
  planId: typeof SUBSCRIPTION_PLAN_IDS[number],
  period: BillingPeriod,
  currency: string,
): number | null {
  if (currency !== 'INR' && currency !== 'USD') return null
  const customerPlanId = CUSTOMER_PLAN_IDS[planId]
  return APPROVED_SUBSCRIPTION_PRICES[customerPlanId][currency][period]
}

export function formatSubscriptionPrice(amount: number, currency: PricingCurrency): string {
  return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: currency === 'USD' ? 2 : 0,
    maximumFractionDigits: currency === 'USD' ? 2 : 0,
  }).format(amount)
}

export function isApprovedProviderPrice(
  amountMicros: number,
  productCurrency: string,
  approvedAmount: number | null,
): boolean {
  return approvedAmount !== null
    && (productCurrency === 'INR' || productCurrency === 'USD')
    && amountMicros === Math.round(approvedAmount * 1_000_000)
}

export function calculateApprovedYearlySavings(
  planId: typeof SUBSCRIPTION_PLAN_IDS[number],
  currency: PricingCurrency,
): { amount: number; percent: number } {
  const prices = APPROVED_SUBSCRIPTION_PRICES[CUSTOMER_PLAN_IDS[planId]][currency]
  const amount = prices.monthly * 12 - prices.yearly
  return {
    amount,
    percent: Math.round((amount / (prices.monthly * 12)) * 100),
  }
}
