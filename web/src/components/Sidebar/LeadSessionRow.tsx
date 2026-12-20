import { useEffect, useState, type ComponentProps } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getSession } from '@/api/client/agent'
import { useAgentStore } from '@/stores/useAgentStore'
import { useSidebarViewStore } from '@/stores/useSidebarViewStore'
import { Collapsible } from '@/components/ui/collapsible'
import { useLeadAgentsQuery } from '@/queries/lead-agents'
import { useAutomationRunsQuery } from '@/queries/automation-runs'
import { automationFoldKey } from './helpers'
import { workspaceLabel } from '@/utils/workspace'
import { SessionRow, SessionRowsSkeleton, ShowMoreRow } from './SessionRow'
import { TREE_INDENT_PX } from './tree-indent'

/** How far up an open agent's leads are followed (agents of agents). */
const MAX_DEPTH = 4

/** How many of a lead's agents its fold shows before Show more. */
export const LEAD_AGENTS_SHOWN = 5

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

type LeadRowProps = Omit<RowProps, 'agentsOpen' | 'onAgentsToggle' | 'runsOpen' | 'onRunsToggle' | 'isCurrent' | 'isEditing'> & {
  currentSessionId?: string
  editingSessionId?: string | null
}

/**
 * A session row and, when it started agents with `team`, their rows folded
 * under it; when it stands for an automation's runs (its ``automation``
 * summary), the runs folded under it the same way. Unfolded leads and
 * automations are remembered on this device.
 */
export function LeadSessionRow(props: LeadRowProps) {
  const { currentSessionId, editingSessionId = null, ...row } = props
  const { session } = row
  const automation = session.automation ?? null
  const runsKey = automation ? automationFoldKey(session.workspace || row.path, automation.name) : null
  const open = useSidebarViewStore((state) => state.unfoldedLeads.includes(session.id))
  const runsOpen = useSidebarViewStore((state) => runsKey !== null && state.unfoldedLeads.includes(runsKey))
  const toggle = useSidebarViewStore((state) => state.toggleLeadUnfolded)
  return (
    <>
      <SessionRow
        {...row}
        isCurrent={session.id === currentSessionId}
        isEditing={session.id === editingSessionId}
        agentsOpen={open}
        onAgentsToggle={toggle}
        runsOpen={runsOpen}
        onRunsToggle={automation ? toggle : undefined}
      />
      {(session.agents?.count ?? 0) > 0 && <LeadAgentFold {...props} open={open} />}
      {automation && automation.runs > 1 && (
        <AutomationRunsFold {...props} workspace={session.workspace || row.path} name={automation.name} count={automation.runs} open={runsOpen} />
      )}
    </>
  )
}

/**
 * An automation's runs, folded under the row that stands for them: one tree
 * indent on a guide line, newest first, each titled "Run N", then Show more
 * while the server has more. Read once the fold opens.
 */
function AutomationRunsFold({ open, workspace, name, count, ...props }: LeadRowProps & { open: boolean; workspace: string; name: string; count: number }) {
  // The lead row's session is replaced by each run's.
  const { session: _lead, currentSessionId, editingSessionId, ...row } = props
  const runs = useAutomationRunsQuery(workspace, name, open)
  const all = runs.data?.pages.flatMap((page) => page.data) ?? []
  return (
    <Collapsible open={open} motion="input">
      <div
        data-automation-runs={name}
        className="space-y-px border-l border-(--color-border-subtle) pl-1"
        style={{ marginLeft: TREE_INDENT_PX }}
      >
        {runs.isLoading && <SessionRowsSkeleton rows={Math.min(count, 3)} />}
        {all.map((run) => (
          <SessionRow
            key={run.id}
            {...row}
            session={run}
            path={run.workspace || row.path}
            checkoutName={null}
            runRow
            isCurrent={run.id === currentSessionId}
            isEditing={run.id === editingSessionId}
          />
        ))}
        {runs.hasNextPage && (
          <ShowMoreRow loading={runs.isFetchingNextPage} count={Math.max(count - all.length, 0)} onLoadMore={() => { void runs.fetchNextPage() }} />
        )}
      </div>
    </Collapsible>
  )
}

/**
 * A lead's agents, folded under its row: one tree indent on a guide line,
 * newest first, each row a lead in turn. The agents are read once the fold
 * opens. A long team shows its newest few, plus the open agent and any that
 * work, and a Show more row for the rest, so the sidebar keeps one scroller.
 */
function LeadAgentFold({ open, ...props }: LeadRowProps & { open: boolean }) {
  const { session, currentSessionId, editingSessionId, ...row } = props
  const count = session.agents?.count ?? 0
  const agents = useLeadAgentsQuery(session.id, open)
  const [showAll, setShowAll] = useState(false)
  // The server sends them oldest first.
  const all = (agents.data?.pages.flatMap((page) => page.data) ?? []).reverse()
  const shown = showAll
    ? all
    : all.filter((agent, index) => index < LEAD_AGENTS_SHOWN || agent.id === currentSessionId || agent.running)
  const hidden = all.length - shown.length
  return (
    <Collapsible open={open} motion="input">
      <div
        data-lead-agents={session.id}
        className="space-y-px border-l border-(--color-border-subtle) pl-1"
        style={{ marginLeft: TREE_INDENT_PX }}
      >
        {agents.isLoading && <SessionRowsSkeleton rows={Math.min(count, 3)} />}
        {shown.map((agent) => (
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
        {hidden > 0 && <ShowMoreRow loading={false} count={hidden} onLoadMore={() => setShowAll(true)} />}
        {showAll && all.length > LEAD_AGENTS_SHOWN && <ShowMoreRow loading={false} label="Show fewer" onLoadMore={() => setShowAll(false)} />}
      </div>
    </Collapsible>
  )
}
