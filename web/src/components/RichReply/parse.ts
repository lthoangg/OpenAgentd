/** Validate a bounded data block before rendering. Unknown shapes stay code. */
export interface SourceEntry {
  title: string
  url: string
  excerpt?: string
}

export interface Fact {
  text: string
  refs?: number[]
}

export interface CompareItem {
  name: string
  reason: string
  matches: number[]
  facts: (Fact | null)[]
}

export interface Series {
  name: string
  values: (number | null)[]
}

interface Base {
  v: 1
  title: string
  sources: SourceEntry[]
}

export type SourcesReply = Base & { kind: 'sources' }
export type CompareReply = Base & {
  kind: 'compare'
  fields: string[]
  filters: string[]
  items: CompareItem[]
}
export type ChartReply = Base & {
  kind: 'line' | 'bar'
  unit: string
  labels: string[]
  series: Series[]
  refs?: number[]
}
export type ParsedReply = SourcesReply | CompareReply | ChartReply

function onlyKeys(value: object, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key))
}

function text(value: unknown, max = 80): value is string {
  return typeof value === 'string' && !!value.trim() && codePoints(value) <= max
}

/** Code points, so a limit counts an emoji once and cannot be walked past with a surrogate pair. */
function codePoints(value: string): number {
  let count = 0
  for (let i = 0; i < value.length; ) {
    count++
    i += (value.codePointAt(i) ?? 0) > 0xffff ? 2 : 1
  }
  return count
}

/** Parse first: numeric and short IPv4 spellings normalize to dotted decimal. */
export function isSafeSourceUrl(raw: unknown): raw is string {
  if (!text(raw, 2048) || !/^https:\/\/[^/\s]/i.test(raw) || /[\s\\]/.test(raw)) return false
  try {
    const url = new URL(raw)
    const host = url.hostname.replace(/\.+$/, '')
    return !!host && !url.username && !url.password &&
      !/(^|\.)localhost$|^127\.|^0\.0\.0\.0$|^\[::(?:1|ffff:7f[\da-f]{2}:[\da-f]+)?\]$/.test(host)
  } catch {
    return false
  }
}

function sourceEntry(entry: unknown): SourceEntry | null {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry) || !onlyKeys(entry, ['title', 'url', 'excerpt'])) return null
  const { title, url, excerpt } = entry as Record<string, unknown>
  if (!text(title) || !isSafeSourceUrl(url) || (excerpt !== undefined && !text(excerpt, 320))) return null
  return excerpt === undefined ? { title, url } : { title, url, excerpt }
}

function sourceList(value: unknown, min: number): SourceEntry[] | null {
  if (value === undefined) return min === 0 ? [] : null
  if (!Array.isArray(value) || value.length < min || value.length > 12) return null
  const sources: SourceEntry[] = []
  for (const entry of value) {
    const source = sourceEntry(entry)
    if (!source) return null
    sources.push(source)
  }
  return sources
}

function labels(value: unknown, min: number, max: number): string[] | null {
  if (!Array.isArray(value) || value.length < min || value.length > max) return null
  const out: string[] = []
  for (const item of value) {
    if (!text(item) || out.includes(item)) return null
    out.push(item)
  }
  return out
}

/** One-based indexes into a list of `max` entries, with no duplicates. */
function indexes(value: unknown, max: number): number[] | null {
  if (!Array.isArray(value)) return null
  const out: number[] = []
  for (const item of value) {
    if (typeof item !== 'number' || !Number.isInteger(item) || item < 1 || item > max || out.includes(item)) return null
    out.push(item)
  }
  return out
}

function fact(value: unknown, sourceCount: number): Fact | null | undefined {
  if (value === null) return null
  if (typeof value !== 'object' || value === null || Array.isArray(value) || !onlyKeys(value, ['text', 'refs'])) return undefined
  const { text: body, refs } = value as Record<string, unknown>
  if (!text(body, 320)) return undefined
  if (refs === undefined) return { text: body }
  const parsed = indexes(refs, sourceCount)
  if (!parsed) return undefined
  return parsed.length ? { text: body, refs: parsed } : { text: body }
}

