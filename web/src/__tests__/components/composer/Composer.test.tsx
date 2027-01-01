/**
 * The docked composer and its run deck: always open in the column's flow,
 * the run chip reading ``model · Level · Account`` (``provider:model`` in its
 * tooltip), and the "+" menu.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { isOverlayOpen, plusMenuSectionOf } from '@/stores/overlay-state'
import { hoverForTooltip } from '@/__tests__/helpers/tooltip'

let mobile = false
mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => mobile, MOBILE_QUERY: '(max-width: 767px), (max-height: 580px)' }))
/** The connectors (MCP servers) the session's agent lists. */
let agentServers = ['github']
mock.module('@/queries/useAgentsQuery', () => ({
  useAgentsQuery: () => ({ data: { agents: [{ name: 'code', mcp_servers: agentServers, tools: [] }] }, refetch: async () => {} }),
}))
mock.module('@/queries/useMcpQuery', () => ({
  useMcpServersQuery: () => ({
    data: { servers: [{ name: 'github', enabled: true, state: 'auth_required', tool_names: [], transport: 'http', config: null, error: null }] },
    isLoading: false,
    isError: false,
    refetch: async () => {},
  }),
  useUpdateMcpServerMutation: () => ({ mutate: () => {}, isPending: false }),
  useApproveMcpServerMutation: () => ({ mutate: () => {}, isPending: false }),
  useRevokeMcpServerMutation: () => ({ mutate: () => {}, isPending: false }),
  useConnectMcpOAuthMutation: () => ({ mutate: () => {}, isPending: false }),
}))

const { Composer } = await import('@/components/composer/Composer')
const { RunChip } = await import('@/components/composer/RunChip')
const { PlusMenu } = await import('@/components/composer/PlusMenu')
const { useUIStore } = await import('@/stores/useUIStore')
type RunSettings = import('@/components/composer/useRunSettings').RunSettings

afterEach(cleanup)
beforeEach(() => {
  mobile = false
  agentServers = ['github']
  useUIStore.setState({ uiOverlay: { kind: 'none' } })
})

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>)
}

function runSettings(over: Partial<RunSettings> = {}): RunSettings {
  return {
    agentName: 'code', agentModel: 'anthropic:claude-sonnet-4-5', agentThinkingLevel: null,
    model: 'anthropic:claude-sonnet-4-5', provider: 'anthropic', thinkingLevel: 'high',
    models: [], modelsLoading: false, providerInfo: undefined,
    accounts: null, credentialId: null, pinnedAccount: null, inUseAccount: null,
    ...over,
  }
}

