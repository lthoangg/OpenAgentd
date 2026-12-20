/**
 * What the Preview address field offers when focused, in three groups:
 * the pages this chat mentioned, the ones opened here lately, and the
 * workspace's HTML pages, most recently changed first. A page shows once,
 * in the first group that has it.
 *
 * An address is either a URL (it has a scheme) or a workspace-relative
 * file path; both are what the address bar takes.
 */

export type SuggestionGroup = 'mentioned' | 'recent' | 'page'

export interface AddressSuggestion {
  group: SuggestionGroup
  /** The row's text: a URL without `http://`, or a file's name. */
  label: string
  /** A file's folder, shown muted after its name; absent at the root and for URLs. */
  folder?: string
  /** The whole address as one line, the row's accessible name. */
  title: string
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
 * The address field at rest: what names the page first, the rest muted after
 * it. A file leads with its name and then its folder; a server address leads
 * with its host and then the path, whose end is the part kept when it is cut.
 */
export function addressParts(url: string): { name: string; rest: string } {
  const short = shortAddress(url)
  const scheme = /^[a-z][a-z\d+.-]*:\/\//i.exec(short)?.[0] ?? ''
  const body = short.slice(scheme.length)
  // A file tab shows a rooted path; a server address starts with its host.
  if (!scheme && body.startsWith('/')) {
    const path = body.slice(1)
    const cut = path.lastIndexOf('/')
    return cut < 0 ? { name: path || '/', rest: '' } : { name: path.slice(cut + 1) || path, rest: path.slice(0, cut + 1) }
  }
  const slash = body.indexOf('/')
  if (slash < 0) return { name: short, rest: '' }
  const path = body.slice(slash)
  return { name: scheme + body.slice(0, slash), rest: path === '/' ? '' : path }
}

const isUrl = (address: string) => address.includes('://')

/** One key per page: a URL without `http://`, a file as the rooted path a file tab shows. */
function keyOf(address: string): string {
  // A server's root is the same page with or without its slash.
  return isUrl(address) ? shortAddress(address).replace(/([^/])\/$/, '$1') : `/${address.replace(/^\.?\//, '')}`
}

function suggestion(group: SuggestionGroup, address: string): AddressSuggestion {
  if (isUrl(address)) {
    const label = shortAddress(address)
    return { group, label, title: label, value: address }
  }
  const path = address.replace(/^\.?\//, '')
  const cut = path.lastIndexOf('/')
  return cut < 0
    ? { group, label: path, title: path, value: path }
    : { group, label: path.slice(cut + 1), folder: path.slice(0, cut + 1), title: path, value: path }
}

export function addressSuggestions({ mentioned = [], recent, pages, query, current }: {
  /** Addresses this chat named, newest first. */
  mentioned?: readonly string[]
  /** Addresses opened in this workspace lately, newest first. */
  recent: readonly string[]
  /** The workspace's HTML pages, workspace-relative, most recently changed first. */
  pages: readonly string[]
  /** What was typed; empty lists everything. */
  query: string
  /** The address the tab shows, which is not offered again. */
  current: string
}): AddressSuggestion[] {
  const needle = shortAddress(query.trim()).toLowerCase()
  // The tab shows a file as a rooted path and a server address without `http://`.
  const seen = new Set([current.startsWith('/') ? current : keyOf(current.includes('://') ? current : `http://${current}`)])
  const out: AddressSuggestion[] = []
  const add = (group: SuggestionGroup, addresses: readonly string[]) => {
    let shown = 0
    for (const address of addresses) {
      if (shown >= MAX_PER_GROUP) return
      const key = keyOf(address)
      if (seen.has(key)) continue
      const row = suggestion(group, address)
      if (needle && !row.title.toLowerCase().includes(needle)) continue
      seen.add(key)
      out.push(row)
      shown += 1
    }
  }
  add('mentioned', mentioned)
  add('recent', recent)
  add('page', pages)
  return out
}
