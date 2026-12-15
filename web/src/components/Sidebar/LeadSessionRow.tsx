import { useEffect, type ComponentProps } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getSession } from '@/api/client/agent'
import { useAgentStore } from '@/stores/useAgentStore'
import { useSidebarViewStore } from '@/stores/useSidebarViewStore'
import { Collapsible } from '@/components/ui/collapsible'
import { useLeadAgentsQuery } from '@/queries/lead-agents'
import { workspaceLabel } from '@/utils/workspace'
import { SessionRow, SessionRowsSkeleton } from './SessionRow'
import { TREE_INDENT_PX } from './tree-indent'

/** How far up an open agent's leads are followed (agents of agents). */
const MAX_DEPTH = 4

/**
 * Opening an agent unfolds the leads above it, so its row is in view. It is
 * remembered like a tap: going back to the lead keeps it open, and a fold by
 * hand still folds, until another agent opens.
 */
export function useUnfoldOpenAgentLeads(currentSessionId: string | undefined): void {
  const parent = useAgentStore((state) => (state.sessionId === currentSessionId ? state.parentSessionId : null)) ?? null
  const chain = useQuery({
    queryKey: ['session', 'leads', parent],
    queryFn: async () => {
      const leads = [parent as string]
      let next = (await getSession(parent as string)).parent_session_id ?? null
      while (next && leads.length < MAX_DEPTH) {
        leads.push(next)
        next = (await getSession(next)).parent_session_id ?? null
      }
      return leads
    },
    enabled: Boolean(parent),
    staleTime: Infinity,
    retry: false,
  })
  // Nearest first; the lead itself unfolds before the rest of the chain is read.
  const leads = parent ? (chain.data ?? [parent]).join(' ') : ''
  useEffect(() => {
    const { unfoldedLeads, toggleLeadUnfolded } = useSidebarViewStore.getState()
    for (const lead of leads.split(' ')) if (lead && !unfoldedLeads.includes(lead)) toggleLeadUnfolded(lead)
  }, [leads])
}

type RowProps = ComponentProps<typeof SessionRow>

type LeadRowProps = Omit<RowProps, 'agentsOpen' | 'onAgentsToggle' | 'isCurrent' | 'isEditing'> & {
  currentSessionId?: string
  editingSessionId?: string | null
}

/**
 * A session row and, when it started agents with `team`, their rows folded
 * under it. Unfolded leads are remembered on this device.
 */
export function LeadSessionRow(props: LeadRowProps) {
  const { currentSessionId, editingSessionId = null, ...row } = props
  const { session } = row
  const open = useSidebarViewStore((state) => state.unfoldedLeads.includes(session.id))
  const toggle = useSidebarViewStore((state) => state.toggleLeadUnfolded)
  return (
    <>
      <SessionRow
        {...row}
        isCurrent={session.id === currentSessionId}
        isEditing={session.id === editingSessionId}
        agentsOpen={open}
        onAgentsToggle={toggle}
      />
      {(session.agents?.count ?? 0) > 0 && <LeadAgentFold {...props} open={open} />}
    </>
  )
}

/**
 * A lead's agents, folded under its row: one tree indent
 * on a guide line, oldest first, each row a lead in turn. The agents are
 * read once the fold opens.
 */
function LeadAgentFold({ open, ...props }: LeadRowProps & { open: boolean }) {
  const { session, currentSessionId, editingSessionId, ...row } = props
  const count = session.agents?.count ?? 0
  const agents = useLeadAgentsQuery(session.id, open)
  return (
    <Collapsible open={open} motion="input">
      <div
        data-lead-agents={session.id}
        className="space-y-px border-l border-(--color-border-subtle) pl-1"
        style={{ marginLeft: TREE_INDENT_PX }}
      >
        {agents.isLoading && <SessionRowsSkeleton rows={Math.min(count, 3)} />}
        {agents.data?.pages.flatMap((page) => page.data).map((agent) => (
          <LeadSessionRow
            key={agent.id}
            {...row}
            session={agent}
            path={agent.workspace || row.path}
            checkoutName={null}
            // An agent working in another workspace names it.
            contextLabel={agent.workspace && agent.workspace !== session.workspace ? workspaceLabel(agent.workspace) : null}
            agentRow
            currentSessionId={currentSessionId}
            editingSessionId={editingSessionId}
          />
        ))}
      </div>
    </Collapsible>
  )
}
