/**
 * An allowance's words, the same in the tray and in Settings: the tokens left
 * ("About 62M of 100M tokens left": a running request can finish past the
 * total, so the count is approximate) and when it ends ("Ends in 18d"), or,
 * before the first request starts its period, how long it runs from then.
 */
import { formatEndsIn } from '@/lib/usage/time-left'

export interface UsageTokens {
  total: number
  used: number
  left: number
}

const COUNT = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })

export function tokensLeftText(tokens: UsageTokens): string {
  return `About ${COUNT.format(tokens.left)} of ${COUNT.format(tokens.total)} tokens left`
}

export function allowanceEndText(periodEndAt: number | null | undefined, days: number | null | undefined, now: number): string | null {
  const ends = formatEndsIn(periodEndAt, now)
  if (ends) return ends
  if (typeof days === 'number' && days > 0) return `${days} ${days === 1 ? 'day' : 'days'} from your first request`
  return null
}
