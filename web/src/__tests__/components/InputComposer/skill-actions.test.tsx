/**
 * A skill's actions in the composer: after `/design ` a second list
 * offers what the skill can do, read from its Commands table. No row is
 * highlighted until the user types or presses ↓, so a bare Enter still sends
 * `/design`; Escape closes the list and keeps the text.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))
mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => false }))
mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => false }))
mock.module('@/hooks/use-platform', () => ({
  usePlatform: () => ({ isTauri: false, os: 'macos', isMacOverlay: false }),
  getPlatform: () => ({ isTauri: false, os: 'macos', isMacOverlay: false }),
}))

import { InputComposer } from '@/components/InputComposer'
import type { SlashCommand } from '@/components/InputComposer/commands'

afterEach(cleanup)

const COMMANDS: SlashCommand[] = [
  { id: 'new', label: 'New chat', description: 'Start a fresh agent conversation' },
  {
    id: 'design',
    label: 'design',
    displayName: 'design',
    insertText: 'design',
    description: 'Design UI',
    category: 'skill',
    keepInputOpen: true,
    actions: [
      { name: 'shape', args: '[feature]', description: 'Plan UX/UI before writing code', group: 'Build' },
      { name: 'audit', args: '[target]', description: 'Technical quality checks', group: 'Evaluate' },
      { name: 'polish', args: '[target]', description: 'Final quality pass before shipping', group: 'Refine' },
    ],
  },
]

function setup() {
  const sent: string[] = []
  const onSubmit = mock((...args: unknown[]) => { sent.push(String(args[0])) })
  const user = userEvent.setup()
  render(<InputComposer onSubmit={onSubmit} slashCommands={COMMANDS} />)
  const input = screen.getByLabelText('Message input') as HTMLTextAreaElement
  return { user, input, onSubmit, sent }
}

const actionList = () => screen.queryByRole('listbox', { name: 'design actions' })
const options = () => screen.getAllByRole('option')

describe("a skill's actions after /name", () => {
  it('opens after picking the skill, grouped, with no row highlighted', async () => {
    const { user, input } = setup()
    await user.type(input, '/desi{Enter}')
    expect(input.value).toBe('/design ')
    expect(actionList()).not.toBeNull()
    expect(options().map((o) => o.textContent)).toEqual([
      'shape [feature]Plan UX/UI before writing code',
      'audit [target]Technical quality checks',
      'polish [target]Final quality pass before shipping',
    ])
    expect(actionList()!.textContent).toContain('Evaluate')
    expect(options().some((o) => o.getAttribute('aria-selected') === 'true')).toBe(false)
  })

  it('leaves the caret alone when keys arrive before the pick settles', async () => {
    const { user, input } = setup()
    const frames: FrameRequestCallback[] = []
    const raf = window.requestAnimationFrame
    window.requestAnimationFrame = (cb) => frames.push(cb)
    try {
      await user.type(input, '/desi{Enter}po')
      for (const cb of frames.splice(0)) cb(0)
    } finally {
      window.requestAnimationFrame = raf
    }
    expect(input.value).toBe('/design po')
    expect(input.selectionStart).toBe('/design po'.length)
  })

  it('narrows as you type, and Enter fills in the action', async () => {
    const { user, input, onSubmit } = setup()
    await user.type(input, '/design po')
    expect(options().map((o) => o.textContent?.split(' ')[0])).toEqual(['polish'])
    expect(options()[0].getAttribute('aria-selected')).toBe('true')
    await user.keyboard('{Enter}')
    expect(input.value).toBe('/design polish ')
    expect(actionList()).toBeNull()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('sends a bare /design on Enter before anything is typed', async () => {
    const { user, input, onSubmit, sent } = setup()
    await user.type(input, '/design ')
    expect(actionList()).not.toBeNull()
    await user.keyboard('{Enter}')
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(sent[0].trim()).toBe('/design')
  })

  it('lets ↓ choose a row, and a click fill it in', async () => {
    const { user, input } = setup()
    await user.type(input, '/design ')
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(options()[1].getAttribute('aria-selected')).toBe('true')
    await user.click(options()[2])
    expect(input.value).toBe('/design polish ')
  })

  it('closes on Escape and keeps the text', async () => {
    const { user, input } = setup()
    await user.type(input, '/design au')
    await user.keyboard('{Escape}')
    expect(actionList()).toBeNull()
    expect(input.value).toBe('/design au')
    await user.type(input, 'd')
    expect(actionList()).not.toBeNull()
  })

  it('offers nothing for a skill without actions or once the action is chosen', async () => {
    const { user, input } = setup()
    await user.type(input, '/new ')
    expect(screen.queryByRole('listbox')).toBeNull()
    await user.clear(input)
    await user.type(input, '/design polish x')
    expect(screen.queryByRole('listbox')).toBeNull()
  })
})
