import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createRef } from 'react'
import type { RefObject } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'

// Whether the OS drops background sockets (iOS/Android) decides if a resume
// must reconnect. Toggled per test; defaults to the mobile behaviour.
let suspendsSockets = true
mock.module('@/hooks/use-platform', () => ({
  backgroundSuspendsSockets: () => suspendsSockets,
}))

import { useSessionBootstrap } from '@/components/AgentChatView/useSessionBootstrap'
import type { UseSessionBootstrapArgs } from '@/components/AgentChatView/useSessionBootstrap'
import type { InputComposerHandle } from '@/components/InputComposer'
import { composerRef } from '@/__tests__/helpers/chatview/composer-handle'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { _resetKeyboardForTests } from '@/lib/keyboard/dispatcher'
import { installVimModeBindings } from '@/lib/keyboard/vim-bindings'
import { requestComposerInsert } from '@/lib/composer/composer-insert'
import { composerDrafts } from '@/lib/composer-drafts'
import { noteShellResume, watchShellResume } from '@/lib/shell-resume'
import { useAgentStore } from '@/stores/useAgentStore'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'
import { useUIStore } from '@/stores/useUIStore'
import { createDefaultAgentStream } from '@/stores/useAgentStore/defaults'
import { runOf, isRunLive } from '@/stores/useAgentStore/run-state'
import { linkOf, isLinkOpen } from '@/stores/useAgentStore/link-state'
import { revertedAt } from '@/stores/useAgentStore/revert-state'

/** The load of a session that just came on screen waits for its first paint. */
const FIRST_PAINT_HOLD = { holdUntil: expect.any(Promise) }

function Harness({
  loadSession,
  connectStream,
  catchUpLiveTurn = mock(async () => 'reload' as const),
  sessionId = 'session-1',
  workspace = '/repo/app',
  navigate = mock(() => {}),
  beginResolvedSession = mock(() => {}),
  inputRef,
  isMobile = true,
  onResult,
  loadAgentStatus = mock(async () => {}),
}: {
  loadSession: (sessionId: string, workspace?: string | null) => Promise<void>
  connectStream: (options?: { holdUntil?: Promise<unknown> }) => AbortController
  catchUpLiveTurn?: UseSessionBootstrapArgs['catchUpLiveTurn']
  /** ``null`` is a new-session draft (no session yet). */
  sessionId?: string | null
  workspace?: string
  navigate?: (...args: unknown[]) => unknown
  isMobile?: boolean
  beginResolvedSession?: UseSessionBootstrapArgs['beginResolvedSession']
  inputRef?: RefObject<InputComposerHandle | null>
  onResult?: (result: ReturnType<typeof useSessionBootstrap>) => void
  loadAgentStatus?: UseSessionBootstrapArgs['loadAgentStatus']
}) {
  const result = useSessionBootstrap({
    sessionId: sessionId ?? undefined,
    workspace,
    agentWorkspace: workspace,
    hasWorkspace: true,
    isSessionLoading: false,
    isMobile,
    paletteOpen: false,
    sessionTitle: null,
    isAgentWorking: true,
    inputRef: inputRef ?? createRef<InputComposerHandle>(),
    navigate: navigate as never,
    connectStream,
    loadAgentStatus,
    loadSession,
    catchUpLiveTurn,
    beginResolvedSession,
    consumeResolvedSessionReady: mock(() => false),
  })
  onResult?.(result)
  return null
}

beforeEach(() => {
  suspendsSockets = true
  useAgentStore.setState({
    sessionId: 'session-1',
    _workspace: null,
    streamLink: linkOf(true),
    sessionRun: runOf(true),
    _abortController: null,
  })
  useDisplayPrefsStore.setState({ vimMode: false })
})

afterEach(() => {
  cleanup()
  _resetKeyboardForTests()
  useDisplayPrefsStore.setState({ vimMode: false })
})

