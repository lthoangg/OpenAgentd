import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

import { ToolCall } from '@/components/ToolCall'
import { OPEN_PREVIEW_EVENT, isPreviewTarget, previewTargetFromArgs } from '@/components/Preview/preview-events'
import { selectFinishedPreviewCalls, usePreviewToolAutoOpen } from '@/components/AgentChatView/usePreviewToolAutoOpen'
import { useAgentStore } from '@/stores/useAgentStore'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'
import { KEEP_ALIVE_TTL_MS, previewListenerKey, usePreviewKeepAliveStore } from '@/stores/usePreviewKeepAliveStore'
import type { ContentBlock } from '@/api/types'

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
    expect(previewTargetFromArgs(JSON.stringify({ action: 'open', path: 'a.html', device: 'Phone' }))).toEqual({ kind: 'file', path: 'a.html', device: 'phone' })
    expect(previewTargetFromArgs(JSON.stringify({ action: 'open', url: 'http://localhost:5173', device: 'watch' }))).toEqual({ kind: 'url', url: 'http://localhost:5173' })
    expect(previewTargetFromArgs(JSON.stringify({ action: 'open', path: 'a.html', device: 'phone', orientation: 'Landscape' }))).toEqual({ kind: 'file', path: 'a.html', device: 'phone', orientation: 'landscape' })
    // No device, no orientation: the page fills the panel.
    expect(previewTargetFromArgs(JSON.stringify({ action: 'open', path: 'a.html', orientation: 'landscape' }))).toEqual({ kind: 'file', path: 'a.html' })
    expect(previewTargetFromArgs(JSON.stringify({ action: 'logs', url: 'http://localhost:1' }))).toBeNull()
    expect(previewTargetFromArgs('{not json')).toBeNull()
    expect(isPreviewTarget({ kind: 'url', url: 'x' })).toBe(true)
    expect(isPreviewTarget({ kind: 'file' })).toBe(false)
  })
})

function previewBlock(id: string, overrides: Partial<ContentBlock> = {}): ContentBlock {
  return {
    id,
    type: 'tool',
    content: '',
    toolName: 'preview',
    toolCallId: id,
    toolArgs: JSON.stringify({ action: 'open', url: 'http://localhost:5173/' }),
    toolDone: true,
    toolResult: OPENED,
    startedAt: Date.now(),
    ...overrides,
  }
}

function setBlocks(currentBlocks: ContentBlock[], blocks: ContentBlock[] = []) {
  const base = useAgentStore.getState().agentStreams.lead
  useAgentStore.setState({ agentStreams: { lead: { ...(base ?? {}), blocks, currentBlocks } as never } })
}

