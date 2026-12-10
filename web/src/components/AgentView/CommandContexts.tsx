/**
 * The transcript's background-command contexts: how a row opens a command's
 * output in the dock (only where a dock can show it: a workspace is open),
 * and which of the session's commands still run, from the same waiting list
 * the "Waiting for" line reads (one shared query, which the event stream
 * refreshes when a command starts or exits).
 */
import { useContext, useMemo, type ReactNode } from 'react'
import { QueryClient, QueryClientContext, useQuery } from '@tanstack/react-query'

import { openCommandOutput } from '@/components/WorkspacePanel/open-command-output'
import { sessionWaitingQuery } from '@/queries/useSessionsQuery'
import { OpenCommandContext, RunningCommandsContext, type OpenCommand, type RunningCommands } from './open-command-context'

/** Stands in for the app's client where there is none, so the query stays off. */
const NO_CLIENT = new QueryClient()

function useRunningCommands(sessionId: string | undefined): RunningCommands {
  const client = useContext(QueryClientContext)
  const options = sessionWaitingQuery(sessionId)
  const items = useQuery({ ...options, enabled: options.enabled && Boolean(client) }, client ?? NO_CLIENT).data?.items
  return useMemo(() => {
    const running = new Map<number, number | null>()
    for (const item of items ?? []) {
      if (item.kind === 'command' && typeof item.number === 'number') {
        running.set(item.number, typeof item.started_at === 'number' ? item.started_at * 1000 : null)
      }
    }
    return running
  }, [items])
}

export function CommandContexts({ sessionId, canOpen, children }: { sessionId: string | undefined; canOpen: boolean; children: ReactNode }) {
  const openCommand = useMemo<OpenCommand | null>(
    () => (canOpen && sessionId ? (number, title) => openCommandOutput({ sessionId, number, title }) : null),
    [canOpen, sessionId],
  )
  const running = useRunningCommands(sessionId)
  return (
    <OpenCommandContext.Provider value={openCommand}>
      <RunningCommandsContext.Provider value={running}>{children}</RunningCommandsContext.Provider>
    </OpenCommandContext.Provider>
  )
}
