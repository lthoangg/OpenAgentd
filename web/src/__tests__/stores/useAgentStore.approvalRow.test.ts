/**
 * A chat that opens with an approval waiting must stay in "Needs you".
 *
 * The history page carries the server's word on an open approval
 * (``approval_open``), so ``loadSession``'s verdict leaves the row alone
 * while one waits. A waiting call does not pause the turn, so the run stays
 * live and the lead reads as working — only the sidebar row's patch is held
 * back, because a "running" patch would clear the row's needs-input mark.
 * The attach then replays the turn: ``agent_status: working`` patches the
 * row to plain running, and ``approval_requested`` puts the needs-input mark
 * back through the same cache event, so the row's last patch is the one that
 * sticks.
 *
 * IMPORTANT: mock.module() MUST appear before the store import, and this file
 * relies on `bun test --parallel` for per-file module-registry isolation.
 */
import { mock, describe, it, expect, beforeEach } from 'bun:test'

const mockSessionHistory = mock(() => Promise.resolve(historyPage())) as any

/** ``'omit'`` leaves the field out, as a delta does. */
function historyPage(approvalOpen: boolean | 'omit' = true) {
  return {
    lead: {
      id: 'lead-sess',
      agent_name: 'lead',
      title: null,
      model: null,
      thinking_level: null,
      created_at: null,
      updated_at: null,
      // A waiting call does not pause the turn: the server says it runs.
      running: true,
      messages: [
        { id: 'm1', role: 'user', content: 'run it', created_at: '2026-07-01T00:00:00Z' },
      ],
    },
    members: [],
    has_more: false,
    next_cursor: null,
    pending_question: null,
    ...(approvalOpen === 'omit' ? {} : { approval_open: approvalOpen }),
  }
}

const approvalFrame = {
  approval_id: 'ap-1',
  session_id: 'lead-sess',
  tool_call_id: 'c1',
  in_script: false,
  agent: 'lead',
  tool: 'shell',
  subject: 'rm -rf build',
  arguments: {},
  reasons: [],
  always_rule: null,
  waiting: 0,
}

;(mock as any).module('@/api/client', () => ({
  sessionHistory: mockSessionHistory,
  sessionHistorySince: mock(() => Promise.resolve({ lead: {}, members: [] })) as any,
  agentStatus: mock(() => Promise.resolve(null)) as any,
  agentStream: mock(() => {}) as any,
  postAgentChat: mock(() => Promise.resolve({ session_id: 'lead-sess' })) as any,
  postAgentCommand: mock(() => Promise.resolve({ status: 'accepted' })) as any,
  cancelQueuedMessage: mock(() => Promise.resolve()) as any,
}))

import { useAgentStore } from '@/stores/useAgentStore'
import { isRunLive } from '@/stores/useAgentStore/run-state'

// The row's verdict leaves its mark here: a "running" patch is what would
// clear the sidebar row's needs-input mark.
const rowPatches = () =>
  useAgentStore.getState()._drainCacheInvalidations().filter((i) => i.kind === 'session_running' && i.sessionId === 'lead-sess')

beforeEach(() => {
  mockSessionHistory.mockClear()
  mockSessionHistory.mockImplementation(() => Promise.resolve(historyPage()))
  useAgentStore.getState().newSession()
  useAgentStore.setState({ leadName: 'lead', liveAgentNames: ['lead'] })
  useAgentStore.getState()._drainCacheInvalidations()
})

describe('loadSession — a session that opens with an approval waiting', () => {
  it('never marks the row running while the approval is open', async () => {
    await useAgentStore.getState().loadSession('lead-sess')

    // The row keeps its needs-input mark: no running patch was queued.
    expect(rowPatches()).toHaveLength(0)
    // The turn still runs and the lead is working — a waiting call does not
    // pause it, and only a question parks the lead in waiting_input.
    expect(isRunLive(useAgentStore.getState().sessionRun)).toBe(true)
    expect(useAgentStore.getState().agentStreams.lead.status).toBe('working')
  })

  it('keeps the needs-input mark through the replay the attach sends after the page', async () => {
    await useAgentStore.getState().loadSession('lead-sess')
    expect(rowPatches()).toHaveLength(0)

    // The replay in its real order: the lead's status first, then the open
    // card. The status patch reads plain running; the card puts the
    // needs-input mark back, and the row's last patch is the one that sticks.
    useAgentStore.getState()._handleSSEEvent('agent_status', { agent: 'lead', status: 'working' })
    expect(rowPatches()).toHaveLength(1)
    useAgentStore.getState()._handleSSEEvent('approval_requested', approvalFrame)

    expect(rowPatches().at(-1)).toMatchObject({ kind: 'session_running', running: true, needsInput: true })
  })

  it('marks the row running once the page says no approval is open', async () => {
    // Answered: the next page's word on the row is the turn's.
    mockSessionHistory.mockImplementation(() => Promise.resolve(historyPage(false)))
    await useAgentStore.getState().loadSession('lead-sess')
    const patches = rowPatches()
    expect(patches.length).toBe(1)
    expect(patches[0]).toMatchObject({ running: true })
    expect(useAgentStore.getState().agentStreams.lead.status).toBe('working')

    // A page that never carried the field (a delta, an older server) reads
    // the same: absence is no approval open.
    useAgentStore.getState().newSession()
    useAgentStore.setState({ leadName: 'lead', liveAgentNames: ['lead'] })
    useAgentStore.getState()._drainCacheInvalidations()
    mockSessionHistory.mockImplementation(() => Promise.resolve(historyPage('omit')))
    await useAgentStore.getState().loadSession('lead-sess')
    expect(rowPatches().length).toBe(1)
  })
})
