import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { useEffect, useRef, useState } from 'react'
import type React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useStrandedFocusGuard, useStartInComposer } from '@/hooks/use-dock-focus'
import { fakeMatchMedia } from '@/__tests__/helpers/comp-nz/module-stubs'
import { installVimModeBindings } from '@/lib/keyboard/vim-bindings'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'
import {
  cleanupSidebarHarness,
  deleteSessionMutate,
  fx,
  navigate,
  renderSidebarForSessions,
  resetSidebarHarness,
  settleWorkspaceTree,
} from './harness'

let setShellSession: ((sessionId: string) => void) | null = null

/**
 * The sidebar beside a transcript and composer, with the app's real focus
 * rules: a session switch starts in the composer when focus is stranded.
 */
function SessionStepShell({ list: List, initial }: {
  list: React.ComponentType<{ currentSessionId?: string; workspace?: string | null }>
  initial: string
}) {
  const [sessionId, setSessionId] = useState(initial)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    setShellSession = setSessionId
    return () => { setShellSession = null }
  }, [])
  const focusComposer = () => composerRef.current?.focus()
  useStrandedFocusGuard(true, focusComposer)
  useStartInComposer(true, sessionId, focusComposer)
  return (
    <>
      <List currentSessionId={sessionId} workspace="/repo/project" />
      <div data-focus-region="transcript" data-region-self="" tabIndex={-1} aria-label="Transcript">
        <p>Stub reply (chat): {sessionId}</p>
      </div>
      <div data-focus-region="composer">
        <textarea ref={composerRef} aria-label="Composer" />
      </div>
    </>
  )
}