describe('useSessionBootstrap type-to-focus', () => {
  const composer = (insertText: (text: string) => void) => composerRef({ insertText })
  const type = (target: EventTarget, key: string) => {
    act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
  }

  it('sends a letter typed outside any field to the composer', () => {
    const insertText = mock((_text: unknown) => {})
    render(<Harness isMobile={false} loadSession={mock(async () => {})} connectStream={() => new AbortController()} inputRef={composer(insertText)} />)
    type(document.body, 'h')
    expect(insertText).toHaveBeenCalledWith('h')
  })

  it('keeps letters typed in a dialog out of the composer behind it', () => {
    const insertText = mock((_text: unknown) => {})
    render(
      <>
        <Harness isMobile={false} loadSession={mock(async () => {})} connectStream={() => new AbortController()} inputRef={composer(insertText)} />
        <Dialog open onOpenChange={() => {}}>
          <DialogContent><DialogTitle>Delete session?</DialogTitle><button type="button">Cancel</button></DialogContent>
        </Dialog>
      </>,
    )
    type(screen.getByRole('button', { name: 'Cancel' }), 'h')
    expect(insertText).not.toHaveBeenCalled()
  })

  it('leaves every printable key outside a field without a draft while Vim mode is on', () => {
    useDisplayPrefsStore.setState({ vimMode: true })
    const insertText = mock((_text: unknown) => {})
    const focus = mock(() => {})
    render(<Harness isMobile={false} loadSession={mock(async () => {})} connectStream={() => new AbortController()} inputRef={composerRef({ insertText, focus })} />)
    const area = document.createElement('div')
    area.setAttribute('data-focus-region', 'transcript')
    document.body.appendChild(area)
    try {
      for (const key of ['h', 'j', 'k', 'r', 'x', 'G', '7', '?', ' ']) type(area, key)
    } finally {
      area.remove()
    }
    expect(insertText).not.toHaveBeenCalled()
    expect(focus).not.toHaveBeenCalled()
  })

  it('puts focus in the composer when i is pressed in Vim mode', () => {
    useDisplayPrefsStore.setState({ vimMode: true })
    const focus = mock(() => {})
    render(<Harness isMobile={false} loadSession={mock(async () => {})} connectStream={() => new AbortController()} inputRef={composerRef({ focus })} />)
    const dispose = installVimModeBindings()
    const area = document.createElement('div')
    area.setAttribute('data-focus-region', 'transcript')
    document.body.appendChild(area)
    try {
      type(area, 'i')
    } finally {
      dispose()
      area.remove()
    }
    expect(focus).toHaveBeenCalledTimes(1)
  })
})

describe('useSessionBootstrap opening a session', () => {
  it('attaches the live feed beside the history read, holding its frames for it', async () => {
    let finish!: () => void
    const load = new Promise<void>((resolve) => { finish = resolve })
    const loadSession = mock(() => load)
    const holds: Array<Promise<unknown> | undefined> = []
    const connectStream = (options?: { holdUntil?: Promise<unknown> }) => {
      holds.push(options?.holdUntil)
      return new AbortController()
    }
    useAgentStore.setState({ streamLink: linkOf(false), sessionRun: runOf(false) })
    render(<Harness loadSession={loadSession} connectStream={connectStream} />)

    // Both start before the history lands; the feed waits on that very load.
    await waitFor(() => expect(holds).toHaveLength(1))
    expect(loadSession).toHaveBeenCalledTimes(1)
    expect(holds[0]).toBe(load)
    await act(async () => { finish() })
  })

  it('holds the transcript of a session that just came on screen until it has painted once', async () => {
    const loadSession = mock(async (..._args: unknown[]) => {})
    useAgentStore.setState({ streamLink: linkOf(false), sessionRun: runOf(false) })
    render(<Harness loadSession={loadSession} connectStream={() => new AbortController()} />)

    await waitFor(() => expect(loadSession).toHaveBeenCalledTimes(1))
    const options = loadSession.mock.calls[0]?.[2] as { holdUntil?: Promise<unknown> } | undefined
    expect(options?.holdUntil).toBeInstanceOf(Promise)
    // A frame comes, or the wait gives up: it never holds the load for good.
    await options?.holdUntil
  })

  it('does not hold a switch to another session: the session is already on screen', async () => {
    const loadSession = mock(async (..._args: unknown[]) => {})
    const connectStream = () => new AbortController()
    useAgentStore.setState({ streamLink: linkOf(false), sessionRun: runOf(false) })
    const view = render(<Harness loadSession={loadSession} connectStream={connectStream} />)
    await waitFor(() => expect(loadSession).toHaveBeenCalledTimes(1))

    loadSession.mockClear()
    view.rerender(<Harness sessionId="session-2" loadSession={loadSession} connectStream={connectStream} />)
    await waitFor(() => expect(loadSession).toHaveBeenCalledTimes(1))
    expect(loadSession.mock.calls[0]).toEqual(['session-2', '/repo/app'])
  })
})

