/**
 * A failed send from a new-session draft: the send remounts the composer
 * (the draft screen hands the chat over), so the message waits in
 * heldMessages and goes back into the draft's own composer once it is on
 * screen — never into another session's box.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'

const haptic = mock((..._args: unknown[]) => {})
mock.module('@/lib/haptics', () => ({ haptic, outcomeHapticFeedback: mock(() => {}) }))

import { useAgentStore } from '@/stores/useAgentStore'
import { runOf } from '@/stores/useAgentStore/run-state'
import {
  deliverFromComposer,
  holdFailedDraftSend,
  subscribeFailedDraftSends,
  takeFailedDraftSend,
  useRestoreFailedDraftSend,
} from '@/components/AgentChatView/heldMessages'
import { composerHandle } from '@/__tests__/helpers/chatview/composer-handle'

const INITIAL_AGENT_STATE = useAgentStore.getState()
const REAL_FETCH = globalThis.fetch

/** A composer handle that records what comes back into it. */
function recordingComposer() {
  const appended: Array<{ text: string; paragraph?: boolean; mentions?: readonly string[] }> = []
  const added: File[] = []
  let restores = 0
  const handle = composerHandle({
    appendValue: (text, options) => { appended.push({ text, paragraph: options?.paragraph, ...(options?.mentions ? { mentions: options.mentions } : {}) }) },
    addFiles: (files) => { added.push(...files) },
    restoreLastSubmission: () => { restores += 1 },
  })
  return { handle, appended, added, restores: () => restores }
}

beforeEach(() => {
  globalThis.fetch = mock(async () => new Response('{}', { status: 404 })) as unknown as typeof fetch
  useAgentStore.setState({
    sessionId: null,
    sessionRun: runOf(false),
    leadName: null,
    agentStreams: {},
  })
})

afterEach(() => {
  cleanup()
  globalThis.fetch = REAL_FETCH
  useAgentStore.setState(INITIAL_AGENT_STATE, true)
})

describe('useRestoreFailedDraftSend', () => {
  it('brings a failed draft send back in the composer on screen after the remount', async () => {
    useAgentStore.setState({ sendMessage: mock(async () => false) })
    // The handle captured when Send was pressed; the send remounts it.
    const stale = recordingComposer()
    const fresh = recordingComposer()
    const composerRef = { current: stale.handle }
    renderHook(() => useRestoreFailedDraftSend({ isDraft: true, workspace: '/repo', composerRef }))

    const file = new File(['x'], 'bug.png', { type: 'image/png' })
    await act(async () => {
      await deliverFromComposer('/repo', composerRef.current, { content: 'fix the login bug', files: [file], mentions: ['src/a.ts'] })
      composerRef.current = fresh.handle
    })

    await waitFor(() => expect(fresh.appended).toEqual([{ text: 'fix the login bug', paragraph: true, mentions: ['src/a.ts'] }]))
    expect(fresh.added).toEqual([file])
    // The stale handle is not written to: its component is gone.
    expect(stale.restores()).toBe(0)
    expect(stale.appended).toEqual([])
  })

  it('keeps the message out of the session the user moved to, and brings it back on the draft', async () => {
    useAgentStore.setState({ sendMessage: mock(async () => false) })
    const sessionComposer = recordingComposer()
    const draftComposer = recordingComposer()
    const composerRef = { current: sessionComposer.handle }
    const view = renderHook(
      (props: { isDraft: boolean; workspace: string; composerRef: { current: typeof sessionComposer.handle } }) =>
        useRestoreFailedDraftSend(props),
      { initialProps: { isDraft: false, workspace: '/repo', composerRef } },
    )

    await act(async () => {
      await deliverFromComposer('/repo', composerRef.current, { content: 'fix the login bug' })
    })
    // The failure landed while the user is in a session: nothing goes into
    // its composer, and the message is not lost.
    expect(sessionComposer.appended).toEqual([])
    expect(sessionComposer.restores()).toBe(0)

    // Back on the draft the message came from: it is the draft's composer
    // that takes it, after anything already typed there.
    composerRef.current = draftComposer.handle
    view.rerender({ isDraft: true, workspace: '/repo', composerRef })
    await waitFor(() => expect(draftComposer.appended).toEqual([{ text: 'fix the login bug', paragraph: true }]))
    expect(draftComposer.added).toEqual([])
  })

  it('does not bring it back in another folder\'s draft', async () => {
    useAgentStore.setState({ sendMessage: mock(async () => false) })
    const otherDraft = recordingComposer()
    const composerRef = { current: otherDraft.handle }
    const view = renderHook(
      (props: { workspace: string; composerRef: { current: typeof otherDraft.handle } }) =>
        useRestoreFailedDraftSend({ isDraft: true, ...props }),
      { initialProps: { workspace: '/other', composerRef } },
    )

    await act(async () => {
      await deliverFromComposer('/repo', composerRef.current, { content: 'fix the login bug' })
    })
    expect(otherDraft.appended).toEqual([])

    view.rerender({ workspace: '/repo', composerRef })
    await waitFor(() => expect(otherDraft.appended).toEqual([{ text: 'fix the login bug', paragraph: true }]))
  })
})

