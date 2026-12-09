/**
 * The transcript of a saved chat whose first history page failed
 * (``historyLoad`` is ``unavailable``): says so and offers Retry, instead of
 * the empty "Ask anything" state, which would pass the chat off as empty.
 * Worded like ``ServerUnreachable`` when the connection dropped.
 */
import { AlertCircle, WifiOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { useAgentStore } from '@/stores/useAgentStore'
import { historyUnavailable } from '@/stores/useAgentStore/history-load-state'

export function HistoryUnavailable() {
  // Select the state itself: a selector that builds an object re-renders forever.
  const failure = historyUnavailable(useAgentStore((s) => s.historyLoad))
  const retry = useAgentStore((s) => s.retryHistory)
  if (!failure) return null
  return (
    <EmptyState
      fill={false}
      className="py-16"
      icon={failure.transient ? WifiOff : AlertCircle}
      tone={failure.transient ? 'muted' : 'error'}
      title={failure.transient ? "Can't reach the server" : "Couldn't load this session"}
      body={failure.transient ? 'This session loads once the server answers.' : failure.error}
      action={
        <Button type="button" onClick={() => void retry()}>
          Retry
        </Button>
      }
    />
  )
}