describe('useSessionBootstrap foreground resume', () => {
  it('resumes the new chat while the previous chat is still catching up', async () => {
    suspendsSockets = true
    const loadSession = mock(async () => {})
    const connectStream = mock(() => new AbortController())
    let finish!: () => void
    const pending = new Promise<void>((resolve) => { finish = resolve })
    const catchUpLiveTurn = mock(async (id: unknown) => {
      if (id === 'session-1') await pending
      return 'reload' as const
    })
    const props = { loadSession, connectStream, catchUpLiveTurn }
    const view = render(<Harness {...props} />)
    useAgentStore.setState({ _workspace: '/repo/app' })
    await act(async () => { window.dispatchEvent(new Event('pageshow')) })
    expect(catchUpLiveTurn).toHaveBeenCalledTimes(1)
    useAgentStore.setState({ sessionId: 'session-2' })
    view.rerender(<Harness {...props} sessionId="session-2" />)
    loadSession.mockClear()
    await act(async () => { window.dispatchEvent(new Event('pageshow')) })
    await act(async () => { finish() })
    expect(catchUpLiveTurn).toHaveBeenCalledWith('session-2', '/repo/app')
    expect(loadSession).toHaveBeenCalledTimes(1)
    expect(loadSession).toHaveBeenCalledWith('session-2', '/repo/app')
  })

  it('waits for the phone shell to answer before catching up', async () => {
    suspendsSockets = true
    const catchUpLiveTurn = mock(async () => 'attach' as const)
    const connectStream = mock(() => new AbortController())
    render(<Harness loadSession={mock(async () => {})} connectStream={connectStream} catchUpLiveTurn={catchUpLiveTurn} />)
    await waitFor(() => expect(connectStream).toHaveBeenCalledTimes(1))
    useAgentStore.setState({ _workspace: '/repo/app' })

    const stopWatch = watchShellResume()
    try {
      let answer!: () => void
      noteShellResume(new Promise<void>((resolve) => { answer = resolve }))
      window.dispatchEvent(new Event('pageshow'))
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
      expect(catchUpLiveTurn).not.toHaveBeenCalled()

      await act(async () => { answer() })
      await waitFor(() => expect(catchUpLiveTurn).toHaveBeenCalledWith('session-1', '/repo/app'))
    } finally {
      stopWatch()
    }
  })

  it('reconciles history and replaces a stale connected stream after pageshow on mobile', async () => {
    suspendsSockets = true
    const loadSession = mock(async () => {
      useAgentStore.setState({ sessionRun: runOf(true) })
    })
    const connectStream = mock(() => new AbortController())
    render(<Harness loadSession={loadSession} connectStream={connectStream} />)

    await waitFor(() => expect(loadSession).toHaveBeenCalledWith('session-1', '/repo/app', FIRST_PAINT_HOLD))
    expect(connectStream).toHaveBeenCalledTimes(1)

    loadSession.mockClear()
    connectStream.mockClear()
    useAgentStore.setState({ _workspace: '/repo/app' })

    window.dispatchEvent(new Event('pageshow'))

    await waitFor(() => expect(loadSession).toHaveBeenCalledWith('session-1', '/repo/app'))
    expect(connectStream).toHaveBeenCalledTimes(1)
  })

  it('reattaches without the full page when the rows since the last sync are enough', async () => {
    suspendsSockets = true
    const loadSession = mock(async () => {})
    const connectStream = mock(() => new AbortController())
    const catchUpLiveTurn = mock(async () => 'attach' as const)
    render(<Harness loadSession={loadSession} connectStream={connectStream} catchUpLiveTurn={catchUpLiveTurn} />)
    await waitFor(() => expect(connectStream).toHaveBeenCalledTimes(1))

    loadSession.mockClear()
    connectStream.mockClear()
    const stale = new AbortController()
    useAgentStore.setState({ _workspace: '/repo/app', _abortController: stale })

    window.dispatchEvent(new Event('pageshow'))

    await waitFor(() => expect(connectStream).toHaveBeenCalledTimes(1))
    expect(catchUpLiveTurn).toHaveBeenCalledWith('session-1', '/repo/app')
    expect(loadSession).not.toHaveBeenCalled()
    expect(stale.signal.aborted).toBe(true)
  })

  it('opens nothing when the user left the session during the catch-up', async () => {
    suspendsSockets = true
    const loadSession = mock(async () => {})
    const connectStream = mock(() => new AbortController())
    const catchUpLiveTurn = mock(async () => 'stale' as const)
    render(<Harness loadSession={loadSession} connectStream={connectStream} catchUpLiveTurn={catchUpLiveTurn} />)
    await waitFor(() => expect(connectStream).toHaveBeenCalledTimes(1))

    loadSession.mockClear()
    connectStream.mockClear()
    useAgentStore.setState({ _workspace: '/repo/app' })

    window.dispatchEvent(new Event('pageshow'))

    await waitFor(() => expect(catchUpLiveTurn).toHaveBeenCalledTimes(1))
    await act(async () => {})
    expect(loadSession).not.toHaveBeenCalled()
    expect(connectStream).not.toHaveBeenCalled()
  })

  it('does NOT abort or replace a live connected stream on visibilitychange on desktop', async () => {
    suspendsSockets = false
    const loadSession = mock(async () => {})
    const connectStream = mock(() => new AbortController())
    render(<Harness loadSession={loadSession} connectStream={connectStream} />)

    await waitFor(() => expect(loadSession).toHaveBeenCalledWith('session-1', '/repo/app', FIRST_PAINT_HOLD))
    expect(connectStream).toHaveBeenCalledTimes(1)

    loadSession.mockClear()
    connectStream.mockClear()

    useAgentStore.setState({
      sessionId: 'session-1',
      _workspace: null,
      streamLink: linkOf(true),
      sessionRun: runOf(true),
    })

    // Simulate returning to the app on desktop
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))

    expect(loadSession).not.toHaveBeenCalled()
    expect(connectStream).not.toHaveBeenCalled()
  })
})

