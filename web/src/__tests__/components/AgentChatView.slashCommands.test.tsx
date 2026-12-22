import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { AgentCommandResponse, CommandSummary } from '@/api/types'
import { BASE_SLASH_COMMANDS, btwSubmit, filterBaseSlashCommands, parseBtwCommand, parseBuiltInSlashCommand } from '@/components/AgentChatView/helpers'
import { useSlashCommands } from '@/components/AgentChatView/useSlashCommands'
import { useBtwStore } from '@/stores/useBtwStore'
import { useOnboardStore } from '@/stores/useOnboardStore'
import { useSkillFormStore } from '@/stores/useSkillFormStore'
import { useUIStore } from '@/stores/useUIStore'
import { runPickerFocusOf } from '@/stores/overlay-state'
import type { PendingMessage } from '@/stores/useAgentStore'

const redo = mock(async (): Promise<AgentCommandResponse | undefined> => undefined)
const undo = mock(async (): Promise<AgentCommandResponse | undefined> => undefined)
const stopAgent = mock(async () => {})
let pendingMessages: PendingMessage[] = []
const removePendingMessage = mock(async (...args: unknown[]) => {
  const id = String(args[0])
  pendingMessages = pendingMessages.filter((m) => m.id !== id)
  return 'cancelled' as const
})
mock.module('@/stores/useAgentStore', () => ({
  useAgentStore: {
    getState: () => ({ undoAgent: undo, redoAgent: redo, redoAllAgent: redo, sessionId: 'session-1', stopAgent, removePendingMessage, _pendingMessages: pendingMessages }),
  },
}))
mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

let listedCommands: CommandSummary[] = []
mock.module('@/queries/useCommandsQuery', () => ({
  useCommandsQuery: () => ({ data: { commands: listedCommands } }),
}))
let capabilities: string[] = ['chat.command_files']
mock.module('@/queries/useHealthQuery', () => ({
  CAPABILITY: { commandFiles: 'chat.command_files' },
  useServerCapability: (name: string) => capabilities.includes(name),
}))
mock.module('@/queries/useSnippetsQuery', () => ({
  useSnippetsQuery: () => ({ data: { snippets: [] } }),
}))
mock.module('@/api/client', () => ({
  renderCommand: async (name: string, args: string) => ({ content: `expanded ${name}: ${args}` }),
  renderSnippet: async () => ({ content: '' }),
  resolveApiUrl: () => null,
  askSideQuestion: async () => {},
  clearSideQuestions: async () => {},
  stopSideQuestion: async () => true,
}))

afterEach(cleanup)

describe('BASE_SLASH_COMMANDS', () => {
  it('includes redo and redo-all with appropriate descriptions', () => {
    const redo = BASE_SLASH_COMMANDS.find((c) => c.id === 'redo')
    const redoAll = BASE_SLASH_COMMANDS.find((c) => c.id === 'redo-all')

    expect(redo).toBeDefined()
    expect(redo?.label).toBe('Redo')
    expect(redo?.description).toBe('Redo the last message you undid')

    expect(redoAll).toBeDefined()
    expect(redoAll?.label).toBe('Redo all')
    expect(redoAll?.description).toBe('Redo every message you undid, up to the latest')
  })

  it('does not offer /goal: a goal starts from a plan review, not a command', () => {
    expect(BASE_SLASH_COMMANDS.map((c) => c.id)).not.toContain('goal')
    expect(parseBuiltInSlashCommand('/goal')).toBeNull()
    const everything = filterBaseSlashCommands({ isAgentWorking: true, revertedCount: 1, hasVisibleMessages: true, hasLiveMessages: true, hasWorkspace: true })
    expect(everything.map((c) => c.id)).not.toContain('goal')
  })

  it('inserts /btw for a question instead of running it', () => {
    const btw = BASE_SLASH_COMMANDS.find((c) => c.id === 'btw')
    expect(btw).toMatchObject({ keepInputOpen: true, insertText: 'btw' })
  })
})

