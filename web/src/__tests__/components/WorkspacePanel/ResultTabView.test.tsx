/**
 * ResultTabView — a plan chat's Result tab: how the goal's check came out
 * (or what the goal does now), each Done when line, the evidence the agent
 * claimed, what changed, its progress, and Pause, Resume and Clear.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { setApiBaseUrl } from '@/api/base-url'
import type { SessionGoal, SessionPlan, TodoItem } from '@/api/types'
import { ResultTabView } from '@/components/WorkspacePanel/ResultTabView'
import { queryKeys } from '@/queries/keys'
import { useAgentStore } from '@/stores/useAgentStore'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'
import { runOf } from '@/stores/useAgentStore/run-state'
import { questionCardOf } from '@/stores/useAgentStore/question-state'

const originalFetch = globalThis.fetch

function makeGoal(overrides: Partial<SessionGoal> = {}): SessionGoal {
  return {
    id: 'g1',
    session_id: 's1',
    objective: 'All web tests pass and `tsc -b` is clean.',
    status: 'active',
    pause_reason: null,
    detail: null,
    max_turns: 50,

    turns_used: 6,
    tokens_used: 412_000,
    active_seconds: 750,
    rejected_claims: 0,
    created_at: '2026-10-24T00:00:00Z',
    updated_at: '2026-10-24T00:10:00Z',
    ended_at: null,
    ...overrides,
  }
}

const PLAN: SessionPlan = {
  content: '# Export sessions as Markdown\n\n## Done when\n\nAll web tests pass and `tsc -b` is clean.',
  updated_at: '2026-10-24T00:00:00Z',
  revision: 2,
  approved_revision: 2,
  done_when: 'All web tests pass and `tsc -b` is clean.',
}

const TODOS: TodoItem[] = [
  { task_id: 't1', content: 'Export endpoint', status: 'completed' },
  { task_id: 't2', content: 'Download button', status: 'completed' },
  { task_id: 't3', content: 'Attachments as links', status: 'pending' },
  { task_id: 't4', content: 'Docs', status: 'pending' },
]

function renderTab(goal: SessionGoal | null, sessionId: string | null = 's1', extra: { plan?: SessionPlan; todos?: TodoItem[]; onOpenPlan?: () => void; changedFiles?: string[]; onOpenFile?: (path: string) => void } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(queryKeys.goal('s1'), { goal })
  client.setQueryData(queryKeys.session.waiting('s1'), { items: [] })
  render(<QueryClientProvider client={client}><ResultTabView sessionId={sessionId} {...extra} /></QueryClientProvider>)
  return client
}

const now = () => document.querySelector<HTMLElement>('[data-goal-now]')

beforeEach(() => {
  setApiBaseUrl('')
  useAgentStore.setState({
    sessionId: 's1',
    sessionRun: runOf(false),
    questionCard: questionCardOf(null),
    sessionInteractionMode: 'code',
    sessionPendingInteractionMode: null,
    _pendingMessages: [],
  })
})

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
  useAgentStore.setState({ sessionId: null, sessionRun: runOf(false), _pendingMessages: [] })
})

describe('ResultTabView', () => {
  it('shows the running turn and progress, and pauses the goal', async () => {
    useAgentStore.setState({ sessionRun: runOf(true) })
    const calls: { url: string; method?: string }[] = []
    globalThis.fetch = mock(async (input: unknown, init?: unknown) => {
      calls.push({ url: String(input), method: (init as RequestInit | undefined)?.method })
      return Response.json(makeGoal({ status: 'paused', pause_reason: 'user' }))
    }) as unknown as typeof fetch
    const user = userEvent.setup()
    renderTab(makeGoal())

    expect(now()?.dataset.goalNow).toBe('active')
    expect(now()?.textContent).toBe('Working · turn 7/50')
    expect(screen.getByText('7 / 50')).toBeTruthy()
    expect(screen.getByText('412k')).toBeTruthy()
    expect(screen.getByText('12m 30s')).toBeTruthy()
    // Code the user wrote in the objective is set in mono.
    expect(screen.getByRole('region', { name: 'Done when' }).querySelector('code')?.textContent).toBe('tsc -b')

    await user.click(screen.getByRole('button', { name: 'Pause' }))

    await waitFor(() => expect(now()?.textContent).toBe('Paused: paused by you'))
    expect(calls.map((c) => [c.url.replace(/^.*\/api/, '/api'), c.method])).toEqual([['/api/agent/sessions/s1/goal/pause', 'POST']])
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy()
    expect(screen.getByText('You paused it.')).toBeTruthy()
  })

  it('asks before clearing the goal, and Cancel leaves it alone', async () => {
    const calls: { url: string; method?: string }[] = []
    globalThis.fetch = mock(async (input: unknown, init?: unknown) => {
      calls.push({ url: String(input), method: (init as RequestInit | undefined)?.method })
      return new Response(null, { status: 204 })
    }) as unknown as typeof fetch
    const user = userEvent.setup()
    const client = renderTab(makeGoal())

    // Plain DOM queries for the dialog: role queries walk the whole tree.
    const openDialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
    await user.click(screen.getByRole('button', { name: 'Clear goal' }))
    await waitFor(() => expect(openDialog()).not.toBeNull())
    const dialog = openDialog()!
    expect(dialog.textContent).toContain('Clear this goal?')
    expect(calls).toEqual([])

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    // The dialog unmounts once its exit animation has run.
    await act(async () => { await new Promise((r) => setTimeout(r, 400)) })
    expect(openDialog()).toBeNull()
    expect(calls).toEqual([])
    expect(now()?.dataset.goalNow).toBe('active')

    await user.click(screen.getByRole('button', { name: 'Clear goal' }))
    await waitFor(() => expect(openDialog()).not.toBeNull())
    await user.click(within(openDialog()!).getByRole('button', { name: 'Clear goal' }))

    await waitFor(() => expect(calls.map((c) => [c.url.replace(/^.*\/api/, '/api'), c.method])).toEqual([['/api/agent/sessions/s1/goal', 'DELETE']]))
    await waitFor(() => expect(client.getQueryData<{ goal: SessionGoal }>(queryKeys.goal('s1'))?.goal.status).toBe('cleared'))
  })

  it('names what the goal waits for in the session', () => {
    useAgentStore.setState({ sessionRun: runOf(true), questionCard: questionCardOf({ kind: 'ask_user', id: 'q1' } as never) })
    renderTab(makeGoal())
    expect(now()?.dataset.goalNow).toBe('wait')
    expect(now()?.textContent).toContain('Needs you · a question')
    cleanup()

    useAgentStore.setState({ sessionRun: runOf(false), questionCard: questionCardOf(null), sessionPendingInteractionMode: 'plan' })
    renderTab(makeGoal())
    expect(now()?.textContent).toContain('Waiting for Build')
    cleanup()

    useAgentStore.setState({ sessionRun: runOf(true), sessionPendingInteractionMode: null, _pendingMessages: [{ id: 'm1', content: 'also fix lint' }] })
    renderTab(makeGoal())
    expect(now()?.textContent).toBe("Working · turn 7/501 queued message runs before the goal's next turn.")
  })

  it('waits for plan approval while a plan review is open', () => {
    useAgentStore.setState({ questionCard: questionCardOf({ kind: 'plan_review', id: 'q1' } as never) })
    renderTab(makeGoal())
    expect(now()?.dataset.goalNow).toBe('wait')
    expect(now()?.textContent).toContain('Needs you · a plan to review')
  })

  it('shows the plan the goal runs as one line, with its status and a link, and the next task', async () => {
    useAgentStore.setState({ sessionRun: runOf(true) })
    const onOpenPlan = mock(() => {})
    const user = userEvent.setup()
    renderTab(makeGoal(), 's1', { plan: PLAN, todos: TODOS, onOpenPlan })

    expect(now()?.textContent).toContain('Next task: Attachments as links')
    const plan = screen.getByRole('region', { name: 'Plan' })
    expect(plan.textContent).toContain('Export sessions as Markdown')
    expect(plan.textContent).toContain('Approved · Running')
    // Task progress lives in the Tasks view, not here.
    expect(plan.textContent).not.toContain('Tasks 2/4')

    await user.click(screen.getByRole('button', { name: 'Open plan' }))
    expect(onOpenPlan).toHaveBeenCalledTimes(1)
  })

  it('reads the plan Done once its goal is achieved', () => {
    renderTab(makeGoal({ status: 'achieved', turns_used: 3 }), 's1', { plan: PLAN, todos: TODOS })
    expect(screen.getByRole('region', { name: 'Plan' }).textContent).toContain('Done')
  })

  it('waits for subagents and other workspaces between turns', async () => {
    const client = renderTab(makeGoal())
    client.setQueryData(queryKeys.session.waiting('s1'), {
      items: [
        { kind: 'subagent', session_id: 'c1', title: 'Map the code', label: 'explorer#1', workspace: '', state: 'working' },
        { kind: 'session', session_id: 'o1', title: 'Add the route', label: 'agentd-cloud', workspace: '/r/agentd-cloud', state: 'working' },
      ],
    })
    await waitFor(() => expect(now()?.textContent).toContain('Waiting for 2 chats'))
  })

  it('does not count idle sessions it waits for', async () => {
    const client = renderTab(makeGoal())
    client.setQueryData(queryKeys.session.waiting('s1'), {
      items: [
        { kind: 'subagent', session_id: 'c1', title: 'Map the code', label: 'explorer#1', workspace: '', state: 'working' },
        { kind: 'subagent', session_id: 'c2', title: 'Audit done', label: 'explorer#2', workspace: '', state: 'idle' },
      ],
    })
    await waitFor(() => expect(now()?.textContent).toContain('Waiting for 1 chat'))
  })

  it('says why a goal stopped and what the last check found', () => {
    renderTab(makeGoal({ status: 'paused', pause_reason: 'blocked', detail: 'Need `STAGING_KEY` set.' }))
    expect(now()?.dataset.goalNow).toBe('blocked')
    const why = screen.getByRole('region', { name: 'Why it paused' })
    expect(why.querySelector('code')?.textContent).toBe('STAGING_KEY')
    cleanup()

    renderTab(makeGoal({ rejected_claims: 1, detail: 'No bun test output is shown.' }))
    expect(screen.getByRole('region', { name: 'Last check' }).textContent).toContain('Not yet: No bun test output is shown.')
  })

  it('shows an achieved goal in green with its check, and no actions', () => {
    renderTab(makeGoal({ status: 'achieved', turns_used: 3, detail: 'Both commands pass.' }))
    expect(now()?.dataset.goalNow).toBe('achieved')
    expect(now()?.className).toContain('accent-green-text')
    expect(now()?.textContent).toBe('Achieved in 3 turns')
    expect(screen.getByRole('region', { name: 'Check' }).textContent).toContain('Both commands pass.')
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('says how a result comes when there is no goal', () => {
    renderTab(makeGoal({ status: 'cleared' }))
    expect(screen.getByRole('heading', { name: 'No result yet' })).toBeTruthy()
    expect(screen.getByText(/Approve a plan with Keep going until done/)).toBeTruthy()
    cleanup()

    renderTab(null, null)
    expect(screen.getByRole('heading', { name: 'No result yet' })).toBeTruthy()
  })

  it('offers Retry when the goal fails to load, instead of saying there is none', async () => {
    let fail = true
    globalThis.fetch = mock(async () => (
      fail ? new Response('down', { status: 500 }) : Response.json({ goal: makeGoal() })
    )) as unknown as typeof fetch
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(queryKeys.session.waiting('s1'), { items: [] })
    const user = userEvent.setup()
    render(<QueryClientProvider client={client}><ResultTabView sessionId="s1" /></QueryClientProvider>)

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'No result yet' })).toBeNull()

    fail = false
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(now()?.dataset.goalNow).toBe('active'))
  })

  // Rulebook 10: loading is a skeleton, not text, and not "No goal".
  it('shows text lines named "Loading the goal" while it loads, instead of saying there is none', () => {
    globalThis.fetch = mock(() => new Promise<Response>(() => {})) as unknown as typeof fetch
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(queryKeys.session.waiting('s1'), { items: [] })
    const { container } = render(<QueryClientProvider client={client}><ResultTabView sessionId="s1" /></QueryClientProvider>)

    const loading = screen.getByRole('status', { name: 'Loading the goal' })
    expect(loading.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThanOrEqual(3)
    expect(container.textContent).not.toContain('Loading the goal')
    expect(screen.queryByRole('heading', { name: 'No result yet' })).toBeNull()
  })
})

describe('ResultTabView once the check is done', () => {
  const claimBlock = {
    id: 'b1',
    type: 'tool' as const,
    content: '',
    toolName: 'update_goal',
    toolArgs: JSON.stringify({ status: 'achieved', evidence: '- `bun test` passed: 214 tests\n- `tsc -b` exits 0' }),
    toolDone: true,
    toolResult: 'The check confirmed the goal is met: both commands pass.\nThe goal is achieved.',
  }
  afterEach(() => { useAgentStore.setState({ leadName: null, agentStreams: {} } as never) })

  it('has no goal ring and no subtitle row', () => {
    useAgentStore.setState({ sessionRun: runOf(true) })
    renderTab(makeGoal())
    expect(document.querySelector('[data-goal-ring]')).toBeNull()
    expect(now()?.querySelector('.oa-breathe')).toBeNull()
    // No subtitle row; section labels are sentence case, not caps kickers.
    expect(document.querySelector('[data-goal-tab]')?.textContent).not.toContain("How the plan's goal came out")
    expect(document.querySelectorAll('[data-goal-tab] .label-caps')).toHaveLength(0)
    // Working says itself in the Now line: no chip above it.
    expect(screen.queryByRole('region', { name: 'Outcome' })).toBeNull()
  })

  it('shows the outcome, each Done when line met, the evidence and what changed', async () => {
    useAgentStore.setState({ leadName: 'lead', agentStreams: { lead: { blocks: [claimBlock], currentBlocks: [] } } } as never)
    const onOpenFile = mock(() => {})
    const user = userEvent.setup()
    renderTab(
      makeGoal({ status: 'achieved', objective: '- All web tests pass\n- `tsc -b` is clean', detail: 'Both commands pass.', turns_used: 3 }),
      's1',
      { plan: PLAN, todos: TODOS, changedFiles: ['cart/coupon.ts', 'cart/total.ts', 'checkout/CodeField.tsx', 'a.ts', 'b.ts'], onOpenFile },
    )

    const outcome = screen.getByRole('region', { name: 'Outcome' })
    expect(outcome.textContent).toContain('Met')
    expect(outcome.textContent).toContain('Checked by a second pass')
    expect(screen.getByRole('heading', { level: 3, name: 'Export sessions as Markdown' })).toBeTruthy()

    const lines = within(screen.getByRole('region', { name: 'Done when' })).getAllByRole('listitem')
    expect(lines.map((li) => li.textContent)).toEqual(['✓All web tests pass', '✓tsc -b is clean'])
    expect(lines.every((li) => li.hasAttribute('data-met'))).toBe(true)

    const evidence = within(screen.getByRole('region', { name: 'Evidence' })).getAllByRole('listitem')
    expect(evidence.map((li) => li.textContent)).toEqual(['bun test passed: 214 tests', 'tsc -b exits 0'])

    const changed = screen.getByRole('region', { name: 'What changed' })
    expect(changed.textContent).toContain('5 files')
    expect(changed.textContent).toContain('2 of 4 tasks')
    expect(changed.textContent).toContain('+2 more')
    await user.click(within(changed).getByRole('button', { name: 'cart/coupon.ts' }))
    expect(onOpenFile).toHaveBeenCalledWith('cart/coupon.ts')
  })

  it('reads Not yet while the agent works past a rejected claim, and Blocked when it stopped', () => {
    renderTab(makeGoal({ rejected_claims: 1, detail: 'No bun test output is shown.' }))
    expect(screen.getByRole('region', { name: 'Outcome' }).textContent).toContain('Not yet')
    cleanup()
    renderTab(makeGoal({ status: 'paused', pause_reason: 'blocked', detail: 'Need a key.' }))
    expect(screen.getByRole('region', { name: 'Outcome' }).textContent).toContain('Blocked')
  })

  // Drive's stage-canvas shot: Result opened from the menu after Approve and
  // keep going drew a blank pane, its body fading in from opacity 0 with
  // nothing to cross from. A goal already loaded shows at once.
  it('shows a goal it already has at once, with no fade from nothing', () => {
    renderTab(makeGoal())
    expect(document.querySelector('[data-result-body]')?.classList.contains('oa-stage-fade')).toBe(false)
  })

  it('crossfades its content in at fast when it replaces the loading lines', async () => {
    globalThis.fetch = mock(async () => Response.json({ goal: makeGoal() })) as unknown as typeof fetch
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(queryKeys.session.waiting('s1'), { items: [] })
    render(<QueryClientProvider client={client}><ResultTabView sessionId="s1" /></QueryClientProvider>)

    expect(screen.getByRole('status', { name: 'Loading the goal' })).toBeTruthy()
    await waitFor(() => expect(document.querySelector('[data-result-body]')?.classList.contains('oa-stage-fade')).toBe(true))
  })
})

/** The goal's numbers: every one in Full, the ones a person can act on in Simple. */
describe('ResultTabView numbers and the Detail setting', () => {
  const stats = () => Array.from(document.querySelectorAll('[data-goal-stat]'), (row) => row.textContent)
  afterEach(() => { useDisplayPrefsStore.setState({ transcriptStyle: 'detailed' }) })

  it('in Full shows turns, tokens and time', () => {
    renderTab(makeGoal({ turns_used: 7, tokens_used: 1_400_000, active_seconds: 18 * 60 }))
    expect(stats()).toEqual(['Turns7 / 50', 'Tokens1.4M', 'Time18m'])
  })

  it('in Simple leaves the token count out, and says the rest in words', () => {
    useDisplayPrefsStore.setState({ transcriptStyle: 'reader' })
    renderTab(makeGoal({ turns_used: 7, tokens_used: 1_400_000, active_seconds: 18 * 60 }))
    expect(stats()).toEqual(['Turns7 of 50', 'Time18 minutes'])
  })
})
