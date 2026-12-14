/**
 * The popup's list: accounts of one provider under one name, and the short
 * forms a one-line row needs. Tray-only, apart from ``providerView`` (which
 * the app reads for ``windowLabel``), so none of it loads with the app.
 */
import type { MeterRow, ProviderView, Row } from './providerView'

/** "Resets in 2h" → "2h", "Resetting now" → "now": a limit row's short form. */
export function shortReset(reset: string | null): string | null {
  if (!reset) return null
  return reset === 'Resetting now' ? 'now' : reset.replace(/^Resets in /, '')
}

/** An account near or at a limit; held (old) numbers never are. */
export function needsAttention(view: ProviderView): boolean {
  return !view.held && (view.reached || view.tone === 'crit')
}

/** The limit that stands for a whole account when it is one row: the fullest bar, else its first value. */
export function tightestRow(view: ProviderView): Row | null {
  const meters = view.rows.filter((row): row is MeterRow => row.kind === 'meter')
  if (meters.length === 0) return view.rows.find((row) => row.tone === 'crit') ?? view.rows[0] ?? null
  return meters.reduce((a, b) => (Number(b.reached) - Number(a.reached) || b.percent - a.percent) > 0 ? b : a)
}

export interface ProviderGroup {
  key: string
  label: string
  /** One per account; the ones near or at a limit first, the rest in the server's order. */
  views: ProviderView[]
  near: number
  reached: number
}

/** Accounts of one provider under one name, providers in the order the server lists them. */
export function groupProviders(views: ProviderView[]): ProviderGroup[] {
  const groups = new Map<string, ProviderView[]>()
  for (const view of views) groups.set(view.provider, [...(groups.get(view.provider) ?? []), view])
  return [...groups].map(([provider, accounts]) => {
    const sorted = accounts.length > 1 ? [...accounts].sort((a, b) => Number(needsAttention(b)) - Number(needsAttention(a))) : accounts
    const attention = sorted.filter(needsAttention)
    const reached = attention.filter((view) => view.reached).length
    return { key: provider, label: sorted[0]!.label, views: sorted, near: attention.length - reached, reached }
  })
}