describe('/onboard', () => {
  it('is listed in Chat and before a session exists', () => {
    expect(filterBaseSlashCommands({ isChat: true }).map((c) => c.id)).toContain('onboard')
    expect(filterBaseSlashCommands({ hasWorkspace: false }).map((c) => c.id)).toContain('onboard')
  })

  it('opens the form when typed alone, and is sent as typed with the form\'s answers', () => {
    expect(parseBuiltInSlashCommand('/onboard')).toBe('onboard')
    expect(parseBuiltInSlashCommand('  /Onboard ')).toBe('onboard')
    expect(parseBuiltInSlashCommand('/onboard\n- Call me: Alex')).toBeNull()
    expect(parseBuiltInSlashCommand('/onboard Alex')).toBeNull()
  })
})

describe('filterBaseSlashCommands', () => {
  it('shows only /new on an empty idle session', () => {
    const commands = filterBaseSlashCommands({
      isAgentWorking: false,
      revertedCount: 0,
      hasVisibleMessages: false,
      hasWorkspace: false,
    })
    expect(commands.map((c) => c.id)).toEqual(['new', 'onboard'])
  })

  it('shows /btw, /summarize, /undo, /new on a session with messages', () => {
    const commands = filterBaseSlashCommands({
      isAgentWorking: false,
      revertedCount: 0,
      hasVisibleMessages: true,
      hasWorkspace: false,
    })
    expect(commands.map((c) => c.id)).toEqual(['btw', 'summarize', 'undo', 'undo-messages', 'new', 'onboard'])
  })

  it('shows /redo and /redo-all when revertedCount > 0', () => {
    const commands = filterBaseSlashCommands({
      isAgentWorking: false,
      revertedCount: 2,
      hasVisibleMessages: true,
      hasWorkspace: false,
    })
    expect(commands.map((c) => c.id)).toEqual([
      'btw',
      'summarize',
      'undo',
      'undo-messages',
      'redo',
      'redo-all',
      'new',
      'onboard',
    ])
  })

  it('shows /stop, /btw and /new when team is actively working', () => {
    const commands = filterBaseSlashCommands({
      isAgentWorking: true,
      revertedCount: 2,
      hasVisibleMessages: true,
      hasWorkspace: false,
    })
    expect(commands.map((c) => c.id)).toEqual(['stop', 'btw', 'new', 'onboard'])
  })

  it('shows /btw during a new session’s first turn, before any block is finalized', () => {
    const commands = filterBaseSlashCommands({
      isAgentWorking: true,
      hasVisibleMessages: false,
      hasLiveMessages: true,
      hasWorkspace: false,
    })
    expect(commands.map((c) => c.id)).toEqual(['stop', 'btw', 'new', 'onboard'])
  })

  it('shows /init in coding mode with a workspace attached', () => {
    const commands = filterBaseSlashCommands({
      isAgentWorking: false,
      revertedCount: 0,
      hasVisibleMessages: true,
      hasWorkspace: true,
    })
    expect(commands.map((c) => c.id)).toEqual(['btw', 'summarize', 'undo', 'undo-messages', 'new', 'init', 'onboard'])
  })

  it('lists no /model or /think: the model button under the box opens the same picker', () => {
    const everything = filterBaseSlashCommands({ isAgentWorking: false, revertedCount: 1, hasVisibleMessages: true, hasLiveMessages: true, hasWorkspace: true, hasConnectors: true })
    const ids = everything.map((c) => c.id)
    expect(ids).not.toContain('model')
    expect(ids).not.toContain('think')
    expect(ids).not.toContain('compact')
    expect(ids).not.toContain('mcp')
  })

  it('lists no /init in Session, where there is no project to describe', () => {
    const inChat = filterBaseSlashCommands({ hasVisibleMessages: true, hasWorkspace: true, isChat: true })
    expect(inChat.map((c) => c.id)).toEqual(['btw', 'summarize', 'undo', 'new', 'onboard'])
  })

  it('offers Undo messages beside Undo, saying which one keeps the file changes', () => {
    const byId = Object.fromEntries(BASE_SLASH_COMMANDS.map((c) => [c.id, c]))
    expect(byId.undo.description).toBe('Undo the previous message and its file changes')
    expect(byId['undo-messages']).toMatchObject({ label: 'Undo messages', description: 'Undo the previous message and keep its file changes' })
    expect(parseBuiltInSlashCommand('/undo-messages')).toBe('undo-messages')
  })

  it('lists /connectors once the agent has a connector, and not before', () => {
    const none = filterBaseSlashCommands({ hasVisibleMessages: true, hasWorkspace: true })
    expect(none.map((c) => c.id)).not.toContain('connectors')
    const some = filterBaseSlashCommands({ hasVisibleMessages: true, hasWorkspace: true, hasConnectors: true })
    expect(some.map((c) => c.id)).toEqual(['btw', 'summarize', 'undo', 'undo-messages', 'new', 'init', 'onboard', 'connectors'])
  })

  it('says what each row does in the words the rest of the app uses', () => {
    const byId = Object.fromEntries(BASE_SLASH_COMMANDS.map((c) => [c.id, c.description]))
    expect(byId.summarize).toBe('Summarize earlier messages to make room')
    expect(byId.new).toBe('Start a new session')
    expect(byId.connectors).toBe('Connectors for this session')
  })

  it('does not show /init in coding mode without a workspace', () => {
    const commands = filterBaseSlashCommands({
      isAgentWorking: false,
      revertedCount: 0,
      hasVisibleMessages: true,
      hasWorkspace: false,
    })
    expect(commands.map((c) => c.id)).toEqual(['btw', 'summarize', 'undo', 'undo-messages', 'new', 'onboard'])
  })
})