describe('Composer (docked)', () => {
  it('sits in the column flow at the prose width, with no drag grip and no collapse', () => {
    wrap(<Composer onSubmit={() => {}} />)
    const docked = screen.getByTestId('docked-composer')
    expect(docked.className).toContain('shrink-0')
    expect(docked.className).not.toContain('absolute')
    expect(docked.firstElementChild?.className).toContain('max-w-reading')
    expect(screen.queryByRole('button', { name: /drag/i })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Expand input bar' })).toBeNull()
  })

  it('renders the new-session composer inline instead', () => {
    wrap(<Composer onSubmit={() => {}} placement="inline" />)
    expect(screen.getByTestId('inline-inputbar-container')).toBeTruthy()
    expect(screen.queryByTestId('docked-composer')).toBeNull()
  })

  // The new chat's box opens four lines tall: room to write a first message.
  it('opens the new-session box four lines tall, and the docked one at one', () => {
    wrap(<Composer onSubmit={() => {}} placement="inline" />)
    expect(screen.getByRole('textbox').className).toContain('min-h-[4lh]')
    cleanup()
    wrap(<Composer onSubmit={() => {}} />)
    expect(screen.getByRole('textbox').className).not.toContain('min-h-[4lh]')
  })

  // On a phone the box opens taller than one line: three in a new chat (docked there), two in a session.
  it('opens the phone box three lines tall in a new session and one in a session', () => {
    mobile = true
    wrap(<Composer onSubmit={() => {}} fresh />)
    expect(screen.getByRole('textbox').className).toContain('min-h-[3lh]')
    cleanup()
    wrap(<Composer onSubmit={() => {}} />)
    expect(screen.getByRole('textbox').className).not.toMatch(/min-h-\[[2-4]lh\]/)
  })

  it('carries the deck it is given beside Send', () => {
    wrap(<Composer onSubmit={() => {}} deck={<span>deck-slot</span>} deckEnd={<span>ring-slot</span>} />)
    const deck = document.querySelector('[data-run-deck]') as HTMLElement
    expect(deck.textContent).toContain('deck-slot')
    expect(deck.textContent).toContain('ring-slot')
  })
})

describe('RunChip', () => {
  const modelPart = () => document.querySelector('[data-run-chip-part="model"]') as HTMLElement
  const part = (name: 'thinking' | 'account') => document.querySelector(`[data-run-chip-part="${name}"]`) as HTMLElement | null

  it('names the model in sans, then the level and the account in use, each a part of its own', () => {
    const account = { id: 'w', label: 'Work', disabled: false, kind: 'oauth' as const, hint: null, settings: {}, status: 'ready' as const, backup: false, next: false, cooldown_until: null, cooldown_reason: null }
    wrap(<RunChip settings={runSettings({ inUseAccount: account, accounts: [account, { ...account, id: 'h', label: 'Home' }] })} />)
    const chip = document.querySelector('[data-run-chip]') as HTMLElement
    expect(chip.textContent).toBe('claude-sonnet-4-5·High·Work')
    expect(modelPart().getAttribute('aria-label')).toMatch(/^Model anthropic:claude-sonnet-4-5\. Change/)
    expect(part('thinking')?.textContent).toBe('High')
    expect(part('account')?.textContent).toBe('Work')
    expect(chip.querySelector('.font-mono')).toBeNull()
    expect(chip.querySelector('[data-run-chip-model]')?.textContent).toBe('claude-sonnet-4-5')
  })

  it('names provider:model in mono in its tooltip, with the shortcut', async () => {
    wrap(<RunChip settings={runSettings()} />)
    const tip = await hoverForTooltip(() => fireEvent.mouseEnter(modelPart().parentElement!))
    expect(tip.querySelector('.font-mono')?.textContent).toBe('anthropic:claude-sonnet-4-5')
    expect(tip.textContent).toMatch(/^anthropic:claude-sonnet-4-5 · Change \((⌘|Ctrl\+)\.\)$/)
  })

  it('names the account a locked session moved to, never Auto', () => {
    const account = { id: 'w', label: 'Work', disabled: false, kind: 'oauth' as const, hint: null, settings: {}, status: 'cooling_down' as const, backup: false, next: false, cooldown_until: null, cooldown_reason: null }
    const home = { ...account, id: 'h', label: 'Home', status: 'ready' as const }
    wrap(<RunChip settings={runSettings({ pinnedAccount: account, credentialId: 'w', inUseAccount: home, accounts: [account, home] })} />)
    expect(part('account')?.textContent).toBe('Home')
    expect(part('account')?.getAttribute('aria-label')).not.toContain('Auto')
  })

  it('keeps the end of a long model name when it truncates, and stacks under 520px', () => {
    wrap(<RunChip settings={runSettings()} />)
    const chip = document.querySelector('[data-run-chip]') as HTMLElement
    const line = chip.querySelector('[data-run-chip-model]') as HTMLElement
    expect(line.className).toContain('h-[1lh]')
    // ui/model-name's ModelPart: the start gives way, the end (`sonnet-4-5`) stays whole.
    const [head, tail] = Array.from(line.firstElementChild!.children)
    expect(head.textContent).toBe('claude-')
    expect(head.className).toContain('truncate')
    expect(tail.textContent).toBe('sonnet-4-5')
    expect(tail.className).toContain('whitespace-nowrap')
    expect(chip.className).toContain('@max-[520px]:flex-col')
  })

  it('opens the model menu in one click', async () => {
    wrap(<RunChip settings={runSettings()} />)
    fireEvent.click(modelPart())
    expect(isOverlayOpen(useUIStore.getState(), 'runPicker')).toBe(true)
    expect(await screen.findByRole('dialog', { name: 'Model' })).toBeTruthy()
  })

  it('closes the model menu on Escape from its search', async () => {
    wrap(<RunChip settings={runSettings()} />)
    fireEvent.click(modelPart())
    const search = await screen.findByRole('searchbox', { name: 'Search models' })
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(isOverlayOpen(useUIStore.getState(), 'runPicker')).toBe(false)
  })

  // ⌘. then close left focus on the chip, with its ring: Tab then moved
  // through the page instead of switching Code/Plan in the message box.
  it('hands focus back to the message box it was opened from with ⌘.', async () => {
    wrap(
      <div>
        <textarea aria-label="Message input" />
        <RunChip settings={runSettings()} />
      </div>,
    )
    const input = screen.getByRole('textbox', { name: 'Message input' })
    input.focus()
    act(() => useUIStore.getState().toggleRunPicker())
    const search = await screen.findByRole('searchbox', { name: 'Search models' })
    await act(async () => { await new Promise((r) => requestAnimationFrame(r)) })
    expect(document.activeElement).toBe(search)

    act(() => useUIStore.getState().toggleRunPicker())
    expect(document.activeElement).toBe(input)
    expect(document.activeElement).not.toBe(modelPart())
  })

  it('hands focus back to the part when the keyboard reached it first', async () => {
    wrap(
      <div>
        <textarea aria-label="Message input" />
        <RunChip settings={runSettings()} />
      </div>,
    )
    const chip = modelPart()
    chip.focus()
    fireEvent.click(chip)
    const search = await screen.findByRole('searchbox', { name: 'Search models' })
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(document.activeElement).toBe(chip)
  })

  it('falls back to the message box when the menu was opened from nowhere in particular', async () => {
    wrap(
      <div>
        <textarea aria-label="Message input" />
        <RunChip settings={runSettings()} />
      </div>,
    )
    ;(document.activeElement as HTMLElement | null)?.blur()
    fireEvent.click(modelPart())
    const search = await screen.findByRole('searchbox', { name: 'Search models' })
    search.focus()
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Message input' }))
  })
})

describe('PlusMenu', () => {
  it('starts a file mention, a snippet or a side question in the draft', async () => {
    const actions = { attach: mock(() => {}), startToken: mock((_t: unknown) => {}), setDraft: mock((_t: unknown) => {}) }
    wrap(<PlusMenu actions={actions} workspace="/repo" canAskSideQuestion />)
    fireEvent.click(screen.getByRole('button', { name: 'Add to message' }))
    fireEvent.click(await screen.findByRole('button', { name: /Mention a file/ }))
    await act(async () => { await new Promise((r) => requestAnimationFrame(r)) })
    expect(actions.startToken).toHaveBeenCalledWith('@')

    fireEvent.click(screen.getByRole('button', { name: 'Add to message' }))
    fireEvent.click(await screen.findByRole('button', { name: /Ask a side question/ }))
    await act(async () => { await new Promise((r) => requestAnimationFrame(r)) })
    expect(actions.setDraft).toHaveBeenCalledWith('/btw ')
  })

  it('opens the commands and skills picker by typing a slash in the draft', async () => {
    const actions = { attach: mock(() => {}), startToken: mock((_t: unknown) => {}), setDraft: mock((_t: unknown) => {}) }
    wrap(<PlusMenu actions={actions} workspace="/repo" />)
    fireEvent.click(screen.getByRole('button', { name: 'Add to message' }))
    fireEvent.click(await screen.findByRole('button', { name: /Commands and skills/ }))
    await act(async () => { await new Promise((r) => requestAnimationFrame(r)) })
    expect(actions.setDraft).toHaveBeenCalledWith('/')
  })

  it('holds the connectors, with their state in words', async () => {
    const actions = { attach: () => {}, startToken: () => {}, setDraft: () => {} }
    wrap(<PlusMenu actions={actions} workspace="/repo" />)
    act(() => useUIStore.getState().openPlusMenu('mcp'))
    const section = await screen.findByRole('region', { name: 'Connectors' })
    expect(section.textContent).toContain('github')
    expect(section.textContent).toContain('Needs sign-in')
    // Apart from the add rows on the sidebar wash, as the run picker's footer: no divider.
    expect(section.closest('[data-plus-connectors]')).toBeTruthy()
    expect(screen.getByRole('dialog', { name: 'Add to message' }).querySelector('[role="separator"]')).toBeNull()
  })

  it('has no connector section, heading or divider while the agent has no connector', async () => {
    agentServers = []
    const actions = { attach: () => {}, startToken: () => {}, setDraft: () => {} }
    wrap(<PlusMenu actions={actions} workspace="/repo" canAskSideQuestion />)
    fireEvent.click(screen.getByRole('button', { name: 'Add to message' }))
    const menu = await screen.findByRole('dialog', { name: 'Add to message' })
    expect(menu.textContent).toContain('Ask a side question')
    expect(screen.queryByRole('region', { name: 'Connectors' })).toBeNull()
    expect(menu.textContent).not.toMatch(/MCP|Connectors|Manage/)
    expect(menu.querySelector('[role="separator"]')).toBeNull()
  })

  it('still opens at the connectors for a typed /connectors with none set up, and says how to add one', async () => {
    agentServers = []
    const actions = { attach: () => {}, startToken: () => {}, setDraft: () => {} }
    wrap(<PlusMenu actions={actions} workspace="/repo" />)
    act(() => useUIStore.getState().openPlusMenu('mcp'))
    const section = await screen.findByRole('region', { name: 'Connectors' })
    expect(section.textContent).toContain('No connectors for this agent yet.')
    expect(within(section).getByRole('button', { name: 'Add a connector' })).toBeTruthy()
  })
})

describe('PlusMenu — MCP attention', () => {
  // MCP lives in "+", so the deck has no MCP button of its own: "+" carries
  // a dot while a server needs the user, and opens at the MCP section.
  it('marks + with a dot while a server needs the user, and says which', () => {
    const actions = { attach: () => {}, startToken: () => {}, setDraft: () => {} }
    wrap(<PlusMenu actions={actions} workspace="/repo" />)
    const plus = screen.getByRole('button', { name: 'Add to message', description: 'github needs sign-in' })
    expect(plus.querySelector('[data-mcp-attention]')).toBeTruthy()
  })

  it('opens at the MCP section while a server needs the user', async () => {
    const actions = { attach: () => {}, startToken: () => {}, setDraft: () => {} }
    wrap(<PlusMenu actions={actions} workspace="/repo" />)
    fireEvent.click(screen.getByRole('button', { name: 'Add to message' }))
    expect(plusMenuSectionOf(useUIStore.getState().uiOverlay)).toBe('mcp')
    expect(await screen.findByRole('region', { name: 'Connectors' })).toBeTruthy()
  })

  it("opens a phone's + on its main page, where the Connectors row says what waits", async () => {
    mobile = true
    const actions = { attach: () => {}, startToken: () => {}, setDraft: () => {} }
    wrap(<PlusMenu actions={actions} workspace="/repo" />)
    fireEvent.click(screen.getByRole('button', { name: 'Add to message' }))
    expect(plusMenuSectionOf(useUIStore.getState().uiOverlay)).toBeNull()
    const menu = await screen.findByRole('dialog', { name: 'Add to message' })
    expect(within(menu).getByRole('button', { name: /Connectors.*github needs sign-in/ })).toBeTruthy()
  })
})
