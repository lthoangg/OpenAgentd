/**
 * What the stream says about each agent's state: working, waiting, idle,
 * offline, or failed, and how a failure (the provider's above all) reaches the
 * transcript and the error banner.
 */
import { generateBlockId } from '@/utils/blocks'
import { applyFailure, isProviderFailure } from './failure-state'
import { appendLocalBlocks, ensureAgent } from './helpers'
import { applyRun, isLiveStatus, markRowRunning, reportAgents, setAgentStatus } from './run-state'
import { commitLiveBlocks } from './sse-turn'
import type { AgentError, AgentStore, StoreSet } from './types'
import type { ContentBlock } from '@/api/types'

/** When a refusal lifts (unix seconds), as the hosted model's error says; the stop card counts down to it. */
function resetsAtOf(d: Record<string, unknown> | undefined): number | undefined {
  return typeof d?.resets_at === 'number' ? d.resets_at : undefined
}

/**
 * The provider's failure as a card in the failed agent's transcript and the
 * lead's, once each. ``ended`` says whose live reply is over.
 */
function showProviderError(
  draft: AgentStore,
  agent: string | undefined,
  { title, message, code, details, resetsAt }: { title?: string; message: string; code?: string; details?: string; resetsAt?: number },
  ended: (target: string) => boolean,
) {
  const targets = new Set([agent, draft.leadName].filter((name): name is string => Boolean(name)))
  if (targets.size === 0) targets.add(Object.keys(draft.agentStreams)[0] || 'lead')
  const isShown = (b: ContentBlock) =>
    b.type === 'provider_status' && b.extra?.status === 'error' && (b.extra?.message === message || b.content === message)
  for (const target of targets) {
    ensureAgent(draft, target)
    const stream = draft.agentStreams[target]
    if (stream.currentBlocks.some(isShown) || stream.blocks.some(isShown)) continue
    if (ended(target)) commitLiveBlocks(draft, stream, Date.now())
    appendLocalBlocks(stream, [{
      id: generateBlockId(),
      type: 'provider_status',
      content: message,
      extra: {
        type: 'provider_status',
        status: 'error',
        title: title || 'Model error',
        message,
        code,
        details,
        resets_at: resetsAt,
        category: 'provider',
      },
      timestamp: new Date(),
    }])
  }
}

export function onAgentStatus(set: StoreSet, d: Record<string, unknown>) {
  const agent = d.agent as string
  const status = d.status as string
  set((draft) => {
    ensureAgent(draft, agent)
    if (status === 'working') {
      setAgentStatus(draft.agentStreams[agent], 'working')
      if (draft.liveAgentNames && !draft.liveAgentNames.includes(agent)) draft.liveAgentNames.push(agent)
      reportAgents(draft)
      // Only the sidebar's ``running`` badge depends on this. Patch that
      // one field rather than invalidating the whole list — an agent turn
      // emits one agent_status per member, so invalidating here used to
      // cost (members × loaded pages) sequential refetches per turn. Patch
      // once per turn: later members find the row already marked running.
      markRowRunning(draft)
    } else if (status === 'waiting_input') {
      // Suspended on ask_human: still live, but no tokens are coming.
      setAgentStatus(draft.agentStreams[agent], 'waiting_input')
      if (draft.liveAgentNames && !draft.liveAgentNames.includes(agent)) draft.liveAgentNames.push(agent)
    } else if (status === 'idle') {
      setAgentStatus(draft.agentStreams[agent], 'idle')
      if (draft.liveAgentNames && !draft.liveAgentNames.includes(agent)) draft.liveAgentNames.push(agent)
    } else if (status === 'offline') {
      setAgentStatus(draft.agentStreams[agent], 'offline')
      if (draft.liveAgentNames) draft.liveAgentNames = draft.liveAgentNames.filter((name) => name !== agent)
    } else if (status === 'error') {
      const meta = d.metadata as Record<string, unknown> | undefined
      const lastErr = (meta?.message as string) ?? (d.message as string) ?? null
      const errTitle = (meta?.title as string) ?? (d.title as string) ?? undefined
      const errCode = (meta?.code as string) ?? (d.code as string) ?? undefined
      const errCategory = (meta?.category as AgentError['category']) ?? (d.category as AgentError['category']) ?? undefined
      const errDetails = (meta?.details as string) ?? (d.details as string) ?? undefined
      const errResetsAt = resetsAtOf(meta) ?? resetsAtOf(d)

      setAgentStatus(draft.agentStreams[agent], 'error', lastErr)
      if (draft.leadName && draft.agentStreams[draft.leadName]) {
        setAgentStatus(draft.agentStreams[draft.leadName], 'error', lastErr)
      }
      if (draft.liveAgentNames && !draft.liveAgentNames.includes(agent)) draft.liveAgentNames.push(agent)

      if (lastErr) {
        applyFailure(draft, 'stream', {
          type: 'fail',
          error: {
            title: errTitle || `Agent '${agent}' error`,
            message: lastErr,
            code: errCode,
            category: errCategory || 'system',
            agent,
          },
        })
      }

      if (lastErr && isProviderFailure(errTitle, lastErr, errCode, errCategory)) {
        // The agent that failed is done; a lead told of a member's failure may
        // still be mid-turn.
        showProviderError(draft, agent, { title: errTitle, message: lastErr, code: errCode, details: errDetails, resetsAt: errResetsAt }, (target) => target === agent)
      }
    }
    if (status !== 'working') reportAgents(draft)
  })
}

