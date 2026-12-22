/**
 * Send while the new-session draft has no model connected: blocked on every
 * width with the reason, and the text stays. The server's message wins when
 * the server is down too; the commands that need no model still run.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render } from '@testing-library/react'
import { forwardRef } from 'react'

mock.module('@/lib/haptics', () => ({ haptic: mock(() => {}), outcomeHapticFeedback: mock(() => {}) }))

import { ChatComposer } from '@/components/AgentChatView/ChatComposer'
import { useAgentStore } from '@/stores/useAgentStore'
import { runOf } from '@/stores/useAgentStore/run-state'
import type { RunSettings } from '@/components/composer/useRunSettings'
import type { InputComposerHandle } from '@/components/InputComposer'
import type { ModelReadiness } from '@/lib/model-readiness'
import type { ProviderInfo } from '@/api/client'

const READY: ModelReadiness = { status: 'ready', model: 'local:stub' }
const NEEDS_MODEL: ModelReadiness = { status: 'needs-model' }
const NEEDS_PROVIDER: ModelReadiness = { status: 'needs-provider', model: 'anthropic:claude-x', provider: { label: 'Anthropic' } as ProviderInfo }

/** The props the real Composer was given on the latest render. */
let composerProps: Record<string, any> = {}
mock.module('@/components/composer/Composer', () => ({
  Composer: forwardRef((props: Record<string, any>, _ref) => {
    composerProps = props
    return null
  }),
}))

const RUN_SETTINGS: RunSettings = {
  agentName: 'code',
  agentModel: null,
  agentThinkingLevel: null,
  model: null,
  provider: 'local',
  thinkingLevel: null,
  models: [],
  modelsLoading: false,
  providerInfo: undefined,
  accounts: null,
  credentialId: null,
  pinnedAccount: null,
  inUseAccount: null,
}

function renderChatComposer(overrides: Record<string, unknown> = {}) {
  render(
    <ChatComposer
      composerRef={{ current: null } as { current: InputComposerHandle | null }}
      placement="inline"
      draftHandoff={{ capture: () => {}, active: false, snapshot: null }}
      workspace="/repo"
      sessionId={null}
      isDraft={true}
      isSessionLoading={false}
      isAgentWorking={false}
      isPhone={false}
      serverDown={false}
      modelReady={READY}
      capabilities={undefined}
      slashCommands={[]}
      snippetCommands={[]}
      onSlashCommand={() => {}}
      onSnippetCommand={() => null}
      expandUserCommand={async (content: string) => content}
      openFormFor={() => false}
      historyPrompts={[]}
      onDesignFeedbackRemoved={() => {}}
      onPlanCommentsRemoved={() => {}}
      onPlanCommentsChange={() => {}}
      onValueChange={() => {}}
      fileRefs={[]}
      onFileRefsNeeded={() => {}}
      revertedCount={0}
      revertedMessages={[]}
      revertKeptFiles={false}
      runSettings={RUN_SETTINGS}
      tokens={{ input: 0, output: 0 }}
      sessionCostUsd={0}
      hasVisibleBlocks={false}
      hasLiveBlocks={false}
      sentFrom={null}
      onOpenSession={() => {}}
      onOpenSideQuestions={() => {}}
      sideQuestionsInDock={false}
      sideQuestionsTabShown={false}
      {...overrides}
    />,
  )
  return composerProps
}

afterEach(cleanup)
beforeEach(() => {
  composerProps = {}
  useAgentStore.setState({ sessionId: null, sessionRun: runOf(false), leadName: null, agentStreams: {} })
})

describe('ChatComposer — Send with no model connected', () => {
  it('blocks Send on a draft with no model, with the reason', () => {
    const props = renderChatComposer({ modelReady: NEEDS_MODEL })
    expect(props.sendBlockedReason).toBe('Connect a model above to send this.')
  })

  it('lets a draft with a model send', () => {
    const props = renderChatComposer({})
    expect(props.sendBlockedReason).toBeNull()
  })

  it('does not block an existing session: its notice says so', () => {
    const props = renderChatComposer({ isDraft: false, modelReady: NEEDS_MODEL })
    expect(props.sendBlockedReason).toBeNull()
  })

  it('lets the server\'s message win when the server is down too', () => {
    const props = renderChatComposer({ modelReady: NEEDS_MODEL, serverDown: true })
    expect(props.sendBlockedReason).toBe("Can't reach the server. Your message stays here until it is back.")
  })

  it('keeps the model block on a phone, whose server message is none', () => {
    const props = renderChatComposer({ modelReady: NEEDS_MODEL, serverDown: true, isPhone: true })
    expect(props.sendBlockedReason).toBe('Connect a model above to send this.')
  })

  // A model is chosen but its provider is disconnected: the setup card above
  // names the provider, so the reason must too.
  it('names the disconnected provider when only its connection is missing', () => {
    const props = renderChatComposer({ modelReady: NEEDS_PROVIDER })
    expect(props.sendBlockedReason).toBe('Connect Anthropic above to send this.')
  })

  it('runs a slash command that needs no model while Send is blocked', async () => {
    const onSlashCommand = mock(() => {})
    renderChatComposer({ modelReady: NEEDS_MODEL, onSlashCommand })
    const handled = await act(async () => await composerProps.onSubmit('/model'))
    // The command ran and the box clears as a send that goes out does.
    expect(handled).toBe(true)
    expect(onSlashCommand).toHaveBeenCalledWith('model')
  })

  it('sends nothing while blocked: the plain message stays in the box', async () => {
    const sendMessage = mock(async () => true)
    useAgentStore.setState({ sendMessage })
    renderChatComposer({ modelReady: NEEDS_MODEL })
    const handled = await act(async () => await composerProps.onSubmit('fix the login bug'))

    expect(sendMessage).not.toHaveBeenCalled()
    // Not handled: the draft stays whole instead of clearing.
    expect(handled).not.toBe(true)
  })
})