describe('useSessionBootstrap session switch', () => {
  it('drops the previous session live stream when the route switches sessions', async () => {
    useAgentStore.setState({
      sessionId: 'session-1',
      sessionTitle: 'Session one',
      leadName: 'lead',
      agentNames: ['lead'],
      agentStreams: {
        lead: {
          ...createDefaultAgentStream(),
          status: 'working',
          currentText: 'streaming in session one',
          currentBlocks: [{ id: 'b1', type: 'text', content: 'streaming in session one' }],
        },
      },
    })

    // Session history for the target session has not resolved yet — the UI must
    // already be free of session-1's live turn at this point.
    const loadSession = mock(async () => {})
    const connectStream = mock(() => new AbortController())
    render(
      <Harness
        sessionId="session-2"
        loadSession={loadSession}
        connectStream={connectStream}
        beginResolvedSession={useAgentStore.getState().beginResolvedSession}
      />,
    )

    await waitFor(() => expect(loadSession).toHaveBeenCalledWith('session-2', '/repo/app', FIRST_PAINT_HOLD))
    const state = useAgentStore.getState()
    expect(state.sessionId).toBe('session-2')
    expect(isRunLive(state.sessionRun)).toBe(false)
    expect(state.sessionTitle).toBeNull()
    expect(state.agentStreams.lead.currentBlocks).toHaveLength(0)
    expect(state.agentStreams.lead.currentText).toBe('')
    expect(state.agentStreams.lead.status).toBe('idle')
  })

  it('asks for the agent status of the session it switches to', async () => {
    // The store still holds session-1 here. Sending that id with this
    // workspace once started session-1 in the wrong workspace on the server.
    const loadAgentStatus = mock(async () => {})
    render(
      <Harness
        sessionId="session-2"
        loadSession={mock(async () => {})}
        connectStream={mock(() => new AbortController())}
        beginResolvedSession={useAgentStore.getState().beginResolvedSession}
        loadAgentStatus={loadAgentStatus}
      />,
    )
    await waitFor(() => expect(loadAgentStatus).toHaveBeenCalledWith('/repo/app', undefined, 'session-2'))
  })
})

