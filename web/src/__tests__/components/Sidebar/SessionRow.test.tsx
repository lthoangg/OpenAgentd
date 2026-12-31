/**
 * Session rows offer a More button on hover; More opens the same actions as
 * right-click (Pin, Rename, Delete), so the row carries no one-click delete.
 * A delegated session is a row like any other: nothing nests under its sender.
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
import { composerDrafts } from '@/lib/composer-drafts'
import { SidebarPageContext } from '@/components/Sidebar/SidebarPageContext'

const { DraftSessionRow, SessionRow } = await import('@/components/Sidebar/SessionRow')

beforeEach(() => {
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
}

/** A session a lead started with `team`: the same row as any other. */
const delegated: SessionResponse = {
  id: 'child',
  parent_session_id: 'lead',
  title: 'agent#1',
  workspace: '/repo',
  created_at: '2026-09-01T10:05:00Z',
  updated_at: null,
  agent_name: 'agent#1',
  running: true,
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

  it('draws a delegated session as a row of its own, with no pill or fold', () => {
    const onContext = mock(() => {})
    const { container } = render(row(onContext, delegated, { isCurrent: false }))

    expect(screen.getByText('agent#1')).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Session running' })).toBeTruthy()
    expect(container.querySelector('[data-count-chip]')).toBeNull()
    expect(screen.queryByRole('button', { name: /Expand|Collapse/ })).toBeNull()
    fireEvent.click(screen.getByLabelText('More actions for agent#1'))
    const [session] = onContext.mock.calls[0] as unknown as [SessionResponse]
    expect(session).toMatchObject({ id: 'child', parent_session_id: 'lead' })
  })

  it('says in the tooltip that a read-only agent is read-only', () => {
    const { container } = render(row(() => {}, { ...delegated, running: false, read_only: true }))
    expect(container.querySelector('[data-sidebar-session]')?.getAttribute('title')).toContain('agent#1 · read-only')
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
  const idle: SessionResponse = {
    ...lead,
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

  it('reads a lead whose delegated agents still work as Running, with no word either', () => {
    render(row(() => {}, { ...idle, activity: 'waiting' }))

    noWords()
    expect(screen.getByRole('img', { name: 'Session running' })).toBeTruthy()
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

describe('SessionRow sessions another workspace started', () => {
  const started: SessionResponse = {
    id: 'infra-1',
    title: 'Orders table',
    workspace: '/r/infra',
    created_at: '2026-09-01T10:05:00Z',
    updated_at: null,
    agent_name: 'code',
    sent_from: { session_id: 'origin', workspace: '/r/app', title: 'Orders API' },
  }

  it('marks it, and the mark opens the sender', () => {
    const calls: [SessionResponse, string][] = []
    const onSelect = (selected: SessionResponse, path: string) => { calls.push([selected, path]) }
    render(row(() => {}, started, { isCurrent: false, path: '/r/infra', onSessionSelect: onSelect }))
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

  it('shows no mark on a session nothing sent', () => {
    render(row(() => {}, { ...started, sent_from: undefined }))
    expect(document.querySelector('[data-sent-from]')).toBeNull()
  })

  // Sidebar rows take no row keys: rename and delete go through the menu.
  it('ignores F2, Delete and Shift+F10 on a row', () => {
    const onEdit = mock(() => {})
    const onDelete = mock(() => {})
    const onMenu = mock(() => {})
    render(row(() => {}, started, { isCurrent: false, onSessionEdit: onEdit, onSessionDelete: onDelete, onSessionContextActions: onMenu }))
    const sessionRow = screen.getByRole('button', { name: /^Orders table/ })

    fireEvent.keyDown(sessionRow, { key: 'F2' })
    fireEvent.keyDown(sessionRow, { key: 'Delete' })
    fireEvent.keyDown(sessionRow, { key: 'F10', shiftKey: true })
    expect(onEdit).not.toHaveBeenCalled()
    expect(onDelete).not.toHaveBeenCalled()
    expect(onMenu).not.toHaveBeenCalled()
  })
})

describe('SessionRow meta slot', () => {
  const DAY = 24 * 60 * 60 * 1000
  const lastUsed = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString()
  const created = new Date(Date.now() - 30 * DAY).toISOString()
  const idle: SessionResponse = { ...lead, created_at: created, last_message_at: lastUsed }
  const tooltipOf = (container: HTMLElement) => container.querySelector('[data-sidebar-session]')?.getAttribute('title') ?? ''

  it('names its folder beside the age, and keeps the workspace in the tooltip', () => {
    const { container } = render(row(() => {}, idle, { checkoutName: 'task-a', contextLabel: 'acme', isCurrent: false }))

    expect(screen.getByText('3h')).toBeTruthy()
    expect(container.querySelector('[data-checkout-tag]')?.textContent).toBe('task-a')
    expect(container.querySelector('[data-context-label]')).toBeNull()
    expect(tooltipOf(container)).toContain('acme')
    // The folder can be a subfolder, so it is not called a worktree.
    expect(tooltipOf(container)).toContain('task-a')
    expect(tooltipOf(container)).not.toContain('worktree')
    // Assistive tech still hears where it is.
    expect(screen.getByText(', in task-a')).toBeTruthy()
    expect(screen.getByText(', in acme')).toBeTruthy()
  })

  it('keeps the folder name on hover and on touch, opens from it, and hides it with "Show details" off', () => {
    const { container, rerender } = render(row(() => {}, idle, { checkoutName: 'task-a' }))
    const tag = () => container.querySelector('[data-checkout-tag]') as HTMLElement
    expect(tag().className).not.toContain('hidden')
    expect(tag().closest('[data-sidebar-session]')).toBeTruthy()

    rerender(row(() => {}, idle, { checkoutName: 'task-a', showDetails: false }))
    expect(tag()).toBeNull()
  })

  it('keeps the ! on a waiting row named by its workspace (Pinned, the Status view), with the state in the tooltip', () => {
    const { container } = render(row(() => {}, { ...idle, needs_input: true }, { checkoutName: 'task-a', contextLabel: 'acme' }))

    expect(screen.getByRole('img', { name: 'Session needs your input' }).textContent).toBe('!')
    expect(screen.queryByText('Needs you')).toBeNull()
    expect(screen.getByText('3h')).toBeTruthy()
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
  const idle: SessionResponse = lead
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

describe('SessionRow draft mark', () => {
  afterEach(() => {
    composerDrafts.delete('lead')
  })

  it('shows Draft in place of the age while unsent text waits in the session', () => {
    const { container } = render(row(() => {}, lead, { isCurrent: false }))
    expect(container.querySelector('[data-draft-mark]')).toBeNull()

    act(() => composerDrafts.set('lead', { value: 'also check the PATH\nsecond line' }))
    expect(container.querySelector('[data-draft-mark]')?.textContent).toBe('Draft')
    // Amber means "needs you", and a draft does not.
    expect(container.querySelector('[data-draft-mark]')?.className).not.toContain('orange')
    const button = container.querySelector('[data-sidebar-session]')
    expect(button?.getAttribute('title')).toContain('Draft: also check the PATH')
    expect(button?.textContent).toContain(', draft: also check the PATH')

    // Sending or clearing the box deletes the draft, and the age comes back.
    act(() => composerDrafts.delete('lead'))
    expect(container.querySelector('[data-draft-mark]')).toBeNull()
  })

  it('marks nothing on the open session: its draft is on screen', () => {
    composerDrafts.set('lead', { value: 'typing here' })
    const { container } = render(row(() => {}, lead, { isCurrent: true }))
    expect(container.querySelector('[data-draft-mark]')).toBeNull()
    expect(container.querySelector('[data-sidebar-session]')?.getAttribute('title')).not.toContain('Draft')
  })

  it('ignores a draft of only spaces', () => {
    composerDrafts.set('lead', { value: '  \n ' })
    const { container } = render(row(() => {}, lead, { isCurrent: false }))
    expect(container.querySelector('[data-draft-mark]')).toBeNull()
  })

  it('marks the open session on the phone’s Sessions screen, which covers its chat', () => {
    composerDrafts.set('lead', { value: 'typing here' })
    const { container } = render(
      <SidebarPageContext.Provider value={{ active: true }}>{row(() => {}, lead, { isCurrent: true })}</SidebarPageContext.Provider>,
    )
    expect(container.querySelector('[data-draft-mark]')?.textContent).toBe('Draft')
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