describe('failed draft sends wait for their folder', () => {
  it('holds the message with its files and mentions, and takes it once', async () => {
    useAgentStore.setState({ sendMessage: mock(async () => false) })
    const composer = recordingComposer()
    const file = new File(['x'], 'bug.png', { type: 'image/png' })

    await deliverFromComposer('/repo', composer.handle, { content: 'fix the login bug', files: [file], mentions: ['src/a.ts'] })

    expect(takeFailedDraftSend('/repo')).toEqual([{ content: 'fix the login bug', files: [file], mentions: ['src/a.ts'] }])
    expect(takeFailedDraftSend('/repo')).toEqual([])
    expect(composer.restores()).toBe(0)
  })

  // Two drafts whose sends both fail while the user is elsewhere keep both
  // messages, in the order they failed, instead of the second replacing the
  // first.
  it('holds two failed sends for one workspace and returns them in order', async () => {
    useAgentStore.setState({ sendMessage: mock(async () => false) })
    const composer = recordingComposer()
    const first = new File(['a'], 'a.txt', { type: 'text/plain' })
    const second = new File(['b'], 'b.txt', { type: 'text/plain' })

    await deliverFromComposer('/repo', composer.handle, { content: 'first', files: [first] })
    await deliverFromComposer('/repo', composer.handle, { content: 'second', files: [second] })

    expect(takeFailedDraftSend('/repo')).toEqual([{ content: 'first', files: [first] }, { content: 'second', files: [second] }])
    expect(takeFailedDraftSend('/repo')).toEqual([])
  })

  it('brings both held sends back in order', () => {
    const fresh = recordingComposer()
    const first = new File(['a'], 'a.txt', { type: 'text/plain' })
    const second = new File(['b'], 'b.txt', { type: 'text/plain' })
    holdFailedDraftSend('/repo', { content: 'first', files: [first] })
    holdFailedDraftSend('/repo', { content: 'second', files: [second] })
    const composerRef = { current: fresh.handle }

    renderHook(() => useRestoreFailedDraftSend({ isDraft: true, workspace: '/repo', composerRef }))

    return waitFor(() => {
      expect(fresh.appended).toEqual([{ text: 'first\n\nsecond', paragraph: true }])
      expect(fresh.added).toEqual([first, second])
    })
  })

  it('takes nothing from another folder, and hears about a hold', () => {
    const file = new File(['x'], 'bug.png', { type: 'image/png' })
    let heard = 0
    const unsubscribe = subscribeFailedDraftSends(() => { heard += 1 })
    holdFailedDraftSend('/repo', { content: 'fix the login bug', files: [file] })
    expect(takeFailedDraftSend('/other')).toEqual([])
    expect(heard).toBe(1)
    unsubscribe()
    holdFailedDraftSend('/repo', { content: 'again' })
    expect(heard).toBe(1)
  })
})
