/**
 * Where the spend went: per-workspace, per-session, per-model, and per-tool
 * breakdowns.
 *
 * Rows are ranked by the backend. Workspace, session, and model rows double
 * as filter shortcuts (click to narrow the whole overlay); tools are
 * informational.
 * Share bars have no track: the bar length is the comparison.
 *
 * A repository's row holds its worktrees and subfolders, and a session's
 * row the agent sessions it started: their numbers include them, and the
 * sidebar's count chip unfolds them, one indent in on a guide line. Rows
 * start folded; the session the view is narrowed to starts unfolded.
 */
import { useId, useState, type ReactNode } from 'react'
import { Bot, ChevronRight, GitBranch } from 'lucide-react'
import type { ObservabilitySummary, SessionUsage } from '@/api/client'
import { CountChip } from '@/components/Sidebar/CountChip'
import { Term, TERMS } from '@/components/ui/term'
import { SectionCard, SectionCardHeader, SectionCardRows } from '@/components/ui/section-card'
import { isChatWorkspacePath } from '@/queries/useChatWorkspace'
import { cn } from '@/lib/utils'
import { formatCompact, formatMs, formatPercent, formatSpend, formatTps, timeAgo } from '@/utils/telemetryFormat'
import { groupSessions, groupWorkspaces, sessionKey, sessionName, sharePct, workspaceName, type WorkspaceUsage } from './model'
import { ModelId } from './ModelId'

/** The last two folders of a path, so the part that differs stays visible. */
function tailPath(path: string): string {
  const parts = path.split('/').filter(Boolean)
  return parts.length <= 2 ? path : `…/${parts.slice(-2).join('/')}`
}

type ModelRow = ObservabilitySummary['by_model'][number]
type ToolRow = ObservabilitySummary['by_tool'][number]

const TOOL_PREVIEW = 8
const SESSION_PREVIEW = 8
const WORKSPACE_PREVIEW = 8

interface Metric {
  value: string
  tone?: 'default' | 'muted' | 'error' | 'zero'
}

/** A numeric column: header text (or a Term), and its fixed width so every row lines up. */
interface Column {
  header: ReactNode
  /** Plain-text header for screen readers and the phone layout. */
  label: string
  width: string
}

/**
 * A breakdown as a small table: a header row, the name column first, then
 * right-aligned numeric columns with fixed widths, and a chevron when rows
 * filter the view. In a narrow card (a phone, or Usage beside the chat) the
 * numbers drop under the name as labelled pairs, so a long name keeps its room.
 * A table with more than four columns (Models) needs a wider card for them.
 */
function BreakdownTable({
  nameHeader,
  columns,
  filterable,
  children,
}: {
  nameHeader: string
  columns: Column[]
  /** Rows narrow the view on click: leaves room for the chevron. */
  filterable: boolean
  children: ReactNode
}) {
  const template = `minmax(0,1fr) ${columns.map((c) => c.width).join(' ')}${filterable ? ' 0.75rem' : ''}`
  return (
    <div className={columns.length > 4 ? '@container/many' : '@container/few'} style={{ '--breakdown-cols': template } as React.CSSProperties}>
      {/* The rows name their own numbers, so only a header with a definition to open is read out. */}
      <div
        className="hidden gap-x-3 border-b border-(--color-border-subtle) px-3 py-2 text-meta text-(--color-text-muted) @min-[420px]/few:grid @min-[560px]/many:grid @min-[420px]/few:[grid-template-columns:var(--breakdown-cols)] @min-[560px]/many:[grid-template-columns:var(--breakdown-cols)]"
      >
        <span aria-hidden="true">{nameHeader}</span>
        {columns.map((c) => <span key={c.label} aria-hidden={typeof c.header === 'string' || undefined} className="text-right whitespace-nowrap">{c.header}</span>)}
        {filterable && <span />}
      </div>
      <SectionCardRows>{children}</SectionCardRows>
    </div>
  )
}