describe('useSessionBootstrap undo draft-restore', () => {
  // Regression: the reverted-message preview is a *display* list where every entry
  // (including a reverted `compaction` block) is normalized to
  // `role: 'user'` for RevertNotice's rendering — so `.find(m => m.role ===
  // 'user')` always matches the first entry regardless of its real type. If
  // an undo boundary lands right before a compaction, that first entry is
  // the "Earlier messages summarized" placeholder, and the composer must not be
  // pre-filled with it instead of the human's actual undone text.
  it('skips a leading reverted compaction block and restores the real undone user text', async () => {
    const setValueMock = mock(() => {})
    const setFilesMock = mock(() => {})
    const inputRef = composerRef({ setValue: setValueMock, setFiles: setFilesMock })

    const loadSession = mock(async () => {
      useAgentStore.setState({
        leadName: 'lead',
        agentStreams: { lead: createDefaultAgentStream() },
        revertState: revertedAt(null, false, {
          lead: [
            { id: 'c1', type: 'compaction', content: 'ignored body' },
            { id: 'u2', type: 'user', content: 'the real undone message' },
          ],
        }),
      })
    })
    const connectStream = mock(() => new AbortController())

    // Use a session id distinct from the `beforeEach` seed so the bootstrap
    // effect takes the "switching sessions" branch (which awaits
    // `loadSession` before restoring the draft) instead of bailing out early
    // because the store already thinks it is connected to this session.
    render(
      <Harness
        sessionId="session-2"
        loadSession={loadSession}
        connectStream={connectStream}
        inputRef={inputRef}
        beginResolvedSession={useAgentStore.getState().beginResolvedSession}
      />,
    )

    await waitFor(() => expect(loadSession).toHaveBeenCalledWith('session-2', '/repo/app', FIRST_PAINT_HOLD))
    await waitFor(() => expect(setValueMock).toHaveBeenCalledWith('the real undone message'))

    expect(setValueMock).toHaveBeenCalledWith('the real undone message')
    expect(setValueMock).not.toHaveBeenCalledWith('Earlier messages summarized')
  })
})

describe('useSessionBootstrap remount on screen switch', () => {
  it('appends terminal text to the draft as its own paragraph and focuses the composer', () => {
    const appendValue = mock((..._args: unknown[]) => {})
    const setValue = mock((..._args: unknown[]) => {})
    const focus = mock(() => {})
    render(
      <Harness
        loadSession={mock(async () => {})}
        connectStream={mock(() => new AbortController())}
        inputRef={composerRef({ appendValue, setValue, focus })}
      />,
    )
    const setValueCallsBefore = setValue.mock.calls.length
    act(() => requestComposerInsert('Terminal output:\n```text\nboom\n```'))
    expect(appendValue).toHaveBeenCalledWith('Terminal output:\n```text\nboom\n```', { paragraph: true })
    // Never replaces what the user was typing.
    expect(setValue.mock.calls.length).toBe(setValueCallsBefore)
    expect(focus).toHaveBeenCalled()
  })

  it('stops listening for composer inserts once unmounted', () => {
    const appendValue = mock((..._args: unknown[]) => {})
    const view = render(
      <Harness
        loadSession={mock(async () => {})}
        connectStream={mock(() => new AbortController())}
        inputRef={composerRef({ appendValue })}
      />,
    )
    view.unmount()
    requestComposerInsert('late')
    expect(appendValue).not.toHaveBeenCalled()
  })

  it('adds a file line comment to the composer as a real mention', async () => {
    const appendValue = mock((..._args: unknown[]) => {})
    const inputRef = composerRef({ appendValue })
    let result: ReturnType<typeof useSessionBootstrap> | null = null
    render(
      <Harness
        loadSession={mock(async () => {})}
        connectStream={mock(() => new AbortController())}
        inputRef={inputRef}
        onResult={(r) => { result = r }}
      />,
    )
    result!.handleAddFileComment('src/a.ts', 3, 5)
    expect(appendValue).toHaveBeenCalledWith('@src/a.ts#L3-L5 ', { mentions: ['src/a.ts#L3-L5'] })
  })

  it('loads history and connects stream when mounting for an already-active session', async () => {
    useAgentStore.setState({
      sessionId: 'session-1',
      _workspace: null,
      streamLink: linkOf(true),
      sessionRun: runOf(true),
      _abortController: null,
    })

    const loadSession = mock(async () => {})
    const connectStream = mock(() => new AbortController())

    render(
      <Harness
        sessionId="session-1"
        loadSession={loadSession}
        connectStream={connectStream}
      />,
    )

    await waitFor(() => expect(loadSession).toHaveBeenCalledWith('session-1', '/repo/app', FIRST_PAINT_HOLD))
    expect(connectStream).toHaveBeenCalledTimes(1)
  })

  it('does not abort or clobber an active stream connected externally', async () => {
    const externalController = new AbortController()
    useAgentStore.setState({
      sessionId: 'session-1',
      _workspace: '/repo/app',
      streamLink: linkOf(true),
      sessionRun: runOf(true),
      _abortController: externalController,
    })

    const loadSession = mock(async () => {})
    const connectStream = mock(() => new AbortController())

    render(
      <Harness
        sessionId="session-1"
        loadSession={loadSession}
        connectStream={connectStream}
      />,
    )

    expect(loadSession).not.toHaveBeenCalled()
    expect(connectStream).not.toHaveBeenCalled()
    expect(externalController.signal.aborted).toBe(false)
  })

  it('adopts active store._abortController across renders even if previous controller was aborted', async () => {
    const deadController = new AbortController()
    deadController.abort()
    const liveController = new AbortController()

    useAgentStore.setState({
      sessionId: 'session-1',
      _workspace: '/repo/app',
      streamLink: linkOf(true),
      sessionRun: runOf(true),
      _abortController: liveController,
    })

    const loadSession = mock(async () => {})
    const connectStream = mock(() => new AbortController())

    const { rerender } = render(
      <Harness
        sessionId="session-1"
        loadSession={loadSession}
        connectStream={connectStream}
      />,
    )

    expect(loadSession).not.toHaveBeenCalled()
    expect(connectStream).not.toHaveBeenCalled()
    expect(liveController.signal.aborted).toBe(false)

    rerender(
      <Harness
        sessionId="session-1"
        loadSession={loadSession}
        connectStream={connectStream}
      />,
    )

    expect(loadSession).not.toHaveBeenCalled()
    expect(connectStream).not.toHaveBeenCalled()
    expect(liveController.signal.aborted).toBe(false)
  })
})