describe('usePreviewToolAutoOpen', () => {
  it('opens pages the agent opens live, once each, and skips history', () => {
    setBlocks([], [previewBlock('old')])
    const onOpen = mock(() => {})
    renderHook(() => usePreviewToolAutoOpen({ enabled: true, onOpen }))
    expect(onOpen).not.toHaveBeenCalled()

    act(() => setBlocks([previewBlock('running', { toolDone: false })], [previewBlock('old')]))
    expect(onOpen).not.toHaveBeenCalled()
    act(() => setBlocks([previewBlock('running')], [previewBlock('old')]))
    expect(onOpen).toHaveBeenCalledTimes(1)
    act(() => setBlocks([], [previewBlock('old'), previewBlock('running')]))
    expect(onOpen).toHaveBeenCalledTimes(1)

    act(() => setBlocks([previewBlock('failed', { toolResult: 'Only local servers can be previewed.' }), previewBlock('stale', { startedAt: undefined })]))
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('does nothing while disabled', () => {
    setBlocks([])
    const onOpen = mock(() => {})
    renderHook(() => usePreviewToolAutoOpen({ enabled: false, onOpen }))
    act(() => setBlocks([previewBlock('live')]))
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('leaves a page to its Open button when previews open on click (Settings → Session)', () => {
    useDisplayPrefsStore.setState({ previewOpen: 'click' })
    try {
      setBlocks([])
      const onOpen = mock(() => {})
      renderHook(() => usePreviewToolAutoOpen({ enabled: true, onOpen }))
      act(() => setBlocks([previewBlock('live')]))
      expect(onOpen).not.toHaveBeenCalled()
    } finally {
      useDisplayPrefsStore.setState({ previewOpen: 'panel' })
    }
  })

  it('selects finished preview calls only, not the former browser name', () => {
    const calls = selectFinishedPreviewCalls({
      agentStreams: { a: { currentBlocks: [previewBlock('x'), previewBlock('y', { toolDone: false }), previewBlock('z', { toolName: 'shell' }), previewBlock('old', { toolName: 'browser' })] } },
    })
    expect(calls.map((b) => b.id)).toEqual(['x'])
    expect(selectFinishedPreviewCalls({})).toEqual([])
  })
})

describe('usePreviewToolAutoOpen keep-alive', () => {
  const WS = '/Users/me/project'
  const KEY = previewListenerKey(WS, { kind: 'url', url: 'http://localhost:5173/' })
  const entry = () => usePreviewKeepAliveStore.getState().agent[KEY]

  beforeEach(() => {
    usePreviewKeepAliveStore.getState().reset()
    useAgentStore.setState({ _workspace: WS })
  })
  afterEach(() => {
    useDisplayPrefsStore.setState({ previewOpen: 'panel' })
    useAgentStore.setState({ _workspace: null })
    usePreviewKeepAliveStore.getState().reset()
  })

  it('registers a page the agent opened even when previews open on click', () => {
    useDisplayPrefsStore.setState({ previewOpen: 'click' })
    setBlocks([])
    const onOpen = mock(() => {})
    renderHook(() => usePreviewToolAutoOpen({ enabled: true, onOpen }))
    act(() => setBlocks([previewBlock('live')]))
    expect(onOpen).not.toHaveBeenCalled()
    expect(entry()).toMatchObject({ workspace: WS, target: { kind: 'url', url: 'http://localhost:5173/' } })
  })

  it('registers in panel mode too, and for a workspace passed in', () => {
    setBlocks([])
    const onOpen = mock(() => {})
    renderHook(() => usePreviewToolAutoOpen({ enabled: true, onOpen, workspace: '/other' }))
    act(() => setBlocks([previewBlock('live')]))
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(usePreviewKeepAliveStore.getState().agent[previewListenerKey('/other', { kind: 'url', url: 'http://localhost:5173/' })]).toBeTruthy()
    expect(entry()).toBeUndefined()
  })

  it('registers nothing for history, failed opens, a disabled view (phone), or no workspace', () => {
    setBlocks([], [previewBlock('old')])
    const { rerender } = renderHook(({ enabled }) => usePreviewToolAutoOpen({ enabled, onOpen: () => {} }), { initialProps: { enabled: true } })
    expect(entry()).toBeUndefined()
    act(() => setBlocks([previewBlock('failed', { toolResult: 'Only local servers can be previewed.' })]))
    expect(entry()).toBeUndefined()
    rerender({ enabled: false })
    act(() => setBlocks([previewBlock('phone')]))
    expect(entry()).toBeUndefined()
    rerender({ enabled: true })
    useAgentStore.setState({ _workspace: null })
    act(() => setBlocks([previewBlock('nowhere')]))
    expect(entry()).toBeUndefined()
  })

  it('refreshes the last-use time when later page actions finish', () => {
    usePreviewKeepAliveStore.getState().registerAgent(WS, { kind: 'url', url: 'http://localhost:5173/' }, Date.now() - KEEP_ALIVE_TTL_MS + 5000)
    setBlocks([])
    renderHook(() => usePreviewToolAutoOpen({ enabled: true, onOpen: () => {} }))
    const before = entry()?.lastAgentUseAt ?? 0
    act(() => setBlocks([previewBlock('click', { toolArgs: JSON.stringify({ action: 'click', ref: 'e3' }), toolResult: 'Clicked <button>.' })]))
    expect(entry()?.lastAgentUseAt).toBeGreaterThan(before)
    expect(Date.now() - (entry()?.lastAgentUseAt ?? 0)).toBeLessThan(1000)
  })
})