function BreakdownRow({
  label,
  detail,
  columns,
  metrics,
  share,
  innerShare = 0,
  shareTitle = 'Share of total spend',
  depth = 0,
  chip,
  onSelect,
  selectHint,
  filterable,
  selected = false,
}: {
  label: ReactNode
  detail?: ReactNode
  columns: Column[]
  /** One per column, in column order. */
  metrics: Metric[]
  share: number
  /** A light second segment after the bar: what the row's folded rows add (its agents' spend). */
  innerShare?: number
  /** What the share bar measures, for its tooltip. */
  shareTitle?: string
  /** Nesting level: a folded row sits one step in from its parent, on a guide line. */
  depth?: number
  /** The count chip that unfolds the rows under this one. */
  chip?: ReactNode
  onSelect?: () => void
  /** Screen-reader suffix for clickable rows, e.g. "show only this workspace". */
  selectHint?: string
  /** The table has a chevron column (some rows filter). */
  filterable: boolean
  /** The view is narrowed to this row: highlighted, and not a shortcut. */
  selected?: boolean
}) {
  const metricsId = useId()
  const name = (
    <>
      {label}
      {detail && <span className="ml-2 text-meta text-(--color-text-muted)">{detail}</span>}
    </>
  )
  const barTitle = `${shareTitle}: ${Math.round(share + innerShare)}%`
  return (
    <div
      data-breakdown-row=""
      aria-current={selected ? 'true' : undefined}
      style={depth > 0 ? { paddingLeft: `${0.75 + depth * 1.125}rem` } : undefined}
      className={cn(
        'relative flex w-full flex-col px-3 py-2 text-left',
        selected && 'bg-(--bg-key)',
        // The name is the row's button, stretched over the whole row; the row lifts with it.
        // A raw `:hover` selector is not gated like `hover:`, so it takes the hover media
        // itself: otherwise a tap on a phone leaves the row lifted.
        onSelect && 'transition-colors duration-(--motion-instant) [@media(hover:hover)]:has-[[data-row-select]:hover]:bg-(--bg-page) has-[[data-row-select]:focus-visible]:bg-(--bg-page)',
      )}
    >
      {depth > 0 && (
        <span
          aria-hidden="true"
          className="absolute inset-y-0 border-l border-(--color-border-subtle)"
          style={{ left: `${0.75 + (depth - 1) * 1.125 + 0.375}rem` }}
        />
      )}
      <span className="grid items-baseline gap-x-3 gap-y-1 @min-[420px]/few:[grid-template-columns:var(--breakdown-cols)] @min-[560px]/many:[grid-template-columns:var(--breakdown-cols)]">
        <span className="flex min-w-0 flex-col gap-1">
          <span className="flex min-w-0 items-center text-xs text-(--color-text)">
            {onSelect ? (
              <button
                type="button"
                data-row-select=""
                onClick={onSelect}
                aria-describedby={metricsId}
                title={selectHint ? `Filter: ${selectHint}` : undefined}
                className="min-w-0 truncate text-left before:absolute before:inset-0 focus-visible:-outline-offset-2"
              >
                {name}
                {selectHint && <span className="sr-only">, {selectHint}</span>}
              </button>
            ) : (
              <span className="min-w-0 truncate">{name}</span>
            )}
            {chip}
          </span>
          <span aria-hidden="true" title={barTitle} className="flex h-0.5 gap-px">
            <span className="block h-0.5 rounded-full bg-(--color-accent)/55" style={{ width: `${share}%` }} />
            {innerShare > 0 && <span className="block h-0.5 rounded-full bg-(--color-accent)/20" style={{ width: `${innerShare}%` }} />}
          </span>
        </span>
        <span id={metricsId} className="flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-meta tabular-nums @min-[420px]/few:contents @min-[560px]/many:contents">
          {metrics.map((m, i) => (
            <span
              key={columns[i]?.label ?? i}
              className={cn(
                'whitespace-nowrap @min-[420px]/few:text-right @min-[560px]/many:text-right',
                // Not measured: an empty cell in the table, no lone label in the stacked pairs.
                !m.value && 'hidden @min-[420px]/few:inline @min-[560px]/many:inline',
                m.tone === 'error'
                  ? 'text-(--color-error)'
                  : m.tone === 'muted'
                    ? 'text-(--color-text-muted)'
                    : m.tone === 'zero'
                      ? 'text-(--color-text-muted)'
                      : 'text-(--color-text)',
              )}
            >
              <span className="font-sans text-(--color-text-muted) @min-[420px]/few:sr-only @min-[560px]/many:sr-only">{columns[i]?.label} </span>
              {m.value || <span className="sr-only">not measured</span>}
            </span>
          ))}
        </span>
        {filterable && (
          <span aria-hidden="true" className="hidden text-(--color-text-muted) @min-[420px]/few:block @min-[560px]/many:block">
            {onSelect ? <ChevronRight size={12} className="size-3" /> : null}
          </span>
        )}
      </span>
    </div>
  )
}

