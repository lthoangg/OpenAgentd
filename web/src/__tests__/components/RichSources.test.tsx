import { describe, it, expect, afterEach, spyOn } from 'bun:test'
import '@testing-library/jest-dom'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

import { parseReply, isSafeSourceUrl } from '@/components/RichReply/parse'
import { Sources } from '@/components/RichReply/Sources'
import type { SourceEntry } from '@/components/RichReply/parse'

afterEach(cleanup)

const SAFE_URL = 'https://github.com/cjpais/Handy'

function sourcesFence(entries: unknown, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ v: 1, kind: 'sources', title: 'Pages', sources: entries, ...extra })
}

describe('parseReply — sources fences', () => {
  it('parses a valid sources fence into its validated object', () => {
    const body = sourcesFence([
      { title: 'Handy README', url: SAFE_URL, excerpt: 'Works completely offline.' },
      { title: 'VoiceInk FAQ', url: 'https://tryvoiceink.com/faq' },
    ])
    expect(parseReply(body)).toEqual({
      v: 1,
      kind: 'sources',
      title: 'Pages',
      sources: [
        { title: 'Handy README', url: SAFE_URL, excerpt: 'Works completely offline.' },
        { title: 'VoiceInk FAQ', url: 'https://tryvoiceink.com/faq' },
      ],
    })
  })

  it('requires a short title and ignores surrounding whitespace', () => {
    expect(parseReply(sourcesFence([{ title: 'T', url: SAFE_URL }], { title: undefined }))).toBeNull()
    expect(parseReply(sourcesFence([{ title: 'T', url: SAFE_URL }], { title: 'a'.repeat(81) }))).toBeNull()
    const body = `  ${sourcesFence([{ title: 'T', url: SAFE_URL }], { title: 'Official pages' })}  `
    const parsed = parseReply(body)
    expect(parsed?.kind).toBe('sources')
    expect(parsed && parsed.kind === 'sources' ? parsed.title : undefined).toBe('Official pages')
  })

  it('rejects a body over 16 KiB even when every field is within its own limit', () => {
    // Twelve entries at the 2,048-character URL cap: each entry is valid on
    // its own, so only the body cap can reject it.
    const longUrl = `https://example.com/${'a'.repeat(2000)}`
    const entries = Array.from({ length: 12 }, (_, i) => ({ title: `Source ${i}`, url: longUrl }))
    const body = sourcesFence(entries)
    expect(new TextEncoder().encode(body).length).toBeGreaterThan(16 * 1024)
    expect(parseReply(body)).toBeNull()
  })

  it('rejects a missing or wrong version', () => {
    expect(parseReply(sourcesFence([{ title: 'T', url: SAFE_URL }], { v: 2 }))).toBeNull()
    expect(parseReply(sourcesFence([{ title: 'T', url: SAFE_URL }], { v: undefined }))).toBeNull()
  })

  it('rejects JSON that is not an object', () => {
    expect(parseReply('not json')).toBeNull()
    expect(parseReply('[1,2]')).toBeNull()
    expect(parseReply('"sources"')).toBeNull()
    expect(parseReply('null')).toBeNull()
  })

  it('rejects unknown, missing and incomplete kinds', () => {
    expect(parseReply(JSON.stringify({ v: 1, kind: 'widgets', sources: [] }))).toBeNull()
    expect(parseReply(JSON.stringify({ v: 1, sources: [{ title: 'T', url: SAFE_URL }] }))).toBeNull()
    expect(parseReply(JSON.stringify({ v: 1, kind: 'compare' }))).toBeNull()
    expect(parseReply(JSON.stringify({ v: 1, kind: 'line' }))).toBeNull()
    expect(parseReply(JSON.stringify({ v: 1, kind: 'bar' }))).toBeNull()
  })

  it('rejects unknown fields on the block and on an entry', () => {
    expect(parseReply(sourcesFence([{ title: 'T', url: SAFE_URL }], { color: 'red' }))).toBeNull()
    expect(parseReply(sourcesFence([{ title: 'T', url: SAFE_URL, href: SAFE_URL }]))).toBeNull()
  })

  it('rejects a missing, empty or oversized sources list', () => {
    expect(parseReply(JSON.stringify({ v: 1, kind: 'sources' }))).toBeNull()
    expect(parseReply(sourcesFence([]))).toBeNull()
    const thirteen = Array.from({ length: 13 }, (_, i) => ({ title: `T${i}`, url: SAFE_URL }))
    expect(parseReply(sourcesFence(thirteen))).toBeNull()
    expect(parseReply(sourcesFence({ 0: { title: 'T', url: SAFE_URL } }))).toBeNull()
  })

  it('rejects blank or over-long entry text', () => {
    expect(parseReply(sourcesFence([{ title: '', url: SAFE_URL }]))).toBeNull()
    expect(parseReply(sourcesFence([{ title: '   ', url: SAFE_URL }]))).toBeNull()
    expect(parseReply(sourcesFence([{ title: 'a'.repeat(321), url: SAFE_URL }]))).toBeNull()
    expect(parseReply(sourcesFence([{ title: 'T', url: SAFE_URL, excerpt: '   ' }]))).toBeNull()
    expect(parseReply(sourcesFence([{ title: 'T', url: SAFE_URL, excerpt: 'x'.repeat(321) }]))).toBeNull()
    expect(parseReply(sourcesFence([{ url: SAFE_URL }]))).toBeNull()
    expect(parseReply(sourcesFence([{ title: 42, url: SAFE_URL }]))).toBeNull()
  })

  it('rejects unsafe or malformed URLs wherever they appear', () => {
    const unsafe = [
      'http://example.com/page',          // not HTTPS
      'javascript:alert(1)',              // not a fetchable web URL
      'data:text/html;base64,PHNjcmlwdD4=',
      'ftp://example.com/file',
      '/relative/path',                   // not absolute
      'example.com/no-scheme',
      'https://user:pass@example.com/',   // credentials
      'https://user@example.com/',
      'https://localhost:3000/',          // loopback
      'https://sub.localhost/',
      'https://localhost./',
      'https://[::ffff:127.0.0.1]/',
      'https:example.com',
      'https://127.0.0.1/',
      'https://127.1.2.3/',
      'https://2130706433/',              // decimal form of 127.0.0.1
      'https://[::1]/',
      'https://0.0.0.0/',
      `https://example.com/${'a'.repeat(2049)}`, // over the URL cap
      '',
      '   ',
    ]
    for (const url of unsafe) {
      expect(isSafeSourceUrl(url)).toBe(false)
      expect(parseReply(sourcesFence([{ title: 'T', url }]))).toBeNull()
    }
  })

  it('accepts absolute HTTPS URLs with ports, paths and queries', () => {
    const url = 'https://superwhisper.com:8443/pricing?plan=pro#compare'
    expect(isSafeSourceUrl(url)).toBe(true)
    const parsed = parseReply(sourcesFence([{ title: 'Plans', url }]))
    expect(parsed?.kind).toBe('sources')
  })
})

