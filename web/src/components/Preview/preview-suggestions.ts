/**
 * What the Preview address field offers when focused, in two groups: the
 * local addresses this chat mentioned, and the ones opened here lately. An
 * address shows once, in the first group that has it.
 */

export type SuggestionGroup = 'mentioned' | 'recent'

export interface AddressSuggestion {
  group: SuggestionGroup
  /** The address without `http://`. */
  label: string
  /** What the address bar is given when the row is chosen. */
  value: string
}

/** Rows per group. */
export const MAX_PER_GROUP = 8

/** An address without `http://`. `https://` stays: it is the one that differs. */
export function shortAddress(url: string): string {
  return url.replace(/^http:\/\//i, '')
}

/**
 * The address field at rest: a server address leads with its host, then the
 * path muted after it, whose end is the part kept when it is cut.
 */
export function addressParts(url: string): { name: string; rest: string } {
  const short = shortAddress(url)
  const scheme = /^[a-z][a-z\d+.-]*:\/\//i.exec(short)?.[0] ?? ''
  const body = short.slice(scheme.length)
  const slash = body.indexOf('/')
  if (slash < 0) return { name: short, rest: '' }
  const path = body.slice(slash)
  return { name: scheme + body.slice(0, slash), rest: path === '/' ? '' : path }
}

/** One key per page: a server's root is the same page with or without its slash. */
const keyOf = (address: string) => shortAddress(address).replace(/([^/])\/$/, '$1')

export function addressSuggestions({ mentioned = [], recent, query, current }: {
  /** Addresses this chat named, newest first. */
  mentioned?: readonly string[]
  /** Addresses opened in this workspace lately, newest first. */
  recent: readonly string[]
  /** What was typed; empty lists everything. */
  query: string
  /** The address the tab shows, which is not offered again. */
  current: string
}): AddressSuggestion[] {
  const needle = shortAddress(query.trim()).toLowerCase()
  const seen = new Set([keyOf(current)])
  const out: AddressSuggestion[] = []
  const add = (group: SuggestionGroup, addresses: readonly string[]) => {
    let shown = 0
    for (const address of addresses) {
      if (shown >= MAX_PER_GROUP) return
      const key = keyOf(address)
      if (seen.has(key)) continue
      const label = shortAddress(address)
      if (needle && !label.toLowerCase().includes(needle)) continue
      seen.add(key)
      out.push({ group, label, value: address })
      shown += 1
    }
  }
  add('mentioned', mentioned)
  add('recent', recent)
  return out
}