describe('useSlashCommands', () => {
  const inputRef = {
    current: {
      setValue: mock(() => {}),
      appendValue: mock(() => {}),
      insertText: mock(() => {}),
      setFiles: mock(() => {}),
      addFiles: mock(() => {}),
      focus: mock(() => {}),
      restoreLastSubmission: mock(() => {}),
      isEmpty: () => true,
      addDesignFeedback: mock(() => {}),
      addPlanComments: mock(() => {}),
    },
  }
  const handleNewSession = mock(() => {})

  beforeEach(() => {
    inputRef.current.setValue.mockClear()
    inputRef.current.setFiles.mockClear()
    handleNewSession.mockClear()
    redo.mockImplementation(async () => undefined)
    listedCommands = []
  })

  it('lists /onboard once, with the built-in row, even though the backend lists a skill of that name', () => {
    listedCommands = [
      { name: 'onboard', description: 'Save what the user tells you', source: 'skill' },
      { name: 'review', description: 'Review the diff', source: 'global-openagentd' },
    ]
    const { result } = renderHook(() => useSlashCommands({ agentWorkspace: '/tmp/project', inputRef, handleNewSession }))
    const rows = result.current.slashCommands.filter((c) => c.id === 'onboard')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ label: 'Onboard', description: 'Tell the agent about you' })
    expect(rows[0].keepInputOpen).toBeUndefined()
  })

  it('opens the /onboard form when it is picked', async () => {
    useOnboardStore.setState({ open: false })
    const { result } = renderHook(() => useSlashCommands({ agentWorkspace: '/tmp/project', inputRef, handleNewSession }))
    await act(async () => { result.current.handleSlashCommand('onboard') })
    expect(useOnboardStore.getState().open).toBe(true)
  })

  it('opens the run chip\'s menus with /model, /think and /account', async () => {
    const { result } = renderHook(() => useSlashCommands({ agentWorkspace: '/tmp/project', inputRef, handleNewSession }))
    for (const [command, menu] of [['model', 'model'], ['think', 'thinking'], ['account', 'account']] as const) {
      useUIStore.getState().closeAll()
      await act(async () => { result.current.handleSlashCommand(command) })
      expect(useUIStore.getState().uiOverlay.kind).toBe('runPicker')
      expect(runPickerFocusOf(useUIStore.getState().uiOverlay)).toBe(menu)
    }
    useUIStore.getState().closeAll()
  })

  it('lists command files as skills, after the built-ins', () => {
    listedCommands = [
      { name: 'review', description: 'Review the diff', source: 'global-openagentd' },
      { name: 'review-kit/code-review', description: 'Review a diff for bugs', source: 'skill' },
    ]
    const { result } = renderHook(() => useSlashCommands({ agentWorkspace: '/tmp/project', inputRef, handleNewSession }))
    const custom = result.current.slashCommands.filter((c) => c.keepInputOpen && c.id !== 'btw')
    expect(custom.map((c) => [c.displayName, c.category])).toEqual([['review', 'skill'], ['review-kit:code-review', 'skill']])
  })

  it('sends skills and command files as typed for the server to run', async () => {
    capabilities = ['chat.command_files']
    listedCommands = [
      { name: 'review', description: 'Review the diff', source: 'global-openagentd' },
      { name: 'impeccable', description: 'Design UI', source: 'skill', argument_hint: '[command] [target]' },
    ]
    const { result } = renderHook(() => useSlashCommands({ agentWorkspace: '/tmp/project', inputRef, handleNewSession }))
    expect(await result.current.expandUserCommand('/impeccable polish the header')).toBe('/impeccable polish the header')
    expect(await result.current.expandUserCommand('/review src/a.ts')).toBe('/review src/a.ts')
    expect(result.current.userCommandNames.size).toBe(0)
    expect(result.current.slashCommands.find((c) => c.id === 'impeccable')?.argumentHint).toBe('[command] [target]')
  })

  it('expands a command file here for an older server that cannot run it', async () => {
    capabilities = []
    listedCommands = [
      { name: 'review', description: 'Review the diff', source: 'global-openagentd' },
      { name: 'impeccable', description: 'Design UI', source: 'skill' },
    ]
    const { result } = renderHook(() => useSlashCommands({ agentWorkspace: '/tmp/project', inputRef, handleNewSession }))
    expect(await result.current.expandUserCommand('/review src/a.ts')).toBe('expanded review: src/a.ts')
    expect(await result.current.expandUserCommand('/impeccable polish')).toBe('/impeccable polish')
    capabilities = ['chat.command_files']
  })

  it('opens a skill\'s form on a pick or a bare /name, and sends /name text as typed', async () => {
    const form = { fields: [{ id: 'since', label: 'Since tag', type: 'text' as const, required: true }] }
    listedCommands = [
      { name: 'notes', description: 'Draft notes', source: 'skill', form },
      { name: 'review', description: 'Review the diff', source: 'global-openagentd' },
    ]
    useSkillFormStore.setState({ request: null })
    const { result } = renderHook(() => useSlashCommands({ agentWorkspace: '/tmp/project', inputRef, handleNewSession }))
    expect(result.current.slashCommands.find((c) => c.id === 'notes')?.keepInputOpen).toBe(false)
    expect(result.current.openFormFor('/notes v1.2.0')).toBe(false)
    expect(result.current.openFormFor('/review')).toBe(false)
    expect(useSkillFormStore.getState().request).toBeNull()
    expect(result.current.openFormFor(' /notes ')).toBe(true)
    expect(useSkillFormStore.getState().request).toMatchObject({ name: 'notes', description: 'Draft notes', form })
    useSkillFormStore.setState({ request: null })
    await act(async () => { result.current.handleSlashCommand('notes') })
    expect(useSkillFormStore.getState().request).toMatchObject({ name: 'notes', description: 'Draft notes', form })
    useSkillFormStore.setState({ request: null })
  })

  it('puts /name back in the box when a form opened from it is cancelled', async () => {
    listedCommands = [{ name: 'notes', description: 'Draft notes', source: 'skill', form: { fields: [{ id: 'since', label: 'Since tag', type: 'text', required: true }] } }]
    const { result } = renderHook(() => useSlashCommands({ agentWorkspace: '/tmp/project', inputRef, handleNewSession }))
    inputRef.current.setValue.mockClear()
    const cancel = () => act(() => useSkillFormStore.getState().request?.onCancel?.())
    await act(async () => { result.current.handleSlashCommand('notes') })
    cancel()
    expect(inputRef.current.setValue).toHaveBeenCalledWith('/notes')
    inputRef.current.setValue.mockClear()
    act(() => { result.current.openFormFor(' /notes ') })
    cancel()
    expect(inputRef.current.setValue).toHaveBeenCalledWith('/notes')
    useSkillFormStore.setState({ request: null })
  })

  for (const command of ['redo', 'redo-all'] as const) {
    for (const successful of [false, true]) {
      it(`${command} ${successful ? 'clears the draft on success' : 'preserves the draft after failure or a stale response'}`, async () => {
        redo.mockImplementation(async () => successful
          ? { status: 'accepted', session_id: 'session-1', command }
          : undefined)
        const { result } = renderHook(() => useSlashCommands({
          agentWorkspace: '/tmp/project', inputRef, handleNewSession,
        }))
        await act(async () => { result.current.handleSlashCommand(command) })
        if (successful) {
          expect(inputRef.current.setValue).toHaveBeenCalledWith('')
          expect(inputRef.current.setFiles).toHaveBeenCalledWith([])
        } else {
          expect(inputRef.current.setValue).not.toHaveBeenCalled()
          expect(inputRef.current.setFiles).not.toHaveBeenCalled()
        }
      })
    }
  }

  it('filters slashCommands according to contextual state', () => {
    const { result } = renderHook(() =>
      useSlashCommands({
        agentWorkspace: '/tmp/project',
        inputRef,
        handleNewSession,
        isAgentWorking: false,
        revertedCount: 1,
        hasVisibleMessages: true,
      }),
    )

    const ids = result.current.slashCommands.map((c) => c.id)
    expect(ids).toEqual(['btw', 'summarize', 'undo', 'undo-messages', 'redo', 'redo-all', 'new', 'init', 'onboard'])
  })

  const undone = (content: string, extra: Record<string, unknown> | null): AgentCommandResponse => ({
    status: 'accepted', session_id: 'session-1', command: 'undo',
    message: {
      id: 'm1', role: 'user', content, reasoning_content: null, tool_calls: null,
      tool_call_id: null, name: null, extra, created_at: null, attachments: null,
    },
  })

  it('/undo gives the undone prompt back as it was written', async () => {
    undo.mockImplementation(async () => undone('tests pass', null))
    const { result } = renderHook(() => useSlashCommands({ agentWorkspace: '/tmp/project', inputRef, handleNewSession }))
    await act(async () => { result.current.handleSlashCommand('undo') })
    expect(undo).toHaveBeenLastCalledWith({ keepFiles: false })
    expect(inputRef.current.setValue).toHaveBeenCalledWith('tests pass')
  })

  it('/undo-messages undoes with the files kept and gives the prompt back too', async () => {
    undo.mockImplementation(async () => undone('tests pass', null))
    const { result } = renderHook(() => useSlashCommands({ agentWorkspace: '/tmp/project', inputRef, handleNewSession }))
    await act(async () => { result.current.handleSlashCommand('undo-messages') })
    expect(undo).toHaveBeenLastCalledWith({ keepFiles: true })
    expect(inputRef.current.setValue).toHaveBeenCalledWith('tests pass')
  })

  it('/undo of a goal turn leaves the composer alone: its text is a hidden reminder', async () => {
    undo.mockImplementation(async () => undone('<goal_reminder turn="2">', { goal_turn: { turn: 2, max_turns: 50 } }))
    const { result } = renderHook(() => useSlashCommands({ agentWorkspace: '/tmp/project', inputRef, handleNewSession }))
    await act(async () => { result.current.handleSlashCommand('undo') })
    expect(inputRef.current.setValue).not.toHaveBeenCalled()
    expect(inputRef.current.setFiles).not.toHaveBeenCalled()
  })

  it('a bare /btw reopens the session side questions', async () => {
    useBtwStore.setState({ sessions: {} })
    const { result } = renderHook(() => useSlashCommands({ agentWorkspace: '/tmp/project', inputRef, handleNewSession }))
    await act(async () => { result.current.handleSlashCommand('btw') })
    expect(useBtwStore.getState().sessions['session-1']?.open).toBe(true)
  })

  it('a bare /btw shows side questions through onOpenSideQuestions when given', async () => {
    useBtwStore.setState({ sessions: {} })
    const onOpenSideQuestions = mock((..._args: unknown[]) => {})
    const { result } = renderHook(() => useSlashCommands({ agentWorkspace: '/tmp/project', inputRef, handleNewSession, onOpenSideQuestions }))
    await act(async () => { result.current.handleSlashCommand('btw') })
    expect(onOpenSideQuestions).toHaveBeenCalledWith('session-1')
    expect(useBtwStore.getState().sessions['session-1']).toBeUndefined()
  })

  it('/stop hands messages held for the turn back to the composer', async () => {
    pendingMessages = [{ id: 'held-1', sessionId: 'session-1', content: 'after that, run the tests', heldUntilTurnEnd: true }]
    const { result } = renderHook(() => useSlashCommands({
      agentWorkspace: '/tmp/project', inputRef, handleNewSession, isAgentWorking: true,
    }))

    await act(async () => { result.current.handleSlashCommand('stop') })

    expect(inputRef.current.appendValue).toHaveBeenCalledWith('after that, run the tests', { paragraph: true })
    expect(stopAgent).toHaveBeenCalledTimes(1)
    expect(removePendingMessage.mock.calls.map((call) => call[0])).toEqual(['held-1'])
    expect(pendingMessages).toEqual([])
  })
})

