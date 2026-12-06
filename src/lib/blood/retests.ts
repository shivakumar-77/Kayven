const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export function isValidBloodRetestDueDate(value: unknown, now = new Date()): value is string {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  if (Number.isNaN(parsed.getTime())) return false
  const today = new Date(now)
  today.setUTCHours(0, 0, 0, 0)
  const latest = new Date(today)
  latest.setUTCFullYear(latest.getUTCFullYear() + 5)
  return parsed.toISOString().slice(0, 10) === value
    && parsed >= today
    && parsed <= latest
}
