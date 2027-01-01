/**
 * The approval card: what it says about the waiting call, and each answer
 * posted once to the server.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import { getPlatform } from '@/hooks/use-platform'
import { ariaChord, formatChord } from '@/lib/keyboard/chord'
import { _resetKeyboardForTests } from '@/lib/keyboard/dispatcher'

// The card hints the key only where a keyboard exists.
let phone = false
mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => phone }))

const { ApprovalCard } = await import('@/components/Approval/ApprovalCard')
const { approvalTitle } = await import('@/components/Approval/approval-content')
const { approvalAnswerMachine, CHOOSING } = await import('@/components/Approval/approval-answer-state')
import type { ApprovalCard as Card } from '@/stores/useApprovalStore'

const MOD = getPlatform().os === 'macos' ? { metaKey: true } : { ctrlKey: true }

function sendEnter(target: EventTarget, init: KeyboardEventInit = {}): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...MOD, ...init }))
}

const REAL_FETCH = globalThis.fetch
let posts: { url: string; body: unknown }[] = []
let reply: () => Response = () => new Response(JSON.stringify({ outcome: 'allowed', rule: null, rule_error: null }))

const card = (over: Partial<Card> = {}): Card => ({
  approvalId: 'a1',
  sessionId: 's1',
  toolCallId: 'c1',
  inScript: false,
  agent: 'code',
  tool: 'shell',
  subject: 'git push origin main --tags',
  arguments: { command: 'git push origin main --tags' },
  reasons: [{ kind: 'rule', rule: 'shell: git push *: ask' }],
  alwaysRule: 'shell: git push *',
  waiting: 0,
  ...over,
})

beforeEach(() => {
  posts = []
  phone = false
  reply = () => new Response(JSON.stringify({ outcome: 'allowed', rule: null, rule_error: null }))
  globalThis.fetch = mock((...args: unknown[]) => {
    const [input, init] = args as [unknown, RequestInit | undefined]
    posts.push({ url: String(input), body: init?.body ? JSON.parse(String(init.body)) : null })
    return Promise.resolve(reply())
  }) as unknown as typeof fetch
})
afterEach(() => {
  cleanup()
  _resetKeyboardForTests()
  globalThis.fetch = REAL_FETCH
})

describe('ApprovalCard', () => {
  it('leaves announcing the card to RunStatusAnnouncer, so it is said once', () => {
    const { container } = render(<ApprovalCard card={card()} onReply={() => {}} />)
    expect(container.querySelectorAll('[aria-live], [role="status"], [role="alert"]')).toHaveLength(0)
  })

  it('says what waits, why, and what Always allow adds', () => {
    render(<ApprovalCard card={card({ waiting: 2 })} onReply={() => {}} />)
    expect(screen.getByText('Allow shell command?')).toBeTruthy()
    expect(screen.getByText('2 more waiting')).toBeTruthy()
    expect(document.querySelector('[data-approval-subject]')?.textContent).toBe('git push origin main --tags')
    expect(screen.getByText('Why: your rule shell: git push *: ask')).toBeTruthy()
    expect(screen.getByText('allow shell: git push *')).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Approval needed: shell' })).toBeTruthy()
  })

  it('folds the why and the rule Always allow adds into one closed Details row', () => {
    render(<ApprovalCard card={card()} onReply={() => {}} />)
    const details = screen.getByText('Details').closest('details') as HTMLDetailsElement
    expect(details.open).toBe(false)
    expect(details.contains(screen.getByText('Why: your rule shell: git push *: ask'))).toBe(true)
    expect(details.contains(screen.getByText('allow shell: git push *'))).toBe(true)
    // The actions stay in view beside it.
    expect(screen.getByRole('button', { name: 'Always allow' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeTruthy()
  })

  it('has no Details row when there is nothing to say', () => {
    render(<ApprovalCard card={card({ reasons: [], alwaysRule: null })} onReply={() => {}} />)
    expect(screen.queryByText('Details')).toBeNull()
  })

  it('posts Allow once once for a double tap', async () => {
    render(<ApprovalCard card={card()} onReply={() => {}} />)
    const allow = screen.getByRole('button', { name: 'Allow once' })
    await act(async () => {
      fireEvent.click(allow)
      fireEvent.click(allow)
    })
    expect(posts).toHaveLength(1)
    expect(posts[0].url.endsWith('/agent/s1/approval/a1')).toBe(true)
    expect(posts[0].body).toEqual({ decision: 'allow_once' })
  })

  it('posts Always allow', async () => {
    render(<ApprovalCard card={card()} onReply={() => {}} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Always allow' })) })
    expect(posts[0].body).toEqual({ decision: 'always_allow' })
  })

  it('denies with the reason typed', async () => {
    render(<ApprovalCard card={card()} onReply={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Deny…' }))
    fireEvent.change(screen.getByLabelText('Tell the agent why (optional)'), { target: { value: '  Not on main.  ' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Deny' })) })
    expect(posts[0].body).toEqual({ decision: 'deny', reason: 'Not on main.' })
  })

  it('Back from the reason posts nothing', () => {
    render(<ApprovalCard card={card()} onReply={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Deny…' }))
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeTruthy()
    expect(posts).toHaveLength(0)
  })

  it('says when the command cannot be checked from its text', () => {
    render(<ApprovalCard card={card({ alwaysRule: null, reasons: [{ kind: 'unclear' }] })} onReply={() => {}} />)
    expect(screen.getByText(/Why: it runs something your rules can't check from its text/)).toBeTruthy()
  })

  it('a card a plugin asked for has no Always allow', () => {
    render(<ApprovalCard card={card({ alwaysRule: null, reasons: [{ kind: 'plugin', plugin: 'mailguard', reason: 'Sends email' }] })} onReply={() => {}} />)
    expect(screen.queryByRole('button', { name: 'Always allow' })).toBeNull()
    expect(screen.getByText('Why: plugin mailguard: Sends email')).toBeTruthy()
  })

  it('says when another device answered first', async () => {
    reply = () => new Response(JSON.stringify({ detail: 'Already answered, or no longer waiting.' }), { status: 409 })
    render(<ApprovalCard card={card()} onReply={() => {}} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow once' })) })
    expect(screen.getByRole('alert').textContent).toBe('Already answered on another device.')
  })

  it('shows what a connector would be sent, at once, and names the tool once', () => {
    render(<ApprovalCard card={card({ tool: 'mcp', subject: 'gmail / send_email', arguments: { action: 'call', server: 'gmail', tool: 'send_email', arguments: { to: 'team@example.com', cc: '', tags: ['a', 'b'] } } })} onReply={() => {}} />)
    expect(screen.getAllByText(/gmail \/ send_email/)).toHaveLength(1)
    const terms = screen.getAllByRole('term').map((term) => term.textContent)
    const values = screen.getAllByRole('definition').map((value) => value.textContent)
    expect(terms).toEqual(['to', 'cc', 'tags'])
    expect(values).toEqual(['team@example.com', 'empty', JSON.stringify(['a', 'b'], null, 2)])
    expect(screen.queryByRole('button', { name: 'Show all' })).toBeNull()
  })

  it('shows a patch itself under its files', () => {
    const patch_text = '*** Begin Patch\n*** Delete File: a.rs\n*** End Patch'
    render(<ApprovalCard card={card({ tool: 'patch', subject: 'delete a.rs', arguments: { patch_text } })} onReply={() => {}} />)
    expect(document.querySelector('[data-approval-subject]')?.textContent).toBe('delete a.rs')
    expect(screen.getByRole('definition').textContent).toBe(patch_text)
  })

  it('folds a long value, says it goes on, and opens it whole', () => {
    const body = Array.from({ length: 10 }, (_, i) => `line ${i}`).join('\n')
    render(<ApprovalCard card={card({ tool: 'mcp', subject: 'gmail / send_email', arguments: { arguments: { body } } })} onReply={() => {}} />)
    expect(screen.getByRole('definition').textContent).toBe(`${body.split('\n').slice(0, 6).join('\n')} …`)
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }))
    expect(screen.getByRole('definition').textContent).toBe(body)
    expect(screen.queryByRole('button', { name: 'Show all' })).toBeNull()
  })

  it('makes allowing the one strong button, and no answer red', () => {
    render(<ApprovalCard card={card()} onReply={() => {}} />)
    const variants = screen.getAllByRole('button').map((button) => button.getAttribute('data-variant'))
    expect(variants).toEqual(['quiet', 'secondary', 'secondary', 'primary'])
  })

  it('highlights a shell command as the shell row does, and keeps its text whole', () => {
    const command = 'export NODE_ENV=production && bun run build'
    render(<ApprovalCard card={card({ subject: command, arguments: { command } })} onReply={() => {}} />)
    const subject = document.querySelector('[data-approval-subject]') as HTMLElement
    expect(subject.querySelector('code .th-keyword')?.textContent).toBe('export')
    expect(subject.textContent).toBe(command)
  })

  it('highlights only what it shows of a long command, and all of it after Show all', () => {
    const command = Array.from({ length: 10 }, (_, i) => `echo ${i}`).join('\n')
    render(<ApprovalCard card={card({ subject: command, arguments: { command } })} onReply={() => {}} />)
    const subject = () => document.querySelector('[data-approval-subject]') as HTMLElement
    expect(subject().textContent).toBe(`${command.split('\n').slice(0, 6).join('\n')} …`)
    expect(subject().querySelector('code .th-token')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }))
    expect(subject().textContent).toBe(command)
  })

  it('leaves the subject of any other call as plain text', () => {
    render(<ApprovalCard card={card({ tool: 'patch', subject: 'update src/a.rs\nmove to src/b.rs', arguments: null })} onReply={() => {}} />)
    const subject = document.querySelector('[data-approval-subject]') as HTMLElement
    expect(subject.querySelector('code')).toBeNull()
    expect(subject.textContent).toBe('update src/a.rs\nmove to src/b.rs')
  })

  it('titles each kind of call', () => {
    expect(approvalTitle({ tool: 'shell', subject: 'ls' })).toBe('Allow shell command?')
    expect(approvalTitle({ tool: 'mcp', subject: 'gmail / send_email' })).toBe('Allow gmail / send_email?')
    expect(approvalTitle({ tool: 'web_fetch', subject: 'https://x' })).toBe('Allow web_fetch?')
  })
})

describe('ApprovalCard keys', () => {
  it('moves focus to Allow once on the first ⌘↵ and sends nothing', () => {
    render(<ApprovalCard card={card()} onReply={() => {}} />)
    act(() => { sendEnter(document.body) })
    expect(posts).toHaveLength(0)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Allow once' }))
  })

  it('sends allow_once on the second ⌘↵, made while Allow once is focused', async () => {
    render(<ApprovalCard card={card()} onReply={() => {}} />)
    const allow = screen.getByRole('button', { name: 'Allow once' })
    act(() => { sendEnter(document.body) })
    expect(posts).toHaveLength(0)
    await act(async () => { sendEnter(allow) })
    expect(posts).toHaveLength(1)
    expect(posts[0].url.endsWith('/agent/s1/approval/a1')).toBe(true)
    expect(posts[0].body).toEqual({ decision: 'allow_once' })
  })

  it('gives a replacement approval its own two presses', () => {
    const { rerender } = render(<ApprovalCard key="a1" card={card()} onReply={() => {}} />)
    act(() => { sendEnter(screen.getByRole('button', { name: 'Allow once' })) })
    expect(posts).toHaveLength(0)
    // The queue moves on: the slot keys the card by approval id, so the
    // replacement is a new card that has not been read or focused yet.
    rerender(<ApprovalCard key="a2" card={card({ approvalId: 'a2' })} onReply={() => {}} />)
    act(() => { sendEnter(document.body) })
    expect(posts).toHaveLength(0)
    act(() => { sendEnter(screen.getByRole('button', { name: 'Allow once' })) })
    expect(posts).toHaveLength(1)
    expect(posts[0].url.endsWith('/agent/s1/approval/a2')).toBe(true)
  })

  it('hints the key while Allow once is focused, and never on a phone', () => {
    const { os } = getPlatform()
    const hint = () => screen.queryByText(`${formatChord({ key: 'Enter', mod: true }, os)} again to allow`)
    render(<ApprovalCard card={card()} onReply={() => {}} />)
    expect(hint()).toBeNull()
    const allow = screen.getByRole('button', { name: 'Allow once' })
    act(() => { allow.focus() })
    expect(hint() !== null).toBe(true)
    // The button names its key, and the hint reaches a screen reader with it.
    expect(allow.getAttribute('aria-keyshortcuts')).toBe(ariaChord({ key: 'Enter', mod: true }, os))
    expect(allow.getAttribute('aria-describedby')).toBe(hint()?.id)
    act(() => { allow.blur() })
    expect(hint()).toBeNull()
    expect(allow.getAttribute('aria-describedby')).toBeNull()
    phone = true
    cleanup()
    render(<ApprovalCard card={card()} onReply={() => {}} />)
    act(() => { screen.getByRole('button', { name: 'Allow once' }).focus() })
    expect(hint()).toBeNull()
  })

  it('drops the hint when the actions row swaps Allow once away', () => {
    const { os } = getPlatform()
    render(<ApprovalCard card={card()} onReply={() => {}} />)
    const allow = screen.getByRole('button', { name: 'Allow once' })
    act(() => { allow.focus() })
    expect(screen.getByText(`${formatChord({ key: 'Enter', mod: true }, os)} again to allow`)).toBeTruthy()
    // Deny… swaps the actions row: Allow once unmounts, and removing a
    // focused button fires no blur, so the focus state has to go with it.
    fireEvent.click(screen.getByRole('button', { name: 'Deny…' }))
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.queryByText(/again to allow/)).toBeNull()
  })
})

describe('approval answer machine', () => {
  it('moves as its table says', () => {
    const t = (s: Parameters<typeof approvalAnswerMachine.transition>[0], e: Parameters<typeof approvalAnswerMachine.transition>[1]) => approvalAnswerMachine.transition(s, e)
    expect(t(CHOOSING, { type: 'explain' })).toEqual({ kind: 'explaining' })
    expect(t({ kind: 'explaining' }, { type: 'back' })).toEqual(CHOOSING)
    expect(t(CHOOSING, { type: 'send', decision: 'allow_once' })).toEqual({ kind: 'sending', decision: 'allow_once' })
    expect(t({ kind: 'explaining' }, { type: 'send', decision: 'deny' })).toEqual({ kind: 'sending', decision: 'deny' })
    expect(t({ kind: 'sending', decision: 'deny' }, { type: 'failed', message: 'x' })).toEqual({ kind: 'choosing', error: 'x' })
    expect(t({ kind: 'sending', decision: 'deny' }, { type: 'settled' })).toEqual(CHOOSING)
  })

  it('refuses a second send while one is in flight', () => {
    expect(approvalAnswerMachine.can({ kind: 'sending', decision: 'allow_once' }, { type: 'send', decision: 'allow_once' })).toBe(false)
  })
})
