/**
 * Session rows offer Pin and a More button on hover; More opens the same
 * actions as right-click (Pin, Edit title, Delete), so the row carries no
 * one-click delete. Subagent rows offer More too.
 *
 * A row's state is its leading mark (! for Needs you, a dot for Done, ✗ for
 * Failed, a spinner for Running), with no word beside it: the meta slot
 * keeps the age, and the word is in the tooltip. A running row shows its
 * spinner alone.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import type { ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { SessionResponse } from '@/api/types'
import { useUnreadStore } from '@/stores/useUnreadStore'
import { formatRelativeDate } from '@/utils/format'
import { useFakeTimers } from '../../fake-timers'

let teamRoster: { team: unknown[] } | undefined
mock.module('@/queries/useSessionsQuery', () => ({
  useSessionTeamQuery: () => ({ data: teamRoster }),
}))

const { DraftSessionRow, SessionRow } = await import('@/components/Sidebar/SessionRow')
const { TREE_INDENT_PX } = await import('@/components/Sidebar/tree-indent')

beforeEach(() => {
  teamRoster = undefined
  useUnreadStore.setState({ ids: [], failed: [] })
})

afterEach(cleanup)

const lead: SessionResponse = {
  id: 'lead',
  title: 'Refactor sidebar rows',
  workspace: '/repo',
  created_at: '2026-09-01T10:00:00Z',
  updated_at: null,
  agent_name: 'code',
  subagents: [{
    id: 'child',
    parent_session_id: 'lead',
    title: 'explorer#1: List the top-level files and directories in the workspace root',
    workspace: '/repo',
    created_at: null,
    updated_at: null,
    agent_name: 'explorer#1',
    running: true,
  }],
}

function row(
  onContext: (session: SessionResponse, at: { clientX: number; clientY: number }) => void,
  session: SessionResponse = lead,
  props: Partial<ComponentProps<typeof SessionRow>> = {},
) {
  return (
    <SessionRow
      session={session}
      isCurrent
      isEditing={false}
      currentSessionId="lead"
      path="/repo"
      checkoutName={null}
      mobileLongPressActions={false}
      onSessionSelect={() => {}}
      onSessionDelete={() => {}}
      onSessionEdit={() => {}}
      onSessionRename={() => {}}
      onSessionRenameCancel={() => {}}
      onSessionLongPress={() => {}}
      onSessionContextActions={onContext}
      onSessionPinToggle={() => {}}
      {...props}
    />
  )
}

describe('SessionRow actions', () => {
  it('offers More alone on hover, and More opens the row actions', () => {
    const onContext = mock(() => {})
    render(row(onContext))

    // Pin lives in More; the row shows no pin button of its own.
    expect(screen.queryByLabelText('Pin session Refactor sidebar rows')).toBeNull()
    expect(screen.queryByLabelText('Edit session Refactor sidebar rows')).toBeNull()
    expect(screen.queryByLabelText('Delete session Refactor sidebar rows')).toBeNull()

    fireEvent.click(screen.getByLabelText('More actions for Refactor sidebar rows'))
    expect(onContext).toHaveBeenCalledTimes(1)
    const [session] = onContext.mock.calls[0] as unknown as [SessionResponse]
    expect(session.id).toBe('lead')
  })

  it('offers More on a subagent row instead of a delete button', () => {
    const onContext = mock(() => {})
    render(row(onContext))

    expect(screen.queryByLabelText('Delete session explorer#1')).toBeNull()
    fireEvent.click(screen.getByLabelText('Expand 1 agent'))
    fireEvent.click(screen.getByLabelText('More actions for agent explorer#1'))
    const [session] = onContext.mock.calls[0] as unknown as [SessionResponse]
    expect(session).toMatchObject({ id: 'child', parent_session_id: 'lead' })
  })

  it('lists subagents with the most recent update first', () => {
    const sub = (id: string, lastMessageAt: string): SessionResponse => ({
      ...lead.subagents![0], id, title: `${id}: work`, agent_name: id, running: false, last_message_at: lastMessageAt,
    })
    const team: SessionResponse = {
      ...lead,
      subagents: [sub('first', '2026-09-01T10:01:00Z'), sub('latest', '2026-09-01T10:30:00Z'), sub('middle', '2026-09-01T10:10:00Z')],
    }
    render(row(() => {}, team))
    fireEvent.click(screen.getByLabelText('Expand 3 agents'))
    const order = screen.getAllByLabelText(/^More actions for agent /).map((b) => b.getAttribute('aria-label'))
    expect(order).toEqual(['More actions for agent latest', 'More actions for agent middle', 'More actions for agent first'])
  })

  it('marks a read-only agent on its row and in its tooltip', () => {
    const team: SessionResponse = {
      ...lead,
      subagents: [{ ...lead.subagents![0], id: 'ro', agent_name: 'agent#1', title: 'agent#1', read_only: true }, { ...lead.subagents![0], id: 'full', agent_name: 'agent#2', title: 'agent#2' }],
    }
    render(row(() => {}, team))
    fireEvent.click(screen.getByLabelText('Expand 2 agents'))
    expect(screen.getAllByText('read-only')).toHaveLength(1)
    const titles = [...document.querySelectorAll('[data-sidebar-session]')].map((b) => b.getAttribute('title'))
    expect(titles).toContain('agent#1 · read-only · Running')
  })
})

describe('SessionRow goal mark', () => {
  // No 🎯 on the row: it sat beside the state and squeezed the title. The
  // goal stays in what assistive tech reads.
  it('draws no goal icon, and still names the goal for assistive tech', () => {
    const { container, rerender } = render(row(() => {}, { ...lead, goal_status: 'active' }))
    expect(container.querySelector('[data-goal-status]')).toBeNull()
    expect(screen.getByText(/goal active/)).toBeTruthy()

    rerender(row(() => {}, { ...lead, goal_status: 'paused' }))
    expect(container.querySelector('[data-goal-status]')).toBeNull()
    expect(screen.getByText(/goal paused/)).toBeTruthy()
  })
})

describe('SessionRow state marks', () => {
  // No subagents: the lead fixture's running child would make every row Running.
  const idle: SessionResponse = {
    ...lead,
    subagents: undefined,
    last_message_at: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
  }
  const tooltipOf = (container: HTMLElement) => container.querySelector('[data-sidebar-session]')?.getAttribute('title') ?? ''
  const noWords = () => {
    for (const word of ['Needs you', 'Running', 'Done', 'Failed']) expect(screen.queryByText(word)).toBeNull()
  }

  it('shows only the spinner for a running session: no word, no age', () => {
    render(row(() => {}, { ...idle, running: true }))

    noWords()
    expect(screen.getByRole('img', { name: 'Session running' })).toBeTruthy()
    expect(screen.queryByText('3h')).toBeNull()
  })

  it('says no word for a lead whose subagents still work either', () => {
    render(row(() => {}))

    noWords()
  })

  it('marks Needs you with ! ahead of Running, keeps the age, and names it in the tooltip', () => {
    const { container } = render(row(() => {}, { ...idle, running: true, needs_input: true }))

    noWords()
    expect(screen.getByRole('img', { name: 'Session needs your input' }).textContent).toBe('!')
    expect(screen.getByText('3h')).toBeTruthy()
    expect(tooltipOf(container)).toContain('Needs you')
  })

  it('marks a finished session you have not opened with a dot, until it is read', () => {
    useUnreadStore.setState({ ids: [idle.id] })
    render(row(() => {}, idle))

    noWords()
    expect(screen.getByRole('img', { name: 'Unread session' })).toBeTruthy()
    expect(screen.getByText('3h')).toBeTruthy()

    act(() => useUnreadStore.setState({ ids: [] }))
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByText('3h')).toBeTruthy()
  })

  it('keeps the age on an idle row and adds no word or mark', () => {
    render(row(() => {}, idle))

    noWords()
    expect(screen.getByText('3h')).toBeTruthy()
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('marks the row Failed when its unread turn ended in an error', () => {
    useUnreadStore.setState({ ids: [idle.id], failed: [idle.id] })
    render(row(() => {}, idle))

    noWords()
    expect(screen.getByRole('img', { name: 'Session failed' })).toBeTruthy()
    expect(screen.getByText('3h')).toBeTruthy()
  })

  it('keeps the mark when Show details is off, which hides only the age', () => {
    render(row(() => {}, { ...idle, needs_input: true }, { showDetails: false }))

    expect(screen.getByRole('img', { name: 'Session needs your input' })).toBeTruthy()
    expect(screen.getByText('3h').className.split(/\s+/)).toContain('hidden')
  })
})

describe('SessionRow sessions in other workspaces', () => {
  const linkedSession = (id: string, title: string, workspace: string, extra: Partial<SessionResponse> = {}): SessionResponse => ({
    id,
    title,
    workspace,
    created_at: '2026-09-01T10:05:00Z',
    updated_at: null,
    agent_name: 'code',
    sent_from: { session_id: 'origin', workspace: '/r/app', title: 'Orders API' },
    ...extra,
  })
  const origin: SessionResponse = {
    id: 'origin',
    title: 'Orders API',
    workspace: '/r/app',
    created_at: '2026-09-01T10:00:00Z',
    updated_at: null,
    agent_name: 'code',
    linked_sessions: [
      linkedSession('infra-1', 'Orders table', '/r/infra', { running: true }),
      linkedSession('web-1', 'Orders page', '/r/web', { needs_input: true }),
    ],
  }

  it('folds them behind a count pill that shows their state, and lists each with its workspace', () => {
    const timers = useFakeTimers()
    try {
      render(row(() => {}, origin, { isCurrent: false, currentSessionId: 'other' }))
      const toggle = screen.getByRole('button', { name: 'Expand 2 sessions in other workspaces' })
      expect(toggle.getAttribute('aria-expanded')).toBe('false')
      expect(toggle.textContent).toContain('2')
      // Folded, the pill still says one of them waits on you.
      expect(screen.getByRole('img', { name: 'A session in another workspace needs you' })).toBeTruthy()
      // Folded rows are not mounted.
      expect(document.querySelector('[data-linked-session]')).toBeNull()

      fireEvent.click(toggle)
      act(() => timers.tick(300))
      const rows = Array.from(document.querySelectorAll('[data-linked-session]'))
      expect(rows.map((r) => r.querySelector('[data-linked-workspace]')?.textContent)).toEqual(['infra', 'web'])
      expect(screen.getByRole('button', { name: 'Orders table, in infra, Running' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Orders page, in web, Needs you' })).toBeTruthy()
      expect(screen.queryByRole('img', { name: 'A session in another workspace needs you' })).toBeNull()
    } finally {
      timers.restore()
    }
  })

  it('lists the most recently active first', () => {
    const ordered: SessionResponse = {
      ...origin,
      linked_sessions: [
        linkedSession('infra-1', 'Orders table', '/r/infra', { last_message_at: '2026-09-01T10:10:00Z' }),
        linkedSession('web-1', 'Orders page', '/r/web', { last_message_at: '2026-09-01T11:30:00Z' }),
        linkedSession('docs-1', 'Orders docs', '/r/docs', { last_message_at: '2026-09-01T10:45:00Z' }),
      ],
    }
    render(row(() => {}, ordered, { isCurrent: false, currentSessionId: 'web-1' }))
    const rows = Array.from(document.querySelectorAll('[data-linked-session]'))
    expect(rows.map((r) => r.getAttribute('data-linked-session'))).toEqual(['web-1', 'docs-1', 'infra-1'])
  })

  it('opens a nested session in its own workspace', () => {
    const calls: [SessionResponse, string][] = []
    const onSelect = (selected: SessionResponse, path: string) => { calls.push([selected, path]) }
    render(row(() => {}, origin, { isCurrent: false, currentSessionId: 'other', onSessionSelect: onSelect }))
    fireEvent.click(screen.getByRole('button', { name: 'Expand 2 sessions in other workspaces' }))
    fireEvent.click(screen.getByRole('button', { name: 'Orders page, in web, Needs you' }))
    expect(calls).toHaveLength(1)
    expect(calls[0][0].id).toBe('web-1')
    expect(calls[0][1]).toBe('/r/web')
  })

  it('stays open while one of them is the open session', () => {
    render(row(() => {}, origin, { isCurrent: false, currentSessionId: 'infra-1' }))
    const toggle = screen.getByRole('button', { name: 'Collapse 2 sessions in other workspaces' })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: 'Orders table, in infra, Running' }).getAttribute('aria-current')).toBe('page')
  })

  it('marks a session another workspace started, and the mark opens the sender', () => {
    const calls: [SessionResponse, string][] = []
    const onSelect = (selected: SessionResponse, path: string) => { calls.push([selected, path]) }
    const started = linkedSession('infra-1', 'Orders table', '/r/infra')
    render(row(() => {}, started, { isCurrent: false, currentSessionId: 'other', path: '/r/infra', onSessionSelect: onSelect }))
    const mark = screen.getByRole('button', { name: 'Open the session that sent this, in app' })
    expect(mark.textContent).toBe('app')
    expect(mark.getAttribute('title')).toBe('Sent from "Orders API" in app')
    fireEvent.click(mark)
    expect(calls).toHaveLength(1)
    expect(calls[0][0]).toMatchObject({ id: 'origin', workspace: '/r/app' })
    expect(calls[0][1]).toBe('/r/app')
    // The row's own name says it too.
    expect(screen.getByText(', sent from app')).toBeTruthy()
  })

  it('shows no pill or mark on a session with neither', () => {
    render(row(() => {}, { ...origin, linked_sessions: undefined }))
    expect(document.querySelector('[data-linked-toggle]')).toBeNull()
    expect(document.querySelector('[data-sent-from]')).toBeNull()
  })

  // Sidebar rows take no row keys: rename and delete go through the menu.
  it('ignores F2, Delete and Shift+F10 on a linked row', () => {
    const onEdit = mock(() => {})
    const onDelete = mock(() => {})
    const onMenu = mock(() => {})
    render(row(() => {}, origin, { isCurrent: false, currentSessionId: 'infra-1', onSessionEdit: onEdit, onSessionDelete: onDelete, onSessionContextActions: onMenu }))
    const linkedRow = screen.getByRole('button', { name: 'Orders table, in infra, Running' })

    fireEvent.keyDown(linkedRow, { key: 'F2' })
    fireEvent.keyDown(linkedRow, { key: 'Delete' })
    fireEvent.keyDown(linkedRow, { key: 'F10', shiftKey: true })
    expect(onEdit).not.toHaveBeenCalled()
    expect(onDelete).not.toHaveBeenCalled()
    expect(onMenu).not.toHaveBeenCalled()
  })
})

describe('SessionRow meta slot', () => {
  const DAY = 24 * 60 * 60 * 1000
  const lastUsed = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString()
  const created = new Date(Date.now() - 30 * DAY).toISOString()
  const idle: SessionResponse = { ...lead, subagents: undefined, created_at: created, last_message_at: lastUsed }
  const tooltipOf = (container: HTMLElement) => container.querySelector('[data-sidebar-session]')?.getAttribute('title') ?? ''

  it('reads the age and nothing else at rest: the workspace and worktree are in the tooltip', () => {
    const { container } = render(row(() => {}, idle, { checkoutName: 'task-a', contextLabel: 'acme', isCurrent: false }))

    expect(screen.getByText('3h')).toBeTruthy()
    expect(container.querySelector('[data-checkout-tag]')).toBeNull()
    expect(container.querySelector('[data-context-label]')).toBeNull()
    expect(tooltipOf(container)).toContain('acme')
    expect(tooltipOf(container)).toContain('worktree task-a')
    // Assistive tech still hears where it is.
    expect(screen.getByText(', in worktree task-a')).toBeTruthy()
    expect(screen.getByText(', in acme')).toBeTruthy()
  })

  it('keeps the ! on a waiting row named by its workspace (Pinned, the Status view), with the state in the tooltip', () => {
    const { container } = render(row(() => {}, { ...idle, needs_input: true }, { checkoutName: 'task-a', contextLabel: 'acme' }))

    expect(screen.getByRole('img', { name: 'Session needs your input' }).textContent).toBe('!')
    expect(screen.queryByText('Needs you')).toBeNull()
    expect(screen.getByText('3h')).toBeTruthy()
    expect(container.querySelector('[data-checkout-tag]')).toBeNull()
    expect(container.querySelector('[data-context-label]')).toBeNull()
    expect(tooltipOf(container)).toContain('Needs you')
  })

  it('puts the last-activity time in the tooltip, the same time the age counts from', () => {
    const { container } = render(row(() => {}, idle))

    const tooltip = tooltipOf(container)
    expect(tooltip).toContain(formatRelativeDate(lastUsed))
    expect(tooltip).not.toContain(formatRelativeDate(created))
    // The age ("3h") counts from that same last use, not from creation.
    expect(screen.getByText('3h')).toBeTruthy()
  })

  it('keeps the place on the row where there is no tooltip: touch with long-press sheets', () => {
    const { container } = render(row(() => {}, idle, { checkoutName: 'task-a', contextLabel: 'acme', mobileLongPressActions: true }))

    expect(container.querySelector('[data-checkout-tag]')?.textContent).toBe('task-a')
    expect(container.querySelector('[data-context-label]')?.textContent).toBe('acme')
  })
})

describe('SessionRow weight and icons', () => {
  const idle: SessionResponse = { ...lead, subagents: undefined }
  const titleOf = () => screen.getByText('Refactor sidebar rows').parentElement as HTMLElement

  it('marks the open row with ink on its wash, not weight: every row is regular', () => {
    const { container, rerender } = render(row(() => {}, idle, { isCurrent: true }))
    expect(titleOf().className.split(' ')).toContain('text-(--color-text)')
    expect(container.innerHTML).not.toContain('font-medium')
    expect(container.innerHTML).not.toContain('font-semibold')

    rerender(row(() => {}, idle, { isCurrent: false }))
    expect(titleOf().className.split(' ')).not.toContain('text-(--color-text)')
    expect(container.innerHTML).not.toContain('font-medium')
  })

  it('draws every glyph at 12px, in the row and in its actions', () => {
    const { container } = render(row(() => {}, { ...idle, pinned_at: '2026-09-01T10:00:00Z', running: true }, { isCurrent: false }))
    const sizes = Array.from(container.querySelectorAll('svg')).map((svg) => svg.getAttribute('width'))
    // The running mark and More (Pin is in More, not on the row).
    expect(sizes.length).toBeGreaterThanOrEqual(2)
    expect(new Set(sizes)).toEqual(new Set(['12']))
  })
})

describe('SessionRow count pills and child rows', () => {
  const done = { ...lead.subagents![0], running: false }
  const parent: SessionResponse = {
    ...lead,
    subagents: [done],
    linked_sessions: [{
      id: 'infra-1',
      title: 'Orders table',
      workspace: '/r/infra',
      created_at: null,
      updated_at: null,
      agent_name: 'code',
    }],
  }

  it('draws the subagent and linked pills in one style: kind icon, count, fold chevron', () => {
    const { container } = render(row(() => {}, parent, { isCurrent: false, currentSessionId: 'other' }))

    const [subagents, linked] = Array.from(container.querySelectorAll<HTMLElement>('[data-count-chip]'))
    expect(subagents.getAttribute('aria-label')).toBe('Expand 1 agent')
    expect(linked.getAttribute('aria-label')).toBe('Expand 1 session in other workspaces')
    // Same shape, tone and size (muted, 20px mono pill, 36px on touch).
    expect(subagents.className).toBe(linked.className)
    expect(subagents.className).toContain('text-(--color-text-muted)')
    expect(subagents.className).toContain('pointer-coarse:h-9')
    for (const pill of [subagents, linked]) {
      const icons = Array.from(pill.querySelectorAll('svg'))
      expect(icons.map((svg) => svg.getAttribute('width'))).toEqual(['12', '12'])
      expect(pill.querySelector('.lucide-chevron-right')).toBeTruthy()
      expect(pill.textContent).toBe('1')
    }
  })

  it('gives child rows the geometry and text of every other row, with the name as their one emphasis', () => {
    const { container } = render(row(() => {}, parent, { isCurrent: false, currentSessionId: 'other' }))
    fireEvent.click(screen.getByLabelText('Expand 1 agent'))
    fireEvent.click(screen.getByLabelText('Expand 1 session in other workspaces'))

    const children = [
      container.querySelector('[data-linked-session]') as HTMLElement,
      screen.getByLabelText('More actions for agent explorer#1').parentElement as HTMLElement,
    ]
    for (const child of children) {
      // 28px (36px on touch) from the row token, like the session row above.
      expect(child.className).toContain('h-(--spacing-list-row)')
      expect(child.className).not.toContain('h-6 ')
      const button = child.querySelector('[data-sidebar-session]') as HTMLElement
      expect(button.className).toContain('h-(--spacing-list-row)')
      expect(button.className).toContain('text-xs')
      expect(button.className).not.toContain('h-6 ')
      // The name is mono in ink; the title, where there is one, is regular,
      // inheriting the row's text. An agent's row has its handle alone.
      const words = Array.from(button.querySelectorAll<HTMLElement>(':scope > span')).filter((span) => span.textContent)
      const [name, title] = words.length > 1 ? words.slice(-2) : [words[0], undefined]
      expect(name.className).not.toContain('font-medium')
      expect(name.className).toContain('font-mono')
      expect(name.className).toContain('text-(--color-text)')
      expect(`${name.className} ${title?.className ?? ''}`).not.toContain('text-meta')
      expect(`${name.className} ${title?.className ?? ''}`).not.toContain('font-semibold')
    }
  })

  it('indents child rows by the tree indent, the same constant the workspace guide uses', () => {
    const { container } = render(row(() => {}, parent, { isCurrent: false, currentSessionId: 'other' }))
    fireEvent.click(screen.getByLabelText('Expand 1 agent'))
    fireEvent.click(screen.getByLabelText('Expand 1 session in other workspaces'))

    const subagentRows = screen.getByLabelText('More actions for agent explorer#1').closest('.space-y-px') as HTMLElement
    expect(subagentRows.style.paddingLeft).toBe(`${TREE_INDENT_PX}px`)
    expect((container.querySelector('[data-linked-sessions]') as HTMLElement).style.paddingLeft).toBe(`${TREE_INDENT_PX}px`)
  })
})

describe('SessionRow delegated sessions and the team roster', () => {
  const child = (extra: Partial<SessionResponse> = {}): SessionResponse => ({ ...lead.subagents![0], running: false, ...extra })
  const parentOf = (children: SessionResponse[], extra: Partial<SessionResponse> = {}): SessionResponse => ({ ...lead, subagents: children, ...extra })
  const member = (extra: Record<string, unknown> = {}) => ({
    id: 'link-1',
    sender_session_id: 'lead',
    session_id: 'child',
    handle: 'explorer#1',
    status: 'answered',
    detail: null,
    created_at: '2026-09-01T10:00:00Z',
    updated_at: '2026-09-01T10:05:00Z',
    running: false,
    title: null,
    workspace: '/repo',
    workspace_name: 'repo',
    ...extra,
  })
  const open = (session: SessionResponse, props: Partial<ComponentProps<typeof SessionRow>> = {}) => {
    const view = render(row(() => {}, session, { currentSessionId: 'other', isCurrent: false, ...props }))
    fireEvent.click(screen.getByLabelText(/^Expand \d+ agents?$/))
    return view
  }

  /** The open child row's button (its tooltip carries the state word). */
  const childButton = () => screen.getByText('explorer#1').closest('button') as HTMLElement

  it('marks a stalled delegated session as needing you, and says so on the folded pill', () => {
    teamRoster = { team: [member({ status: 'stalled', detail: 'No progress for 10 minutes' })] }
    render(row(() => {}, parentOf([child()]), { currentSessionId: 'other', isCurrent: false }))
    expect(screen.getByRole('img', { name: 'An agent it started needs you' })).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Expand 1 agent'))
    expect(screen.getByRole('img', { name: 'Agent needs you' })).toBeTruthy()
    expect(childButton().getAttribute('title')).toContain('Stalled')
  })

  it('marks a delegated session whose failure its sender was told of as failed', () => {
    teamRoster = { team: [member({ status: 'notified' })] }
    open(parentOf([child()]))
    expect(screen.getByRole('img', { name: 'Agent ended with an error' })).toBeTruthy()
  })

  it('draws no mark for one that answered, but reads Running when the user sessions in it again', () => {
    teamRoster = { team: [member({ status: 'answered' })] }
    const { rerender } = open(parentOf([child()]))
    expect(screen.queryByRole('img', { name: /Subagent/ })).toBeNull()
    expect(childButton().getAttribute('title')).toContain('Done')

    rerender(row(() => {}, parentOf([child({ running: true })]), { currentSessionId: 'other', isCurrent: false }))
    expect(screen.getByRole('img', { name: 'Agent working' })).toBeTruthy()
  })

  it('reads a working link as Running while its session runs a turn', () => {
    teamRoster = { team: [member({ status: 'working' })] }
    open(parentOf([child({ running: true })]))
    expect(screen.getByRole('img', { name: 'Agent working' })).toBeTruthy()
  })

  it('reads a question the delegated session asks the user as needing them', () => {
    teamRoster = { team: [member({ status: 'working', running: true })] }
    open(parentOf([child({ running: true, needs_input: true })]))
    expect(screen.getByRole('img', { name: 'Agent needs you' })).toBeTruthy()
  })

  it('takes the handle from the roster when the list row has none', () => {
    teamRoster = { team: [member({ handle: 'worker#3' })] }
    open(parentOf([child({ agent_name: null, title: 'Port the tests' })]))
    expect(screen.getByLabelText('More actions for agent worker#3')).toBeTruthy()
    expect(screen.getByText('Port the tests')).toBeTruthy()
  })

  it('lists a roster entry the session list does not carry yet, and opens it where it runs', () => {
    teamRoster = { team: [member({ session_id: 'new-child', handle: 'code#2', title: 'Wire the queue', workspace: '/other/infra' })] }
    const calls: [SessionResponse, string][] = []
    open(parentOf([]), { onSessionSelect: (selected, path) => { calls.push([selected, path]) } })
    fireEvent.click(screen.getByText('Wire the queue'))
    expect(calls[0][0]).toMatchObject({ id: 'new-child', parent_session_id: 'lead' })
    expect(calls[0][1]).toBe('/other/infra')
  })

  it('names an agent by its handle alone, not by the message it was sent', () => {
    open(parentOf([child({ title: 'explorer#1' }), child({ id: 'c2', agent_name: 'explorer#2', title: 'explorer#2: Map the code' })]))
    expect(screen.getAllByText('explorer#1')).toHaveLength(1)
    expect(screen.getByText('explorer#2').closest('button')?.textContent).toBe('explorer#2')
    expect(screen.queryByText(/Map the code/)).toBeNull()
  })

  it('keeps a title someone gave the session, after the handle', () => {
    open(parentOf([child({ title: 'Fix: the flaky test' })]))
    expect(screen.getByText('Fix: the flaky test')).toBeTruthy()
  })

  it('shows an unknown link state as its own word instead of failing', () => {
    teamRoster = { team: [member({ status: 'hibernating' })] }
    open(parentOf([child()]))
    expect(childButton().getAttribute('title')).toContain('hibernating')
  })

  it('lists a child another workspace runs once, not again under the ↗ pill', () => {
    const far = child({ id: 'far', agent_name: 'code#1', workspace: '/r/infra', title: 'Add the queue' })
    render(row(() => {}, parentOf([far], { linked_sessions: [far] }), { currentSessionId: 'other', isCurrent: false }))
    expect(screen.getByLabelText('Expand 1 agent')).toBeTruthy()
    expect(document.querySelector('[data-linked-toggle]')).toBeNull()
  })
})

describe('DraftSessionRow', () => {
  it('reads "New session" upright in the row\'s regular weight (two weights a view)', () => {
    const { container } = render(<DraftSessionRow label="acme" />)

    const title = screen.getByText('New session')
    expect(title.className).not.toContain('font-medium')
    expect(title.className).not.toContain('italic')
    expect(title.className).not.toContain('font-semibold')
    // Chat rows have no icon; the empty slot keeps "New chat" in line with them.
    expect(container.querySelector('svg')).toBeNull()
  })
})