describe('useSessionBootstrap live connection', () => {
  it('leaves the live connection to the store: unmounting drops the one the store holds', async () => {
    // The hook keeps no controller of its own. The store replaced the one it
    // opened (a send, an answer), and unmounting must still close the live one.
    const opened = new AbortController()
    const replacement = new AbortController()
    const connectStream = mock(() => opened)
    const view = render(<Harness loadSession={mock(async () => {})} connectStream={connectStream} />)
    await waitFor(() => expect(connectStream).toHaveBeenCalledTimes(1))
    useAgentStore.setState({ _abortController: replacement, streamLink: linkOf(true) })

    view.unmount()

    expect(replacement.signal.aborted).toBe(true)
    expect(isLinkOpen(useAgentStore.getState().streamLink)).toBe(false)
    expect(useAgentStore.getState()._abortController).toBeNull()
  })

  it('keeps no controller of its own', async () => {
    const source = readFileSync(fileURLToPath(new URL('../../../components/AgentChatView/useSessionBootstrap.ts', import.meta.url)), 'utf8')
    expect(source).not.toContain('abortRef')
  })
})

describe('useSessionBootstrap new-session draft', () => {
  const resolveCalls: unknown[] = []
  const originalFetch = globalThis.fetch

  const draftComposer = (setValue: (value: string) => void = () => {}) => composerRef({ setValue })

  beforeEach(() => {
    resolveCalls.length = 0
    globalThis.fetch = mock(async (input: unknown) => {
      resolveCalls.push(input)
      return new Response('{}')
    }) as unknown as typeof fetch
    localStorage.removeItem('oa.drafts.composer.v1')
  })
  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('opens a draft for the workspace without creating a session', () => {
    useAgentStore.setState({ sessionId: 'session-1', sessionRun: runOf(false), streamLink: linkOf(false) })
    const navigate = mock((..._args: unknown[]) => {})
    let result: ReturnType<typeof useSessionBootstrap> | null = null
    render(
      <Harness
        loadSession={mock(async () => {
          useAgentStore.setState({
            leadName: 'lead',
            agentNames: ['lead'],
            agentStreams: { lead: { ...createDefaultAgentStream(), blocks: [{ id: 'u1', type: 'user', content: 'hi' }] } },
          })
        })}
        connectStream={mock(() => new AbortController())}
        navigate={navigate}
        inputRef={draftComposer()}
        onResult={(r) => { result = r }}
      />,
    )
    act(() => { result!.handleNewSession() })
    expect(navigate).toHaveBeenCalledWith({ to: '/', search: { workspace: '/repo/app' }, replace: false })
    expect(useAgentStore.getState().sessionId).toBeNull()
    expect(useAgentStore.getState()._workspace).toBe('/repo/app')
    // No session is resolved or created up front.
    expect(resolveCalls.some((call) => String(call).includes('/sessions/resolve'))).toBe(false)
  })

  it('does nothing on an empty draft of the same workspace', () => {
    useAgentStore.setState({ sessionId: null, sessionRun: runOf(false) })
    const navigate = mock((..._args: unknown[]) => {})
    let result: ReturnType<typeof useSessionBootstrap> | null = null
    render(
      <Harness
        sessionId={null}
        loadSession={mock(async () => {})}
        connectStream={mock(() => new AbortController())}
        navigate={navigate}
        inputRef={draftComposer()}
        onResult={(r) => { result = r }}
      />,
    )
    act(() => { result!.handleNewSession() })
    expect(navigate).not.toHaveBeenCalled()
  })

  it('keeps unsent draft text per folder and hands it to the session the first message creates', () => {
    useAgentStore.setState({ sessionId: null, sessionRun: runOf(false) })
    const setValue = mock((..._args: unknown[]) => {})
    let result: ReturnType<typeof useSessionBootstrap> | null = null
    const { rerender } = render(
      <Harness
        sessionId={null}
        loadSession={mock(async () => {})}
        connectStream={mock(() => new AbortController())}
        inputRef={draftComposer(setValue)}
        onResult={(r) => { result = r }}
      />,
    )
    // Writes are debounced; a page hide flushes them.
    const stored = () => {
      window.dispatchEvent(new Event('pagehide'))
      return JSON.parse(localStorage.getItem('oa.drafts.composer.v1') ?? '[]') as Array<[string, { value: string }]>
    }
    act(() => { result!.handleDraftValueChange('half a thought') })
    expect(stored()).toContainEqual(['draft:/repo/app', { value: 'half a thought' }])

    // Another folder: the typed text comes along.
    rerender(
      <Harness
        sessionId={null}
        workspace="/repo/other"
        loadSession={mock(async () => {})}
        connectStream={mock(() => new AbortController())}
        inputRef={draftComposer(setValue)}
        onResult={(r) => { result = r }}
      />,
    )
    expect(stored()).toContainEqual(['draft:/repo/other', { value: 'half a thought' }])
    expect(stored().some(([key]) => key === 'draft:/repo/app')).toBe(false)

    // The first message creates the session: the draft moves to its id.
    act(() => { useAgentStore.setState({ sessionId: 'new-session' }) })
    expect(stored()).toContainEqual(['new-session', { value: 'half a thought' }])
    expect(stored().some(([key]) => key === 'draft:/repo/other')).toBe(false)
  })

  function prefillComposer() {
    const calls: string[] = []
    const inputRef = composerRef({
      focus: () => { calls.push('focus') },
      setValue: (value: string) => { calls.push(`set ${value}`) },
      appendValue: (text: string, options?: { paragraph?: boolean }) => { calls.push(`append ${text}${options?.paragraph ? ' ¶' : ''}`) },
    })
    return { calls, inputRef }
  }

  it('fills a link prompt into the draft that mounts for its folder, once and unsent', () => {
    useAgentStore.setState({ sessionId: null, sessionRun: runOf(false) })
    // Cold start: the link was read before the chat view mounted.
    useUIStore.getState().requestComposerPrefill('/repo/app', 'fix the build')
    const { calls, inputRef } = prefillComposer()
    const { rerender } = render(<Harness sessionId={null} loadSession={mock(async () => {})} connectStream={() => new AbortController()} inputRef={inputRef} />)

    // After the folder's saved text is restored, the prompt is added, never set over it.
    expect(calls).toEqual(['set ', 'append fix the build ¶', 'focus'])
    expect(useUIStore.getState().composerPrefill).toBeNull()
    rerender(<Harness sessionId={null} loadSession={mock(async () => {})} connectStream={() => new AbortController()} inputRef={inputRef} />)
    expect(calls.filter((c) => c.startsWith('append'))).toHaveLength(1)
  })

  it('fills a link prompt into a draft already on screen, and leaves other folders’ prompts waiting', () => {
    useAgentStore.setState({ sessionId: null, sessionRun: runOf(false) })
    const { calls, inputRef } = prefillComposer()
    render(<Harness sessionId={null} loadSession={mock(async () => {})} connectStream={() => new AbortController()} inputRef={inputRef} />)
    calls.length = 0

    act(() => useUIStore.getState().requestComposerPrefill('/repo/other', 'not here'))
    expect(calls).toEqual([])
    expect(useUIStore.getState().composerPrefill).toEqual({ workspace: '/repo/other', text: 'not here' })

    act(() => useUIStore.getState().requestComposerPrefill('/repo/app', 'run the tests'))
    expect(calls).toEqual(['append run the tests ¶', 'focus'])
    expect(useUIStore.getState().composerPrefill).toBeNull()
  })

  it('keeps a link prompt until the composer mounts (cold start: "Opening workspace…" first)', () => {
    useAgentStore.setState({ sessionId: null, sessionRun: runOf(false) })
    useUIStore.getState().requestComposerPrefill('/repo/app', 'list the files')
    const { calls, inputRef: mounted } = prefillComposer()
    const inputRef = createRef<InputComposerHandle>()
    let result: ReturnType<typeof useSessionBootstrap> | null = null
    render(<Harness sessionId={null} loadSession={mock(async () => {})} connectStream={() => new AbortController()} inputRef={inputRef} onResult={(r) => { result = r }} />)

    // No composer yet: the prompt waits instead of being used up.
    expect(useUIStore.getState().composerPrefill).toEqual({ workspace: '/repo/app', text: 'list the files' })

    inputRef.current = mounted.current
    act(() => result!.handleComposerMount())
    expect(calls).toEqual(['append list the files ¶', 'focus'])
    expect(useUIStore.getState().composerPrefill).toBeNull()
  })
})