function parseSources(data: object): SourcesReply | null {
  if (!onlyKeys(data, ['v', 'kind', 'title', 'sources'])) return null
  const { title, sources } = data as Record<string, unknown>
  if (!text(title)) return null
  const parsed = sourceList(sources, 1)
  if (!parsed) return null
  return { v: 1, kind: 'sources', title, sources: parsed }
}

function parseCompare(data: object): CompareReply | null {
  if (!onlyKeys(data, ['v', 'kind', 'title', 'sources', 'fields', 'filters', 'items'])) return null
  const record = data as Record<string, unknown>
  if (!text(record.title)) return null
  const sources = sourceList(record.sources, 0)
  const fields = labels(record.fields, 1, 6)
  const filters = labels(record.filters, 0, 4)
  if (!sources || !fields || !filters || !Array.isArray(record.items) || record.items.length < 2 || record.items.length > 12) return null
  const items: CompareItem[] = []
  for (const entry of record.items) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry) || !onlyKeys(entry, ['name', 'reason', 'matches', 'facts'])) return null
    const item = entry as Record<string, unknown>
    const matches = indexes(item.matches, filters.length)
    if (!text(item.name) || !text(item.reason, 320) || !matches || items.some((other) => other.name === item.name)) return null
    if (!Array.isArray(item.facts) || item.facts.length !== fields.length) return null
    const facts: (Fact | null)[] = []
    for (const value of item.facts) {
      const parsed = fact(value, sources.length)
      if (parsed === undefined) return null
      facts.push(parsed)
    }
    items.push({ name: item.name, reason: item.reason, matches, facts })
  }
  return { v: 1, kind: 'compare', title: record.title, sources, fields, filters, items }
}

function parseChart(data: object, kind: 'line' | 'bar'): ChartReply | null {
  if (!onlyKeys(data, ['v', 'kind', 'title', 'sources', 'unit', 'labels', 'series', 'refs'])) return null
  const record = data as Record<string, unknown>
  if (!text(record.title) || !text(record.unit)) return null
  const sources = sourceList(record.sources, 0)
  const axis = labels(record.labels, 1, 60)
  if (!sources || !axis || !Array.isArray(record.series)) return null
  const count = record.series.length
  if (kind === 'bar' ? count !== 1 : count < 1 || count > 2) return null
  const series: Series[] = []
  for (const entry of record.series) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry) || !onlyKeys(entry, ['name', 'values'])) return null
    const item = entry as Record<string, unknown>
    if (!text(item.name) || series.some((other) => other.name === item.name) || !Array.isArray(item.values) || item.values.length !== axis.length) return null
    const values: (number | null)[] = []
    for (const value of item.values) {
      if (value === null) values.push(null)
      else if (typeof value !== 'number' || !Number.isFinite(value)) return null
      else values.push(value)
    }
    series.push({ name: item.name, values })
  }
  if (record.refs === undefined) return { v: 1, kind, title: record.title, unit: record.unit, labels: axis, series, sources }
  const refs = indexes(record.refs, sources.length)
  if (!refs) return null
  return { v: 1, kind, title: record.title, unit: record.unit, labels: axis, series, sources, ...(refs.length ? { refs } : {}) }
}

export function parseReply(source: string): ParsedReply | null {
  if (source.length > 16_384 || new TextEncoder().encode(source).length > 16_384) return null
  let data: unknown
  try {
    data = JSON.parse(source)
  } catch {
    return null
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null
  if ((data as { v?: unknown }).v !== 1) return null
  const kind = (data as { kind?: unknown }).kind
  if (kind === 'sources') return parseSources(data)
  if (kind === 'compare') return parseCompare(data)
  if (kind === 'line' || kind === 'bar') return parseChart(data, kind)
  return null
}