/** The count chip that folds a row's checkouts or agents. */
function FoldChip({ kind, count, open, of, onToggle }: { kind: 'worktree' | 'agent'; count: number; open: boolean; of: string; onToggle: () => void }) {
  const noun = kind === 'agent' ? (count === 1 ? 'agent' : 'agents') : count === 1 ? 'worktree or folder' : 'worktrees and folders'
  return (
    <CountChip
      icon={kind === 'agent' ? Bot : GitBranch}
      count={count}
      active={open}
      expanded={open}
      aria-expanded={open}
      aria-label={`${open ? 'Fold' : 'Show'} ${count} ${noun} of ${of}`}
      title={open ? `Fold ${kind}s` : `Show ${kind}s`}
      onClick={onToggle}
      className="ml-2"
    />
  )
}

/**
 * Which rows the person folded or unfolded, by key, kept while the card is
 * mounted; a row they never touched takes its default.
 */
function useFolds(): [(key: string, byDefault: boolean) => boolean, (key: string, open: boolean) => void] {
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const isOpen = (key: string, byDefault: boolean) => chosen.get(key) ?? byDefault
  const set = (key: string, open: boolean) => setChosen((current) => new Map(current).set(key, open))
  return [isOpen, set]
}

/** The switch above the card names it (``BreakdownSwitch``); the header says how rows are sorted. */
function Header({ title, aside }: { title: string; aside?: ReactNode }) {
  return (
    <SectionCardHeader className="flex items-center justify-between gap-2">
      <span className="sr-only">{title}</span>
      {aside && <span className="font-normal text-(--color-text-muted)">{aside}</span>}
    </SectionCardHeader>
  )
}

function ShowAllButton({ expanded, total, noun, onToggle }: { expanded: boolean; total: number; noun: string; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={expanded}
      className="relative touch-hit w-full border-t border-(--color-border-subtle) px-3 py-1 text-left text-meta text-(--color-text-muted) transition-colors hover:bg-(--bg-page) hover:text-(--color-text) pointer-coarse:min-h-9 phone:min-h-(--phone-row)"
    >
      {expanded ? 'Show fewer' : `Show all ${total} ${noun}`}
    </button>
  )
}

const failedMetric = (n: number): Metric => (n > 0 ? { value: formatCompact(n), tone: 'error' } : { value: '0', tone: 'zero' })
const SPEND_HEADER = <Term definition={TERMS.spendEstimate}>Spend</Term>
const CACHE_HEADER = <Term definition={TERMS.cacheHit}>From cache</Term>
const SORTED = (byCost: boolean, noun: string) => (byCost ? 'Sorted by spend' : `Sorted by ${noun}`)

