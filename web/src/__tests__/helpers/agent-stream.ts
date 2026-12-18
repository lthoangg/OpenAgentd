/**
 * Transcript fixtures: an idle agent stream as the store holds it, and the
 * content blocks the transcript tests feed `AgentView`.
 */
import type { ContentBlock } from '@/api/types'
import type { AgentStream } from '@/stores/useAgentStore'

/** An idle stream with no blocks and zero usage; `overrides` set the rest. */
export function agentStream(overrides: Partial<AgentStream> = {}): AgentStream {
  return {
    blocks: [],
    currentBlocks: [],
    currentText: '',
    currentThinking: '',
    status: 'idle',
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 },
    model: null,
    lastError: null,
    ...overrides,
  }
}

export const userBlock = (id: string, content: string): ContentBlock => ({ id, type: 'user', content })

export const textBlock = (id: string, content: string, timestamp?: Date): ContentBlock =>
  timestamp ? { id, type: 'text', content, timestamp } : { id, type: 'text', content }

export const thinkingBlock = (id: string, content: string): ContentBlock => ({ id, type: 'thinking', content })

/** A finished call of `toolName`. */
export const toolBlock = (id: string, toolName: string): ContentBlock => ({ id, type: 'tool', content: '', toolName, toolDone: true })