describe('Sidebar row keys', () => {
  beforeEach(resetSidebarHarness)
  afterEach(cleanupSidebarHarness)

  describe('keyboard', () => {
    const twoSessions = () => {
      fx.sessionsData = ['First', 'Second'].map((title, i) => ({
        id: `session-${i + 1}`,
        title,
        agent_name: 'lead',
        created_at: `2026-05-1${3 - i}T00:00:00Z`,
        updated_at: `2026-05-1${3 - i}T00:00:00Z`,
        mode: 'coding',
        workspace: '/repo/project',
      }))
      fx.workspaceSessionsData = fx.sessionsData
    }
    const frame = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    const row = (title: string) =>
      Array.from(document.querySelectorAll<HTMLElement>('[data-sidebar-session]')).find((el) => el.textContent?.includes(title))!
    /** A key press whose keycap is exactly ``key`` (Shift+letter gives an uppercase key). */
    const pressKey = (key: string, shiftKey = /^[A-Z]$/.test(key)) => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key, shiftKey })
    }

    it('keeps every row and its actions in Tab order', async () => {
      twoSessions()
      await renderSidebarForSessions('session-1')
      await frame()
      expect(row('First').getAttribute('aria-current')).toBe('page')
      for (const el of [
        row('First'),
        row('Second'),
        screen.getByLabelText('Open workspace project'),
        screen.getByLabelText('More actions for First'),
        screen.getByLabelText('Actions for project'),
      ]) expect(el.tabIndex).toBe(0)
      // The chevron is a pointer target; ←/→ on the name fold from the keyboard.
      expect(screen.getByLabelText('Collapse workspace project').tabIndex).toBe(-1)
    })

    it('climbs and folds the workspace with Left/Right', async () => {
      const user = userEvent.setup()
      twoSessions()
      await renderSidebarForSessions('session-1')
      row('Second').focus()
      await user.keyboard('{ArrowLeft}')
      const header = screen.getByLabelText('Open workspace project')
      expect(document.activeElement).toBe(header)
      expect(header.getAttribute('aria-description')).toBe('Expanded')
      await user.keyboard('{ArrowLeft}')
      expect(header.getAttribute('aria-description')).toBe('Collapsed')
      expect(screen.getByLabelText('Expand workspace project').getAttribute('aria-expanded')).toBe('false')
      await user.keyboard('{ArrowRight}')
      expect(header.getAttribute('aria-description')).toBe('Expanded')
      expect(document.activeElement).toBe(header)
    })

    it('ignores F2, Delete, ⌘⌫ and Shift+F10 on a session row', async () => {
      const user = userEvent.setup()
      twoSessions()
      await renderSidebarForSessions('session-1')
      row('Second').focus()
      await user.keyboard('{Shift>}{F10}{/Shift}')
      await user.keyboard('{ContextMenu}')
      expect(screen.queryByRole('menu')).toBeNull()
      await user.keyboard('{F2}')
      expect(screen.queryByLabelText('Session title')).toBeNull()
      await user.keyboard('{Delete}')
      await user.keyboard('{Meta>}{Backspace}{/Meta}')
      await user.keyboard('{Control>}{Backspace}{/Control}')
      expect(deleteSessionMutate).not.toHaveBeenCalled()
    })

    it('ignores Shift+F10 on a workspace row', async () => {
      const user = userEvent.setup()
      twoSessions()
      await renderSidebarForSessions('session-1')
      screen.getByLabelText('Open workspace project').focus()
      await user.keyboard('{Shift>}{F10}{/Shift}')
      expect(screen.queryByRole('menu')).toBeNull()
    })

    it('moves between rows with Up/Down and jumps with Home/End', async () => {
      const user = userEvent.setup()
      twoSessions()
      await renderSidebarForSessions('session-1')
      const header = screen.getByLabelText('Open workspace project')
      header.focus()

      await user.keyboard('{ArrowDown}')
      expect(document.activeElement).toBe(row('First'))
      await user.keyboard('{ArrowDown}')
      expect(document.activeElement).toBe(row('Second'))
      await user.keyboard('{ArrowUp}')
      expect(document.activeElement).toBe(row('First'))
      await user.keyboard('{End}')
      expect(document.activeElement).toBe(row('Second'))
      await user.keyboard('{Home}')
      const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-sidebar-session], [data-sidebar-workspace]'))
      expect(document.activeElement).toBe(rows[0])
    })

    it('enters an expanded workspace with Right, like a tree', async () => {
      const user = userEvent.setup()
      twoSessions()
      await renderSidebarForSessions('session-1')
      const header = screen.getByLabelText('Open workspace project')
      header.focus()
      await user.keyboard('{ArrowRight}')
      expect(document.activeElement).toBe(row('First'))
    })

    it('moves, climbs, opens and enters with j k h l and Enter while Vim mode is on', async () => {
      const user = userEvent.setup()
      twoSessions()
      useDisplayPrefsStore.setState({ vimMode: true })
      const dispose = installVimModeBindings()
      try {
        await renderSidebarForSessions('session-1')
        const header = screen.getByLabelText('Open workspace project')
        header.focus()
        await user.keyboard('j')
        expect(document.activeElement).toBe(row('First'))
        await user.keyboard('j')
        expect(document.activeElement).toBe(row('Second'))
        await user.keyboard('k')
        expect(document.activeElement).toBe(row('First'))
        await user.keyboard('h')
        expect(document.activeElement).toBe(header)
        // h on an open group folds it; l opens it again, and l again enters it.
        await user.keyboard('h')
        expect(header.getAttribute('aria-description')).toBe('Collapsed')
        await user.keyboard('l')
        expect(header.getAttribute('aria-description')).toBe('Expanded')
        await user.keyboard('l')
        expect(document.activeElement).toBe(row('First'))
        // Enter opens the focused row.
        await user.keyboard('j')
        await user.keyboard('{Enter}')
        expect(navigate).toHaveBeenCalledWith({ to: '/$sessionId', params: { sessionId: 'session-2' } })
      } finally {
        dispose()
        useDisplayPrefsStore.setState({ vimMode: false })
      }
    })

    const threeSessions = () => {
      fx.sessionsData = ['First', 'Second', 'Third'].map((title, i) => ({
        id: `session-${i + 1}`,
        title,
        agent_name: 'lead',
        created_at: `2026-05-1${3 - i}T00:00:00Z`,
        updated_at: `2026-05-1${3 - i}T00:00:00Z`,
        mode: 'coding',
        workspace: '/repo/project',
      }))
      fx.workspaceSessionsData = fx.sessionsData
    }

    it('moves to the previous and next session with H and L through the session switcher from any area', async () => {
      threeSessions()
      useDisplayPrefsStore.setState({ vimMode: true })
      const dispose = installVimModeBindings()
      try {
        await renderSidebarForSessions('session-2')
        row('Second').focus()
        pressKey('L')
        expect(navigate).toHaveBeenLastCalledWith({ to: '/$sessionId', params: { sessionId: 'session-3' } })
        pressKey('H')
        expect(navigate).toHaveBeenLastCalledWith({ to: '/$sessionId', params: { sessionId: 'session-1' } })
        // Focus stays where it was: the next key still reaches the key gate.
        expect(document.activeElement).toBe(row('Second'))
        // From another area the same keys step the same list.
        const transcript = document.createElement('button')
        transcript.setAttribute('data-focus-region', 'transcript')
        transcript.textContent = 'Reading'
        document.body.appendChild(transcript)
        transcript.focus()
        pressKey('L')
        expect(navigate).toHaveBeenLastCalledWith({ to: '/$sessionId', params: { sessionId: 'session-3' } })
        expect(document.activeElement).toBe(transcript)
      } finally {
        dispose()
        useDisplayPrefsStore.setState({ vimMode: false })
      }
    })

    it('puts focus back in the transcript after H or L so the next key steps again without clicking the composer', async () => {
      threeSessions()
      useDisplayPrefsStore.setState({ vimMode: true })
      navigate.mockImplementation(((options: { params?: { sessionId?: string } }) => {
        const next = options?.params?.sessionId
        if (next) setShellSession?.(next)
      }) as never)
      const originalMatchMedia = window.matchMedia
      const originalHasFocus = document.hasFocus.bind(document)
      window.matchMedia = fakeMatchMedia((query) => query === '(pointer: fine)')
      document.hasFocus = () => true
      const dispose = installVimModeBindings()
      try {
        const { Sidebar } = await import('@/components/Sidebar')
        const queryClient = new QueryClient()
        await act(async () => {
          render(
            <QueryClientProvider client={queryClient}>
              <SessionStepShell list={Sidebar} initial="session-2" />
            </QueryClientProvider>,
          )
          await Promise.resolve()
        })
        await settleWorkspaceTree(queryClient)
        const composer = screen.getByRole('textbox', { name: 'Composer' }) as HTMLTextAreaElement
        const transcript = screen.getByLabelText('Transcript')
        // Reading the transcript without a focused field leaves focus on the
        // page, and a session switch would start in the composer when stranded.
        act(() => {
          fireEvent.pointerDown(document.body)
          ;(document.activeElement as HTMLElement | null)?.blur()
        })
        expect(document.activeElement).toBe(document.body)

        pressKey('L')
        expect(navigate).toHaveBeenLastCalledWith({ to: '/$sessionId', params: { sessionId: 'session-3' } })
        expect(document.activeElement).toBe(transcript)

        // No click between keys: the opposite key steps back and the composer stays empty.
        pressKey('H')
        expect(navigate).toHaveBeenLastCalledWith({ to: '/$sessionId', params: { sessionId: 'session-2' } })
        expect(document.activeElement).toBe(transcript)
        pressKey('H')
        expect(navigate).toHaveBeenLastCalledWith({ to: '/$sessionId', params: { sessionId: 'session-1' } })
        expect(document.activeElement).toBe(transcript)
        expect(composer.value).toBe('')
      } finally {
        dispose()
        window.matchMedia = originalMatchMedia
        document.hasFocus = originalHasFocus
        navigate.mockReset()
        useDisplayPrefsStore.setState({ vimMode: false })
      }
    })

    it('wraps the session steps with H and L at both ends and does nothing with one session', async () => {
      threeSessions()
      useDisplayPrefsStore.setState({ vimMode: true })
      const dispose = installVimModeBindings()
      try {
        const first = (await renderSidebarForSessions('session-1'))!
        row('First').focus()
        pressKey('H')
        expect(navigate).toHaveBeenLastCalledWith({ to: '/$sessionId', params: { sessionId: 'session-3' } })
        first.unmount()
        navigate.mockClear()
        const last = (await renderSidebarForSessions('session-3'))!
        row('Third').focus()
        pressKey('L')
        expect(navigate).toHaveBeenLastCalledWith({ to: '/$sessionId', params: { sessionId: 'session-1' } })
        last.unmount()
        navigate.mockClear()
        fx.sessionsData = fx.sessionsData.slice(0, 1)
        fx.workspaceSessionsData = fx.sessionsData
        await renderSidebarForSessions('session-1')
        row('First').focus()
        pressKey('L')
        pressKey('H')
        expect(navigate).not.toHaveBeenCalled()
      } finally {
        dispose()
        useDisplayPrefsStore.setState({ vimMode: false })
      }
    })

    it('leaves H and L as typing with Vim mode off', async () => {
      threeSessions()
      await renderSidebarForSessions('session-2')
      row('Second').focus()
      pressKey('L')
      pressKey('H')
      expect(navigate).not.toHaveBeenCalled()
    })

    it('jumps to the first and last sidebar row with g g and G while Vim mode is on', async () => {
      const user = userEvent.setup()
      threeSessions()
      useDisplayPrefsStore.setState({ vimMode: true })
      const dispose = installVimModeBindings()
      try {
        await renderSidebarForSessions('session-2')
        row('Second').focus()
        await user.keyboard('g')
        await user.keyboard('g')
        const rows = () => Array.from(document.querySelectorAll<HTMLElement>('[data-sidebar-session], [data-sidebar-workspace]'))
          .filter((el) => !el.closest('[inert], [hidden]'))
        expect(document.activeElement).toBe(rows()[0])
        pressKey('G')
        expect(document.activeElement).toBe(rows().at(-1))
      } finally {
        dispose()
        useDisplayPrefsStore.setState({ vimMode: false })
      }
    })

    it('skips the rows of a folded workspace', async () => {
      const user = userEvent.setup()
      twoSessions()
      await renderSidebarForSessions('session-1')
      const header = screen.getByLabelText('Open workspace project')
      header.focus()
      await user.keyboard('{ArrowLeft}')

      await user.keyboard('{ArrowDown}')
      expect(document.activeElement === row('First') || document.activeElement === row('Second')).toBe(false)
    })

    it('leaves Up/Down alone in the rename field', async () => {
      const user = userEvent.setup()
      twoSessions()
      await renderSidebarForSessions('session-1')
      fireEvent.contextMenu(row('Second'))
      await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Rename' }))
      const input = screen.getByLabelText('Session title')
      input.focus()
      await user.keyboard('{ArrowUp}')
      expect(document.activeElement).toBe(input)
    })
  })
})