export function onProviderStatus(set: StoreSet, d: Record<string, unknown>) {
  const agent = d.agent as string
  const status = d.status as string
  if (!agent || !status) return
  set((draft) => {
    ensureAgent(draft, agent)
    const blocks = draft.agentStreams[agent].currentBlocks
    const last = blocks[blocks.length - 1]
    // A call waiting out a network drop retries every few seconds
    // for as long as it takes: update one notice instead of stacking.
    if (status === 'retrying' && last?.type === 'provider_status' && last.extra?.status === 'retrying') {
      last.extra = d
      last.timestamp = new Date()
      return
    }
    blocks.push({
      id: generateBlockId(),
      type: 'provider_status',
      content: '',
      extra: d,
      timestamp: new Date(),
    })
  })
}

export function onError(set: StoreSet, d: Record<string, unknown>) {
  const message = (d.message as string) || 'The agent stopped without saying why.'
  const title = d.title as string | undefined
  const code = d.code as string | undefined
  const category = d.category as AgentError['category'] | undefined
  const agent = d.agent as string | undefined
  const details = d.details as string | undefined
  const resetsAt = resetsAtOf(d)

  set((draft) => {
    applyFailure(draft, 'stream', {
      type: 'fail',
      error: title || code || category || agent ? { title, message, code, category, agent } : message,
    })
    applyRun(draft, { type: 'end' })
    // The lead's mirrored status ends with the run it belongs to: left at
    // ``working`` it read as mid-turn and the next send steered a dead turn.
    const lead = draft.leadName ? draft.agentStreams[draft.leadName] : undefined
    if (lead && isLiveStatus(lead.status)) setAgentStatus(lead, 'error', message)

    if (isProviderFailure(title, message, code, category)) {
      // The turn is over: nothing more streams in ahead of the error.
      showProviderError(draft, agent, { title, message, code, details, resetsAt }, () => true)
    }
  })
}

export function onAgentNotConfigured(set: StoreSet, d: Record<string, unknown>) {
  const agent = d.agent as string
  set((draft) => {
    ensureAgent(draft, agent)
    setAgentStatus(draft.agentStreams[agent], 'error', d.message as string)
    draft.setupRequired = {
      agent,
      message: d.message as string,
      action: (d.action as { type?: string; tab?: string } | undefined) ?? {},
    }
    applyRun(draft, { type: 'end' })
  })
}
