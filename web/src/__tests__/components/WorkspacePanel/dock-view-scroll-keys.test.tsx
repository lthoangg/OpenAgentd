/**
 * Vim mode in the dock's other scrolling views (Plan, Result, Changes,
 * Commit, Command, Attachment, History): the real views take j and k as
 * three-line scroll on their own scroll container, and keep their keys
 * with Vim mode off.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import type { ReactNode, RefObject } from 'react'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { InfiniteData, UseInfiniteQueryResult, UseQueryResult } from '@tanstack/react-query'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

import { useSessionBootstrap } from '@/components/AgentChatView/useSessionBootstrap'
import type { InputComposerHandle } from '@/components/InputComposer'
import { composerRef } from '@/__tests__/helpers/chatview/composer-handle'
import { AttachmentTabView } from '@/components/WorkspacePanel/AttachmentTabView'
import { ChangesTabView } from '@/components/WorkspacePanel/ChangesTabView'
import { CommandTabView } from '@/components/WorkspacePanel/CommandTabView'
import { CommitTabView } from '@/components/WorkspacePanel/CommitTabView'
import { HistoryTabView } from '@/components/WorkspacePanel/HistoryTabView'
import { PlanTabView } from '@/components/WorkspacePanel/PlanTabView'
import { ResultTabView } from '@/components/WorkspacePanel/ResultTabView'
import { installVimModeBindings } from '@/lib/keyboard/vim-bindings'
import { queryKeys } from '@/queries/keys'
import { useAgentStore } from '@/stores/useAgentStore'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'
import { DEFAULT_WORKSPACE_STATE } from '@/stores/useGitPanelStore'
import type {
  CommandOutputResponse,
  GitCommit,
  SessionGoal,
  SessionPlan,
  WorkspaceChangesResponse,
  WorkspaceGitHistoryResponse,
} from '@/api/types'

const originalFetch = globalThis.fetch
let dispose: (() => void) | null = null

beforeEach(() => {
  globalThis.fetch = mock(async () => new Response(JSON.stringify({ goal: null, plan: null, items: [] }))) as unknown as typeof fetch
  useDisplayPrefsStore.setState({ vimMode: true })
  dispose = installVimModeBindings()
})

afterEach(() => {
  dispose?.()
  dispose = null
  useDisplayPrefsStore.setState({ vimMode: false })
  cleanup()
  globalThis.fetch = originalFetch
})

function layOut(el: HTMLElement, { line = 20, height = 1000, viewport = 200, top = 100 } = {}) {
  el.style.lineHeight = `${line}px`
  Object.defineProperty(el, 'scrollHeight', { value: height, configurable: true, writable: true })
  Object.defineProperty(el, 'clientHeight', { value: viewport, configurable: true, writable: true })
  el.scrollTop = top
}

function press(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  return act(() => {
    const event = new KeyboardEvent('keydown', { key, shiftKey: /^[A-Z]$/.test(key), bubbles: true, cancelable: true, ...init })
    target.dispatchEvent(event)
    return event
  })
}

async function expectScrolls(scroller: HTMLElement) {
  layOut(scroller)
  scroller.focus()
  await press(scroller, 'j')
  expect(scroller.scrollTop).toBe(160)
  await press(scroller, 'k')
  expect(scroller.scrollTop).toBe(100)
  await press(scroller, 'G')
  expect(scroller.scrollTop).toBe(800)
  await press(scroller, 'g')
  await press(scroller, 'g')
  expect(scroller.scrollTop).toBe(0)
}

const scroller = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-scroll-view]')!
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } })

function TypeToFocus({ inputRef }: { inputRef: RefObject<InputComposerHandle | null> }) {
  useSessionBootstrap({
    workspace: '/repo/app',
    agentWorkspace: '/repo/app',
    hasWorkspace: true,
    isSessionLoading: false,
    isMobile: false,
    paletteOpen: false,
    sessionTitle: null,
    isAgentWorking: false,
    inputRef,
    navigate: (() => {}) as never,
    connectStream: () => new AbortController(),
    loadAgentStatus: async () => {},
    loadSession: async () => {},
    catchUpLiveTurn: async () => 'reload',
    beginResolvedSession: () => {},
    consumeResolvedSessionReady: () => false,
  })
  return null
}

const PLAN: SessionPlan = {
  content: `# Ship it\n\n${Array.from({ length: 30 }, (_, i) => `${i + 1}. Step ${i + 1}`).join('\n')}`,
  updated_at: '2026-01-01T00:00:00Z',
  revision: 2,
  approved_revision: null,
  path: '/repo/project/.agents/plans/ship-it-0000abcd.md',
  workspace_path: '.agents/plans/ship-it-0000abcd.md',
  review: { state: 'in_review', revision: 2 },
}

const GOAL: SessionGoal = {
  id: 'g1', session_id: 's1', objective: 'All tests pass.', status: 'active', pause_reason: null, detail: null,
  max_turns: 50, turns_used: 1, tokens_used: 0, active_seconds: 1, rejected_claims: 0,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', ended_at: null,
}

function renderInDock(children: ReactNode) {
  return render(<div data-focus-region="dock">{children}</div>)
}

describe('Vim mode in the dock’s other scrolling views', () => {
  it('scrolls the Plan tab on j, k, g g and G', async () => {
    const queryClient = client()
    queryClient.setQueryData(queryKeys.goal('s-1'), { goal: null })
    const { container } = renderInDock(
      <QueryClientProvider client={queryClient}>
        <PlanTabView plan={PLAN} sessionId="s-1" workspace="/w" />
      </QueryClientProvider>,
    )
    await waitFor(() => expect(scroller(container)).not.toBeNull())
    await expectScrolls(scroller(container))
  })

  it('scrolls the Result tab on j, k, g g and G', async () => {
    const queryClient = client()
    queryClient.setQueryData(queryKeys.goal('s1'), { goal: GOAL })
    queryClient.setQueryData(queryKeys.session.waiting('s1'), { items: [] })
    useAgentStore.setState({ sessionId: 's1' })
    const { container } = renderInDock(
      <QueryClientProvider client={queryClient}>
        <ResultTabView sessionId="s1" />
      </QueryClientProvider>,
    )
    await waitFor(() => expect(scroller(container)).not.toBeNull())
    await expectScrolls(scroller(container))
  })

  it('scrolls the Changes tab on j, k, g g and G', () => {
    const queryClient = client()
    const changes = { data: { is_git_repo: false }, isLoading: false, isError: false, isFetching: false, refetch: async () => ({}) } as unknown as UseQueryResult<WorkspaceChangesResponse>
    const files = { data: { files: [] }, isLoading: false, isError: false, isFetching: false, refetch: async () => ({}) } as unknown as UseQueryResult<never>
    const { container } = renderInDock(
      <QueryClientProvider client={queryClient}>
        <ChangesTabView
          workspace="/w"
          gitState={DEFAULT_WORKSPACE_STATE}
          mobile={false}
          changes={changes}
          files={files as never}
          changedFiles={[]}
          selectedFilePath={null}
          onRefresh={() => {}}
          onFileActions={() => {}}
        />
      </QueryClientProvider>,
    )
    expect(scroller(container)).toBeTruthy()
    return expectScrolls(scroller(container))
  })

  it('scrolls the Commit tab on j, k, g g and G', () => {
    const commit = { sha: 'abc123', short_sha: 'abc123', subject: 'Update deps', author_name: 'Dev', timestamp: 1_700_000_000 } as GitCommit
    const diff = ['diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts', '@@ -1,0 +1,2 @@', '+line 1', '+line 2'].join('\n')
    const queryClient = client()
    queryClient.setQueryData(queryKeys.coding.commitDiff('/w', commit.sha), { sha: commit.sha, diff })
    const { container } = renderInDock(
      <QueryClientProvider client={queryClient}>
        <CommitTabView workspace="/w" commit={commit} />
      </QueryClientProvider>,
    )
    return expectScrolls(scroller(container))
  })

  it('scrolls the Command tab on j, k, g g and G', async () => {
    const text = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n')
    globalThis.fetch = mock(async () => new Response(JSON.stringify({
      number: 2, command: 'make dev', description: 'Dev server', started_at: 1, waited: false, running: false,
      outcome: { end: 'exited', exit_code: 0, signal: null, ran_seconds: 1 },
      output: { text, from: 0, next: text.length, size: text.length, earlier_hidden: false, reset: false },
    } satisfies CommandOutputResponse))) as unknown as typeof fetch
    const queryClient = client()
    const { container } = renderInDock(
      <QueryClientProvider client={queryClient}>
        <CommandTabView sessionId="s1" number={2} title="Dev server" workspace="/w" active />
      </QueryClientProvider>,
    )
    await waitFor(() => expect(container.querySelector('[data-command-output]')?.textContent).toContain('line 60'))
    await expectScrolls(scroller(container))
  })

  it('scrolls the Attachment text tab on j, k, g g and G', () => {
    const text = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n')
    const { container } = renderInDock(
      <AttachmentTabView item={{ type: 'text', src: '/uploads/notes.txt', name: 'notes.txt', textContent: text }} />,
    )
    return expectScrolls(scroller(container))
  })

  it('scrolls the History tab on j, k, g g and G', () => {
    const queryClient = client()
    const gitHistory = {
      isLoading: false, isError: false, isFetching: false, isFetchingNextPage: false, hasNextPage: false,
      fetchNextPage: async () => ({}), refetch: async () => ({}),
      data: { pages: [{ is_git_repo: true, commits: [] }] },
    } as unknown as UseInfiniteQueryResult<InfiniteData<WorkspaceGitHistoryResponse>>
    const { container } = renderInDock(
      <QueryClientProvider client={queryClient}>
        <HistoryTabView
          workspace="/w"
          gitState={DEFAULT_WORKSPACE_STATE}
          queriesEnabled={false}
          mobile={false}
          gitHistory={gitHistory}
          commits={[]}
          status={undefined}
          onRefresh={() => {}}
          onCommitActions={() => {}}
          onFileActions={() => {}}
        />
      </QueryClientProvider>,
    )
    return expectScrolls(scroller(container))
  })

  it('leaves the dock view keys to the browser with Vim mode off', async () => {
    dispose?.()
    dispose = null
    useDisplayPrefsStore.setState({ vimMode: false })
    const queryClient = client()
    queryClient.setQueryData(queryKeys.goal('s-1'), { goal: null })
    const { container } = renderInDock(
      <QueryClientProvider client={queryClient}>
        <PlanTabView plan={PLAN} sessionId="s-1" workspace="/w" />
      </QueryClientProvider>,
    )
    await waitFor(() => expect(scroller(container)).not.toBeNull())
    const el = scroller(container)
    layOut(el)
    el.focus()
    const event = await press(el, 'ArrowDown')
    expect(event.defaultPrevented).toBe(false)
    expect(el.scrollTop).toBe(100)
  })

  it('sends a letter typed with focus in a dock view to the composer with Vim mode off', async () => {
    dispose?.()
    dispose = null
    useDisplayPrefsStore.setState({ vimMode: false })
    const insertText = mock((_text: unknown) => {})
    const queryClient = client()
    queryClient.setQueryData(queryKeys.goal('s-1'), { goal: null })
    const { container } = renderInDock(
      <QueryClientProvider client={queryClient}>
        <PlanTabView plan={PLAN} sessionId="s-1" workspace="/w" />
        <TypeToFocus inputRef={composerRef({ insertText })} />
      </QueryClientProvider>,
    )
    await waitFor(() => expect(scroller(container)).not.toBeNull())
    const el = scroller(container)
    layOut(el)
    el.focus()
    await press(el, 'h')
    expect(insertText).toHaveBeenCalledWith('h')
  })
})
