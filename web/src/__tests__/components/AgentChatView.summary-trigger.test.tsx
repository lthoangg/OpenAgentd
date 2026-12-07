/**
 * Verifies that the context meter's trigger threshold updates correctly when the
 * session switches from one model to another.
 *
 * The logic under test (in AgentChatView/useLeadModel.ts):
 *   - No session model override → use leadAgent.summary_trigger_tokens (from /agent/agents)
 *   - Session model set → look up that model in the registry and use its
 *     summary_trigger_tokens so the meter reflects the active model, not the
 *     agent config model.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render } from '@testing-library/react'
import { forwardRef, useImperativeHandle, type ReactNode } from 'react'

// ── Capture the trigger the composer's context meter is given ─────────────────

let capturedTrigger: number | undefined = undefined

mock.module('@/components/composer/ContextMeter', () => ({
  ContextMeter: ({ trigger }: { trigger?: number }) => {
    capturedTrigger = trigger
    return null
  },
}))

mock.module('@/components/composer/Composer', () => ({
  Composer: forwardRef<
    { setValue: (value: string) => void; setFiles: (files: File[]) => void },
    { deckEnd?: ReactNode }
  >(function Mock({ deckEnd }, ref) {
    useImperativeHandle(ref, () => ({ setValue: () => {}, setFiles: () => {} }))
    return <>{deckEnd}</>
  }),
}))

// ── Model registry with two models of very different context windows ──────────

const MODEL_A_ID = 'provider:model-a-1m'
const MODEL_B_ID = 'provider:model-b-400k'
const MODEL_A_TRIGGER = 900_000   // 90% of 1M
const MODEL_B_TRIGGER = 360_000   // 90% of 400K

const mockRegistry = {
  models: [
    { id: MODEL_A_ID, summary_trigger_tokens: MODEL_A_TRIGGER },
    { id: MODEL_B_ID, summary_trigger_tokens: MODEL_B_TRIGGER },
  ],
}

mock.module('@/queries/useAgentSettingsQueries', () => ({
  useRegistryQuery: () => ({ data: mockRegistry }),
  useUpdateAgentMutation: () => ({ mutateAsync: async () => ({}), isPending: false }),
  useAgentsQuery: () => ({
    data: {
      agents: [{
        name: 'code',
        model: MODEL_A_ID,
        summary_trigger_tokens: MODEL_A_TRIGGER,  // agent config model = A
        capabilities: undefined,
      }],
    },
    isLoading: false,
  }),
}))
mockChatViewModules({
  '@/utils/workspace': () => ({ saveLastWorkspace: () => {}, removeWorkspace: () => {}, workspaceLabel: (w: string) => w, sameWorkspacePath: (a: string, b: string) => a === b, getChatWorkspaceEntry: () => null, setChatWorkspaceEntry: () => {} }),
  '@/stores/useUIStore': () => ({
    useUIStore: (selector: (state: Record<string, unknown>) => unknown) => selector({
      uiOverlay: { kind: 'none' },
      overlayRequest: { kind: 'none' },
      toggleScheduler: () => {},
      toggleRunPicker: () => {},
      togglePalette: () => {},
      closeScheduler: () => {},
      closeRunPicker: () => {},
      closePalette: () => {},
    }),
  }),
  '@/queries/useAgentsQuery': () => ({
    useAgentsQuery: () => ({
      data: {
        agents: [{
          name: 'code',
          model: MODEL_A_ID,
          summary_trigger_tokens: MODEL_A_TRIGGER,
          capabilities: undefined,
        }],
      },
      isLoading: false,
    }),
  }),
})

// ── Store factory ─────────────────────────────────────────────────────────────

function makeStore(sessionModel: string | null) {
  return agentStoreModule(chatAgentState({
    agentStreams: {
      lead: {
        blocks: [{ type: 'user', content: 'hi', extra: {}, attachments: [] }],
        currentBlocks: [],
        status: 'idle',
        lastError: null,
        // Non-zero usage so headerTokens is defined and trigger is passed through
        usage: { promptTokens: 10_000, completionTokens: 500, totalTokens: 10_500, cachedTokens: 0 },
      },
    },
    sessionTitle: 'Test',
    sessionModel,
    streamLink: linkOf(true),
  }))
}

afterEach(() => {
  cleanup()
  capturedTrigger = undefined
})

import { AgentChatView } from '@/components/AgentChatView'
import { linkOf } from '@/stores/useAgentStore/link-state'
import { agentStoreModule, chatAgentState, mockChatViewModules } from '@/__tests__/helpers/chatview/chat-view-mocks'

describe('ContextMeter trigger — model switch', () => {
  it('uses the agent config model trigger when no session override', () => {
    mock.module('@/stores/useAgentStore', () => makeStore(null))
    render(<AgentChatView sessionId="test-session" workspace="/repo/project" />)
    expect(capturedTrigger).toBe(MODEL_A_TRIGGER)
  })

  it('uses the session model trigger when the session overrides to model B', () => {
    mock.module('@/stores/useAgentStore', () => makeStore(MODEL_B_ID))
    render(<AgentChatView sessionId="test-session" workspace="/repo/project" />)
    expect(capturedTrigger).toBe(MODEL_B_TRIGGER)
  })

  it('trigger differs between model A and model B', () => {
    expect(MODEL_A_TRIGGER).not.toBe(MODEL_B_TRIGGER)
    expect(MODEL_A_TRIGGER).toBeGreaterThan(MODEL_B_TRIGGER)
  })
})