describe('Sources', () => {
  const entries: SourceEntry[] = [
    { title: 'Handy README', url: 'https://github.com/cjpais/Handy', excerpt: 'A free, open source speech-to-text application.' },
    { title: 'VoiceInk pricing', url: 'https://tryvoiceink.com/pricing' },
  ]

  it('shows each title linked to its destination with the hostname visible', () => {
    render(<Sources sources={entries} />)
    const handy = screen.getByRole('link', { name: 'Handy README' })
    expect(handy).toHaveAttribute('href', 'https://github.com/cjpais/Handy')
    expect(screen.getByText('github.com')).toBeInTheDocument()
    const pricing = screen.getByRole('link', { name: 'VoiceInk pricing' })
    expect(screen.getByText('tryvoiceink.com')).toBeInTheDocument()
    expect(pricing).toHaveAttribute('href', 'https://tryvoiceink.com/pricing')
  })

  it('shows the hostname of a deep destination, not a guessed one', () => {
    render(<Sources sources={[{ title: 'Spec', url: 'https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API' }]} />)
    expect(screen.getByText('developer.mozilla.org')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Spec' })).toHaveAttribute('href', 'https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API')
  })

  it('opens links in a new tab without leaking the referrer', () => {
    render(<Sources sources={entries} />)
    for (const link of screen.getAllByRole('link')) {
      expect(link).toHaveAttribute('target', '_blank')
      expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    }
  })

  it('shows the excerpt when the agent supplied one and nothing when it did not', () => {
    render(<Sources sources={entries} />)
    expect(screen.getByText('A free, open source speech-to-text application.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'VoiceInk pricing' }).closest('details')?.querySelector('blockquote')).toBeNull()
    // The second entry has no excerpt: exactly one blockquote is rendered.
    expect(document.querySelectorAll('blockquote')).toHaveLength(1)
  })

  it('opens an external URL only on explicit link activation', () => {
    const fetchSpy = spyOn(globalThis, 'fetch')
    const openSpy = spyOn(window, 'open').mockReturnValue(null)
    const { container } = render(<Sources sources={entries} />)
    fireEvent.click(container.querySelector('summary')!)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(openSpy).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('link', { name: 'Handy README' }))
    expect(openSpy).toHaveBeenCalledWith(SAFE_URL, '_blank', 'noopener,noreferrer')
    // No favicon, image or embedded preview of any kind.
    expect(container.querySelector('img, iframe, link, source')).toBeNull()
    fetchSpy.mockRestore()
    openSpy.mockRestore()
  })

  it('renders an unsafe URL as inert text, never a link', () => {
    render(<Sources sources={[{ title: 'Local admin', url: 'http://localhost:3000/admin' }]} />)
    expect(screen.getByText('Local admin')).toBeInTheDocument()
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.queryByText('localhost')).toBeNull()
  })

  it('renders every entry once, in order', () => {
    const many: SourceEntry[] = Array.from({ length: 12 }, (_, i) => ({ title: `Source ${i}`, url: `https://example${i}.com/` }))
    render(<Sources sources={many} />)
    const links = screen.getAllByRole('link')
    expect(links).toHaveLength(12)
    expect(links.map((link) => link.textContent)).toEqual(many.map((entry) => entry.title))
  })
})
