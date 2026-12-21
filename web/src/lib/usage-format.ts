/**
 * How a provider's usage amounts are written: money in its currency when the
 * provider names a real ISO 4217 code, a bare number for any other unit.
 * Shared by Settings → Model providers and the run picker, so both read the same.
 */
const amountFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
const moneyFormatters = new Map<string, Intl.NumberFormat | null>()

/** A formatter only for a real ISO 4217 code; anything else is an unknown unit and stays a bare number. */
export function moneyFormatter(currency?: string | null): Intl.NumberFormat | null {
  if (!currency || !/^[A-Za-z]{3}$/.test(currency)) return null
  const code = currency.toUpperCase()
  if (!moneyFormatters.has(code)) {
    try {
      moneyFormatters.set(code, new Intl.NumberFormat('en-US', { style: 'currency', currency: code }))
    } catch {
      moneyFormatters.set(code, null)
    }
  }
  return moneyFormatters.get(code) ?? null
}

/** `$12.40` for a known currency, `12.4` for an unknown unit. */
export function formatUsageAmount(value: number, currency?: string | null): string {
  const money = moneyFormatter(currency)
  return money ? money.format(value) : amountFormatter.format(value)
}

const shortFormatters = new Map<string, Intl.NumberFormat>()

/**
 * An amount in the fewest characters, for a row with little room: `$2.4k`
 * from 1,000, `$51` under it, and the cents of a small one (`$0.4`) so it
 * never reads `$0`. The exact amount belongs in the row's tooltip.
 */
export function formatShortAmount(value: number, currency?: string | null): string {
  const thousands = Math.abs(value) >= 1000
  const n = thousands ? value / 1000 : value
  const digits = thousands ? 1 : Math.abs(value) < 10 ? 2 : 0
  const code = moneyFormatter(currency) ? currency!.toUpperCase() : null
  const key = `${code ?? ''}:${digits}`
  let format = shortFormatters.get(key)
  if (!format) {
    format = new Intl.NumberFormat('en-US', { ...(code ? { style: 'currency' as const, currency: code } : {}), minimumFractionDigits: 0, maximumFractionDigits: digits })
    shortFormatters.set(key, format)
  }
  return format.format(n) + (thousands ? 'k' : '')
}