describe('parseBuiltInSlashCommand', () => {
  it('extracts known built-in slash commands', () => {
    expect(parseBuiltInSlashCommand('/undo')).toBe('undo')
    expect(parseBuiltInSlashCommand('/redo')).toBe('redo')
    expect(parseBuiltInSlashCommand('/redo-all')).toBe('redo-all')
    expect(parseBuiltInSlashCommand('/redo_all')).toBe('redo-all')
    expect(parseBuiltInSlashCommand('  /summarize  ')).toBe('summarize')
    expect(parseBuiltInSlashCommand('/stop')).toBe('stop')
    expect(parseBuiltInSlashCommand('/new')).toBe('new')
  })

  it('still runs the commands that left the menu, and the earlier names, when typed', () => {
    expect(parseBuiltInSlashCommand('/compact')).toBe('summarize')
    expect(parseBuiltInSlashCommand('/mcp')).toBe('connectors')
    expect(parseBuiltInSlashCommand('/connectors')).toBe('connectors')
    expect(parseBuiltInSlashCommand('/model')).toBe('model')
    expect(parseBuiltInSlashCommand('/think')).toBe('think')
    expect(parseBuiltInSlashCommand('/account')).toBe('account')
    expect(parseBuiltInSlashCommand('/init')).toBe('init')
  })

  it('returns null for non-command or custom command text', () => {
    expect(parseBuiltInSlashCommand('hello world')).toBeNull()
    expect(parseBuiltInSlashCommand('/custom-command')).toBeNull()
    expect(parseBuiltInSlashCommand('')).toBeNull()
  })
})

