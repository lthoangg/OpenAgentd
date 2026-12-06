/**
 * The big line under the chat header: the outcome of the latest finished
 * turn, as its headline (``utils/turn-headline``: the first sentence of the
 * final answer, cut at 90 characters, no model call). Gone while a turn
 * runs or before any answer. Headline type, 22px in a narrow panel.
 */
import { useAgentStore, type AgentStoreState } from '@/stores/useAgentStore'
import { lastTurnText } from '@/utils/format'
import { turnHeadline } from '@/utils/turn-headline'

export function latestHeadline(state: AgentStoreState): string | null {
  const stream = state.leadName ? state.agentStreams[state.leadName] : undefined
  if (!stream || stream.status === 'working' || stream.status === 'waiting_input' || stream.currentBlocks.length > 0) return null
  const last = stream.blocks[stream.blocks.length - 1]
  if (!last || last.type === 'user') return null
  return turnHeadline(lastTurnText(stream.blocks))
}

export function TurnHeadline() {
  const headline = useAgentStore(latestHeadline)
  if (!headline) return null
  return (
    <div className="mx-auto w-full max-w-3xl shrink-0 px-3 pt-3 sm:px-4">
      <h2 data-turn-headline="" className="text-headline font-semibold tracking-tight text-balance text-(--color-text) max-md:text-2xl">
        {headline}
      </h2>
    </div>
  )
}