describe('useSessionBootstrap draft in two windows', () => {
  const draftComposer = (setValue: (value: string) => void) => composerRef({ setValue })

  /** Another window on the same origin saved its composer drafts. */
  function otherWindowSaves(pairs: Array<[string, { value: string }]>) {
    const newValue = JSON.stringify(pairs)
    localStorage.setItem('oa.drafts.composer.v1', newValue)
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'oa.drafts.composer.v1', newValue })) })
  }

  const originalHasFocus = document.hasFocus.bind(document)
  afterEach(() => {
    document.hasFocus = originalHasFocus
    localStorage.removeItem('oa.drafts.composer.v1')
  })

  it('shows what the other window types while this one is in the background', () => {
    document.hasFocus = () => false
    const setValue = mock((_value: unknown) => {})
    render(<Harness isMobile={false} loadSession={mock(async () => {})} connectStream={() => new AbortController()} inputRef={draftComposer(setValue)} />)
    setValue.mockClear()

    otherWindowSaves([['session-1', { value: 'typed over there' }], ['session-2', { value: 'elsewhere' }]])

    expect(setValue.mock.calls).toEqual([['typed over there']])
  })

  it('leaves the composer alone in the window the user is typing in', () => {
    document.hasFocus = () => true
    const setValue = mock((_value: unknown) => {})
    render(<Harness isMobile={false} loadSession={mock(async () => {})} connectStream={() => new AbortController()} inputRef={draftComposer(setValue)} />)
    setValue.mockClear()

    otherWindowSaves([['session-1', { value: 'stale text' }]])

    expect(setValue).not.toHaveBeenCalled()
  })
})

