import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

import { ToolCall } from '@/components/ToolCall'
import { OPEN_PREVIEW_EVENT, isPreviewTarget, previewTargetFromArgs } from '@/components/Preview/preview-events'

afterEach(cleanup)

const OPENED = "Opening http://localhost:5173/pricing in the user's Preview tab (served at http://127.0.0.1:52011/pricing)."

function header(title: string): HTMLElement | undefined {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-tool-label]')).find((node) => node.getAttribute('data-tool-label') === title)
}

describe('preview tool card', () => {
  it('names the page or the console it reads', () => {
    render(<ToolCall name="preview" args={JSON.stringify({ action: 'open', url: 'http://localhost:5173/pricing' })} />)
    expect(header('preview: localhost:5173/pricing')).toBeTruthy()
    cleanup()
    render(<ToolCall name="preview" args={JSON.stringify({ action: 'logs', level: 'error' })} />)
    expect(header('preview: Console errors')).toBeTruthy()
  })

  it('offers Open in Preview on a finished open, in words', () => {
    render(<ToolCall name="preview" args={JSON.stringify({ action: 'open', url: 'http://localhost:5173/pricing' })} done result={OPENED} />)
    expect(header('preview: localhost:5173/pricing')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open in Preview' })).toBeTruthy()
    // It has words, so no icon (design/redesign.md → Icons).
    expect(screen.getByRole('button', { name: 'Open in Preview' }).querySelector('svg')).toBeNull()
  })

  it('offers Open on a workspace page, which opens as a file', () => {
    const seen: unknown[] = []
    const listener = (event: Event) => seen.push((event as CustomEvent).detail)
    window.addEventListener(OPEN_PREVIEW_EVENT, listener)
    render(<ToolCall name="preview" args={JSON.stringify({ action: 'open', path: 'site/a.html' })} done result="Opening site/a.html (served at http://127.0.0.1:52011/site/a.html)." />)
    const button = screen.getByRole('button', { name: 'Open site/a.html' })
    expect(button.textContent).toBe('Open')
    fireEvent.click(button)
    window.removeEventListener(OPEN_PREVIEW_EVENT, listener)
    expect(seen).toEqual([{ kind: 'file', path: 'site/a.html' }])
  })

  it('names page actions and offers no Open button for them', () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ action: 'snapshot' }, 'Page snapshot'],
      [{ action: 'click', ref: 'e3' }, 'Click e3'],
      [{ action: 'fill', selector: '#email', value: 'x' }, 'Fill #email'],
      [{ action: 'press', key: 'Enter' }, 'Press Enter'],
      [{ action: 'navigate', to: '/pricing' }, 'Go to /pricing'],
      [{ action: 'wait', text: 'Saved', gone: true }, 'Wait for "Saved" to go'],
      [{ action: 'scroll', to: 'bottom' }, 'Scroll to bottom'],
    ]
    for (const [args, label] of cases) {
      render(<ToolCall name="preview" args={JSON.stringify(args)} done result="Clicked <button>. Page is now /." />)
      expect(header(`preview: ${label}`)).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Open in Preview' })).toBeNull()
      cleanup()
    }
  })

  it('offers Open in Preview once the page opened, and asks the shell for it', () => {
    const seen: unknown[] = []
    const listener = (event: Event) => seen.push((event as CustomEvent).detail)
    window.addEventListener(OPEN_PREVIEW_EVENT, listener)
    const args = JSON.stringify({ action: 'open', url: 'http://localhost:5173/pricing' })
    const { rerender } = render(<ToolCall name="preview" args={args} />)
    expect(screen.queryByRole('button', { name: 'Open in Preview' })).toBeNull()
    rerender(<ToolCall name="preview" args={args} done result="The preview tool needs a workspace." />)
    expect(screen.queryByRole('button', { name: 'Open in Preview' })).toBeNull()
    rerender(<ToolCall name="preview" args={args} done result={OPENED} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open in Preview' }))
    window.removeEventListener(OPEN_PREVIEW_EVENT, listener)
    expect(seen).toEqual([{ kind: 'url', url: 'http://localhost:5173/pricing' }])
  })
})

describe('preview tool targets', () => {
  it('reads open calls only', () => {
    expect(previewTargetFromArgs(JSON.stringify({ action: 'open', path: './designs/a.html' }))).toEqual({ kind: 'file', path: 'designs/a.html' })
    // The size is the agent's own: the human's tab keeps the one it has.
    expect(previewTargetFromArgs(JSON.stringify({ action: 'open', path: 'a.html', device: 'phone', orientation: 'landscape' }))).toEqual({ kind: 'file', path: 'a.html' })
    expect(previewTargetFromArgs(JSON.stringify({ action: 'logs', url: 'http://localhost:1' }))).toBeNull()
    expect(previewTargetFromArgs('{not json')).toBeNull()
    expect(isPreviewTarget({ kind: 'url', url: 'x' })).toBe(true)
    expect(isPreviewTarget({ kind: 'file' })).toBe(false)
  })
})
