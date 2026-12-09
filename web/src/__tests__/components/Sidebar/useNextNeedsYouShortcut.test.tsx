/**
 * ⌘J (redesign 5.5): the next chat in Needs you, from any project, landing
 * on its question. Pressed again it moves on, in the order Needs you lists
 * them, and wraps.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, waitFor } from '@testing-library/react'

const navigate = mock(async (_to: unknown) => {})
let pathname = '/'
const router = { navigate, state: { location: { get pathname() { return pathname } } } }
mock.module('@tanstack/react-router', () => ({ useRouter: () => router }))

import { getPlatform } from '@/hooks/use-platform'
import { _resetKeyboardForTests } from '@/lib/keyboard/dispatcher'
import { nextNeedsYouSessionId } from '@/lib/desktop-commands'
import { queryClient } from '@/lib/query-client'
import { queryKeys } from '@/queries/keys'
import { useNextNeedsYouShortcut } from '@/components/Sidebar/useNextNeedsYouShortcut'

const MOD = getPlatform().os === 'macos' ? { metaKey: true } : { ctrlKey: true }
const pressJ = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', code: 'KeyJ', bubbles: true, cancelable: true, ...MOD }))

function waiting(sessions: Array<{ id: string; workspace: string }>) {
  queryClient.setQueryData(queryKeys.session.sessions.active(), {
    pages: [{
      data: sessions.map(({ id, workspace }) => ({ id, title: id, agent_name: 'lead', created_at: null, updated_at: null, workspace, running: true, needs_input: true })),
      next_cursor: null,
      has_more: false,
    }],
    pageParams: [null],
  })
}

function Harness() {
  useNextNeedsYouShortcut()
  return null
}

const opened = () => navigate.mock.calls.map(([to]) => (to as { params: { sessionId: string } }).params.sessionId)

beforeEach(() => {
  _resetKeyboardForTests()
  navigate.mockClear()
  pathname = '/'
})

afterEach(() => {
  cleanup()
  queryClient.clear()
  document.body.innerHTML = ''
})

describe('⌘J: the next session that needs you', () => {
  it('cycles through two waiting sessions in different projects', () => {
    waiting([{ id: 'checkout', workspace: '/work/storefront' }, { id: 'toggle', workspace: '/work/docs-site' }])
    render(<Harness />)

    pressJ()
    pathname = '/checkout'
    pressJ()
    pathname = '/toggle'
    pressJ()

    expect(opened()).toEqual(['checkout', 'toggle', 'checkout'])
  })

  it('lands on its question: focus goes into the question once it shows', async () => {
    waiting([{ id: 'checkout', workspace: '/work/storefront' }])
    render(<Harness />)

    pressJ()
    // The chat's question takes the composer's place once the chat loads.
    const pinned = document.createElement('div')
    pinned.setAttribute('data-question-pinned', '')
    const first = document.createElement('button')
    first.textContent = 'Yes'
    pinned.append(first)
    document.body.append(pinned)

    await waitFor(() => expect(document.activeElement).toBe(first))
  })

  it('puts focus back when the session draws its question again as it loads', async () => {
    waiting([{ id: 'checkout', workspace: '/work/storefront' }])
    render(<Harness />)
    const pin = () => {
      const pinned = document.createElement('div')
      pinned.setAttribute('data-question-pinned', '')
      const field = document.createElement('input')
      pinned.append(field)
      document.body.append(pinned)
      return { pinned, field }
    }

    pressJ()
    const first = pin()
    await waitFor(() => expect(document.activeElement).toBe(first.field))
    first.pinned.remove()
    const again = pin()
    await waitFor(() => expect(document.activeElement).toBe(again.field))
  })

  it('does nothing when no session needs you', () => {
    waiting([])
    render(<Harness />)
    pressJ()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('moves on in the list order, not back to the first', () => {
    const sessions = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    expect(nextNeedsYouSessionId(sessions, 'b')).toBe('c')
    expect(nextNeedsYouSessionId(sessions, 'c')).toBe('a')
    expect(nextNeedsYouSessionId(sessions, null)).toBe('a')
  })
})