describe('useSessionBootstrap draft keys', () => {
  afterEach(() => {
    localStorage.removeItem('oa.drafts.composer.v1')
  })

  it('writes a view’s draft under its own session, not the one the store still names', () => {
    // Opening a session mounts its chat view while the store still names the
    // session being left; the new composer reports an empty box first.
    composerDrafts.set('session-1', { value: 'half a thought' })
    let result: ReturnType<typeof useSessionBootstrap> | null = null
    render(<Harness sessionId="session-2" loadSession={mock(async () => {})} connectStream={() => new AbortController()} onResult={(r) => { result = r }} />)
    useAgentStore.setState({ sessionId: 'session-1' })

    act(() => { result!.handleDraftValueChange('') })

    expect(composerDrafts.get('session-1')).toEqual({ value: 'half a thought' })
    composerDrafts.delete('session-1')
  })
})

describe('useSessionBootstrap queued message back in the composer', () => {
  it('adds it after what is typed, with its files and mentions, replacing nothing', () => {
    const appendValue = mock((_text: unknown, _options?: unknown) => {})
    const setValue = mock((_text: unknown) => {})
    const addFiles = mock((_files: unknown) => {})
    render(<Harness loadSession={mock(async () => {})} connectStream={() => new AbortController()} inputRef={composerRef({ appendValue, setValue, addFiles })} />)
    setValue.mockClear()
    const file = new File(['x'], 'a.txt')

    act(() => {
      window.dispatchEvent(new CustomEvent('queue:restore-draft', { detail: { content: 'Then run lint', files: [file], mentions: ['src/a.ts'] } }))
    })

    expect(appendValue.mock.calls).toEqual([['Then run lint', { paragraph: true, mentions: ['src/a.ts'] }]])
    expect(addFiles.mock.calls).toEqual([[[file]]])
    expect(setValue).not.toHaveBeenCalled()
  })
})