describe('parseBtwCommand', () => {
  it('returns the question, or an empty one for a bare /btw', () => {
    expect(parseBtwCommand('/btw')).toBe('')
    expect(parseBtwCommand('  /btw   ')).toBe('')
    expect(parseBtwCommand('/btw which file?')).toBe('which file?')
    expect(parseBtwCommand('/BTW Which file?')).toBe('Which file?')
    expect(parseBtwCommand('/btw first line\nsecond line')).toBe('first line\nsecond line')
  })

  it('ignores other text and look-alike commands', () => {
    expect(parseBtwCommand('/btwx q')).toBeNull()
    expect(parseBtwCommand('btw q')).toBeNull()
    expect(parseBtwCommand('please /btw q')).toBeNull()
  })
})

describe('btwSubmit', () => {
  const file = new File(['x'], 'a.txt')
  it('asks, reopens, or refuses', () => {
    expect(btwSubmit('hello', undefined, 's')).toEqual({ kind: 'not-btw' })
    expect(btwSubmit('/btw why?', undefined, 's')).toEqual({ kind: 'ask', question: 'why?' })
    expect(btwSubmit('/btw', [], 's')).toEqual({ kind: 'reopen' })
    expect(btwSubmit('/btw why?', [file], 's')).toEqual({ kind: 'attachments' })
    expect(btwSubmit('/btw why?', undefined, null)).toEqual({ kind: 'no-session' })
  })
})