export function SessionsCard({
  rows,
  showWorkspace,
  selected = null,
  onSelect,
}: {
  rows: SessionUsage[]
  /** Off while a workspace filter makes it the same on every row. */
  showWorkspace: boolean
  /** The session the view is narrowed to; its own row is not a shortcut. */
  selected?: string | null
  onSelect: (sessionId: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [isOpen, setOpen] = useFolds()
  // Relative times are computed once per mount, like the turns table.
  const [now] = useState(() => Date.now())
  const groups = groupSessions(rows)
  const totalSpend = groups.reduce((sum, g) => sum + g.total.cost, 0)
  const totalTurns = groups.reduce((sum, g) => sum + g.total.turns, 0)
  const byCost = totalSpend > 0
  const visible = expanded ? groups : groups.slice(0, SESSION_PREVIEW)
  const selectedKey = selected === null ? null : sessionKey(selected)
  const columns: Column[] = [
    { header: 'Turns', label: 'Turns', width: '2.75rem' },
    { header: 'Failed', label: 'Failed', width: '2.75rem' },
    { header: CACHE_HEADER, label: 'From cache', width: '4.5rem' },
    { header: SPEND_HEADER, label: 'Spend', width: '3.75rem' },
  ]
  const share = (cost: number, turns: number) => (byCost ? sharePct(cost, totalSpend) : sharePct(turns, totalTurns))
  const row = (session: SessionUsage, metrics: Metric[], props: Partial<Parameters<typeof BreakdownRow>[0]>) => {
    const key = sessionKey(session.session_id)
    return (
      <BreakdownRow
        key={session.session_id}
        label={<span className={cn(session.deleted && 'text-(--color-text-muted)')}>{sessionName(session)}</span>}
        metrics={metrics}
        shareTitle={byCost ? 'Share of total spend' : 'Share of all turns'}
        share={0}
        columns={columns}
        filterable
        selected={key === selectedKey}
        onSelect={key === selectedKey ? undefined : () => onSelect(session.session_id)}
        selectHint="show only this session"
        {...props}
      />
    )
  }
  return (
    <SectionCard>
      <Header title="Sessions" aside={`${SORTED(byCost, 'turns')}${groups.some((g) => g.total.agentCount > 0) ? ' · agents included' : ''} · select to filter`} />
      <BreakdownTable nameHeader="Session" columns={columns} filterable>
        {visible.map(({ lead, agents, total }) => {
          const key = sessionKey(lead.session_id)
          // The group the view is narrowed to starts unfolded; the chip still folds it.
          const holdsSelected = key === selectedKey || agents.some((a) => sessionKey(a.row.session_id) === selectedKey)
          const open = agents.length > 0 && isOpen(`${key}:${holdsSelected}`, holdsSelected)
          const where = showWorkspace && lead.workspace !== null ? `${workspaceName(lead.workspace)}, ` : ''
          // A lead whose own turns are outside the range heads its agents with none of its own.
          const when = lead.turns === 0 && lead.estimated_cost_usd === 0 && agents.length > 0 ? 'agents only in this range' : timeAgo(lead.last_active_ms, now)
          const own = share(lead.estimated_cost_usd, lead.turns)
          return [
            row(lead, [
              { value: formatCompact(total.turns), tone: 'muted' },
              failedMetric(total.errors),
              { value: formatPercent(total.cachePercent), tone: 'muted' },
              { value: formatSpend(total.cost) },
            ], {
              detail: `${where}${when}`,
              share: own,
              innerShare: Math.max(0, share(total.cost, total.turns) - own),
              chip: agents.length > 0
                ? <FoldChip kind="agent" count={total.agentCount} open={open} of={sessionName(lead)} onToggle={() => setOpen(`${key}:${holdsSelected}`, !open)} />
                : undefined,
            }),
            ...(open
              ? agents.map(({ row: agent, depth }) => row(agent, [
                  { value: formatCompact(agent.turns), tone: 'muted' },
                  failedMetric(agent.errors),
                  { value: formatPercent(agent.cache_percent), tone: 'muted' },
                  { value: formatSpend(agent.estimated_cost_usd) },
                ], {
                  detail: agent.workspace !== null && agent.workspace !== lead.workspace ? workspaceName(agent.workspace) : undefined,
                  share: share(agent.estimated_cost_usd, agent.turns),
                  depth,
                }))
              : []),
          ]
        })}
      </BreakdownTable>
      {groups.length > SESSION_PREVIEW && (
        <ShowAllButton expanded={expanded} total={groups.length} noun="sessions" onToggle={() => setExpanded((v) => !v)} />
      )}
    </SectionCard>
  )
}

export function WorkspacesCard({
  rows,
  onSelect,
}: {
  rows: WorkspaceUsage[]
  onSelect: (workspace: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [isOpen, setOpen] = useFolds()
  const groups = groupWorkspaces(rows)
  const totalSpend = groups.reduce((sum, g) => sum + g.total.cost, 0)
  const totalTurns = groups.reduce((sum, g) => sum + g.total.turns, 0)
  const byCost = totalSpend > 0
  const visible = expanded ? groups : groups.slice(0, WORKSPACE_PREVIEW)
  const columns: Column[] = [
    { header: 'Turns', label: 'Turns', width: '2.75rem' },
    { header: 'Failed', label: 'Failed', width: '2.75rem' },
    { header: SPEND_HEADER, label: 'Spend', width: '3.75rem' },
  ]
  const share = (cost: number, turns: number) => (byCost ? sharePct(cost, totalSpend) : sharePct(turns, totalTurns))
  const metrics = (turns: number, errors: number, cost: number): Metric[] => [
    { value: formatCompact(turns), tone: 'muted' },
    failedMetric(errors),
    { value: formatSpend(cost) },
  ]
  const shareTitle = byCost ? 'Share of total spend' : 'Share of all turns'
  return (
    <SectionCard>
      <Header title="Workspaces" aside={`${SORTED(byCost, 'turns')}${groups.some((g) => g.checkouts.length > 0) ? ' · worktrees included' : ''} · select to filter`} />
      <BreakdownTable nameHeader="Workspace" columns={columns} filterable>
        {visible.map(({ path, label, checkouts, total }) => {
          const key = path ?? '__unrecorded__'
          const open = checkouts.length > 0 && isOpen(key, false)
          const detail = path === null
            ? 'Turns from before workspaces were tracked, or from deleted sessions'
            : isChatWorkspacePath(path) ? undefined : <span className="font-mono" title={path}>{tailPath(path)}</span>
          return [
            <BreakdownRow
              key={key}
              label={<span>{label}</span>}
              detail={detail}
              columns={columns}
              filterable
              metrics={metrics(total.turns, total.errors, total.cost)}
              share={share(total.cost, total.turns)}
              shareTitle={shareTitle}
              chip={checkouts.length > 0
                ? <FoldChip kind="worktree" count={checkouts.length} open={open} of={label} onToggle={() => setOpen(key, !open)} />
                : undefined}
              onSelect={path === null ? undefined : () => onSelect(path)}
              selectHint={checkouts.length > 0 ? 'show only this repository and its worktrees' : 'show only this workspace'}
            />,
            ...(open
              ? checkouts.map(({ row, label: name }) => (
                  <BreakdownRow
                    key={row.workspace}
                    label={<span className={cn(row.removed && 'text-(--color-text-muted)')}>{name}</span>}
                    detail={row.removed ? 'removed' : undefined}
                    columns={columns}
                    filterable
                    depth={1}
                    metrics={metrics(row.turns, row.errors, row.estimated_cost_usd)}
                    share={share(row.estimated_cost_usd, row.turns)}
                    shareTitle={shareTitle}
                    onSelect={() => onSelect(row.workspace as string)}
                    selectHint="show only this workspace"
                  />
                ))
              : []),
          ]
        })}
      </BreakdownTable>
      {groups.length > WORKSPACE_PREVIEW && (
        <ShowAllButton expanded={expanded} total={groups.length} noun="workspaces" onToggle={() => setExpanded((v) => !v)} />
      )}
    </SectionCard>
  )
}

export function ModelsCard({
  rows,
  filterable,
  onSelect,
}: {
  rows: ModelRow[]
  /** ``provider:model`` values the backend can filter by (turn models). */
  filterable: ReadonlySet<string>
  onSelect: (providerModel: string) => void
}) {
  const totalSpend = rows.reduce((sum, r) => sum + r.estimated_cost_usd, 0)
  const totalCalls = rows.reduce((sum, r) => sum + r.calls, 0)
  const byCost = totalSpend > 0
  const columns: Column[] = [
    { header: 'Calls', label: 'Calls', width: '2.75rem' },
    { header: <Term definition={TERMS.ttft}>TTFT p50</Term>, label: 'TTFT p50', width: '4rem' },
    { header: <Term definition={TERMS.tokPerSec}>tok/s</Term>, label: 'tok/s', width: '2.75rem' },
    { header: CACHE_HEADER, label: 'From cache', width: '4.5rem' },
    { header: SPEND_HEADER, label: 'Spend', width: '3.75rem' },
  ]
  const anyFilterable = rows.some((row) => filterable.has(row.provider_model))
  return (
    <SectionCard>
      <Header title="Models" aside={byCost ? 'Sorted by spend' : 'Sorted by calls'} />
      {rows.length === 0 ? (
        <p className="px-3 py-6 text-center text-xs text-(--color-text-muted)">No model calls in this range.</p>
      ) : (
        <BreakdownTable nameHeader="Model" columns={columns} filterable={anyFilterable}>
          {rows.map((row) => {
            // Speed only where it was measured (older spans lack it).
            const ttft = row.ttft_p50_ms ?? 0
            const tps = row.output_tps_p50 ?? 0
            const metrics: Metric[] = [
              { value: formatCompact(row.calls), tone: 'muted' },
              { value: formatMs(ttft), tone: 'muted' },
              { value: formatTps(tps).replace(' tok/s', ''), tone: 'muted' },
              { value: formatPercent(row.cache_percent), tone: 'muted' },
              { value: formatSpend(row.estimated_cost_usd) },
            ]
            return (
              <BreakdownRow
                key={row.provider_model}
                label={<ModelId id={row.provider_model} />}
                columns={columns}
                filterable={anyFilterable}
                metrics={metrics}
                share={byCost ? sharePct(row.estimated_cost_usd, totalSpend) : sharePct(row.calls, totalCalls)}
                shareTitle={byCost ? 'Share of total spend' : 'Share of all calls'}
                onSelect={filterable.has(row.provider_model) ? () => onSelect(row.provider_model) : undefined}
                selectHint="show only turns on this model"
              />
            )
          })}
        </BreakdownTable>
      )}
    </SectionCard>
  )
}

export function ToolsCard({ rows }: { rows: ToolRow[] }) {
  const [expanded, setExpanded] = useState(false)
  const maxCalls = Math.max(0, ...rows.map((r) => r.calls))
  const visible = expanded ? rows : rows.slice(0, TOOL_PREVIEW)
  const columns: Column[] = [
    { header: 'Calls', label: 'Calls', width: '2.75rem' },
    { header: <Term definition={TERMS.p95}>p95</Term>, label: 'p95', width: '4rem' },
    { header: 'Errors', label: 'Errors', width: '3rem' },
  ]
  return (
    <SectionCard>
      <Header title="Tools" aside="Sorted by calls" />
      {rows.length === 0 ? (
        <p className="px-3 py-6 text-center text-xs text-(--color-text-muted)">No tool calls in this range.</p>
      ) : (
        <>
          <BreakdownTable nameHeader="Tool" columns={columns} filterable={false}>
            {visible.map((row) => {
              const metrics: Metric[] = [
                { value: formatCompact(row.calls) },
                { value: formatMs(row.p95_ms), tone: 'muted' },
                failedMetric(row.errors),
              ]
              return (
                <BreakdownRow
                  key={row.tool}
                  label={<span className="font-mono">{row.tool}</span>}
                  columns={columns}
                  filterable={false}
                  metrics={metrics}
                  share={sharePct(row.calls, maxCalls)}
                  shareTitle="Calls, relative to the busiest tool"
                />
              )
            })}
          </BreakdownTable>
          {rows.length > TOOL_PREVIEW && (
            <ShowAllButton expanded={expanded} total={rows.length} noun="tools" onToggle={() => setExpanded((v) => !v)} />
          )}
        </>
      )}
    </SectionCard>
  )
}
