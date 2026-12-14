/**
 * Pure derivations for the telemetry overview: labels, per-day series, and
 * the handful of headline numbers. Kept out of the components so they are
 * easy to test and every view agrees on the definitions.
 */
import type { ObservabilitySummary, SessionUsage, SpanDetail } from '@/api/client'
import { isChatWorkspacePath } from '@/queries/useChatWorkspace'
import { pathBasename } from '@/utils/workspace'

/** Label for a workspace root; ``null`` is a turn recorded before v3.0.0. */
export function workspaceName(path: string | null): string {
  if (path === null) return 'Unknown workspace'
  if (isChatWorkspacePath(path)) return 'Chat'
  return pathBasename(path)
}

/** Display name for a ``by_session`` row: its title, else what it was. */
export function sessionName(row: Pick<SessionUsage, 'title' | 'deleted' | 'parent_session_id' | 'agent_name'>): string {
  if (row.title) return row.title
  if (row.deleted) return 'Deleted session'
  if (row.parent_session_id) return row.agent_name ? `${row.agent_name} sub-agent` : 'Sub-agent'
  return 'Untitled session'
}

/**
 * Session ids compare across the stored (hex) and API (hyphenated) forms:
 * spans record the id as the runner held it, while ``parent_session_id``
 * comes from the database in the API form.
 */
export function sessionKey(id: string): string {
  return id.replace(/-/g, '').toLowerCase()
}

export interface NestedSession {
  row: SessionUsage
  /** 0 for a session that started on its own, 1 for its sub-agents, and so on. */
  depth: number
}

/**
 * ``by_session`` rows with each sub-agent session listed under the session
 * that started it, keeping the backend's ranking among siblings. A
 * sub-agent whose parent is not in the list stays where it ranked.
 */
export function nestSessions(rows: SessionUsage[]): NestedSession[] {
  const present = new Set(rows.map((row) => sessionKey(row.session_id)))
  const children = new Map<string, SessionUsage[]>()
  const roots: SessionUsage[] = []
  for (const row of rows) {
    const parent = row.parent_session_id ? sessionKey(row.parent_session_id) : null
    if (parent !== null && present.has(parent) && parent !== sessionKey(row.session_id)) {
      children.set(parent, [...(children.get(parent) ?? []), row])
    } else {
      roots.push(row)
    }
  }
  const nested: NestedSession[] = []
  const seen = new Set<string>()
  const visit = (row: SessionUsage, depth: number) => {
    const key = sessionKey(row.session_id)
    if (seen.has(key)) return
    seen.add(key)
    nested.push({ row, depth })
    for (const child of children.get(key) ?? []) visit(child, depth + 1)
  }
  for (const row of roots) visit(row, 0)
  // Rows whose recorded parents form a cycle never hang off a root; keep them.
  for (const row of rows) visit(row, 0)
  return nested
}

/** A session someone started, with every agent session under it. */
export interface SessionGroup {
  lead: SessionUsage
  /** The lead's agents, each under the agent that started it (depth 1 and up). */
  agents: NestedSession[]
  /** The lead's own numbers plus all its agents', also those not listed. */
  total: { turns: number; errors: number; cost: number; cachePercent: number; agentCount: number }
}

/**
 * ``by_session`` rows folded into one group per lead, ranked by the total.
 * A row names its lead (``lead_session_id``); on older backends the lead is
 * the top of the ``parent_session_id`` chain among the rows, and the total
 * sums the rows listed.
 */
export function groupSessions(rows: SessionUsage[]): SessionGroup[] {
  const byKey = new Map(rows.map((row) => [sessionKey(row.session_id), row]))
  const leadKey = (row: SessionUsage): string => {
    if (row.lead_session_id) return sessionKey(row.lead_session_id)
    let key = sessionKey(row.session_id)
    const seen = new Set([key])
    for (let parent = byKey.get(key)?.parent_session_id; parent; parent = byKey.get(key)?.parent_session_id) {
      const next = sessionKey(parent)
      if (!byKey.has(next) || seen.has(next)) break
      seen.add(next)
      key = next
    }
    return key
  }
  const members = new Map<string, SessionUsage[]>()
  for (const row of rows) {
    const key = leadKey(row)
    members.set(key, [...(members.get(key) ?? []), row])
  }
  const groups: SessionGroup[] = []
  for (const [key, group] of members) {
    const lead = group.find((row) => sessionKey(row.session_id) === key) ?? group[0]
    const agents = nestSessions([lead, ...group.filter((row) => row !== lead)])
      .filter(({ row }) => row !== lead)
      .map(({ row, depth }) => ({ row, depth: Math.max(1, depth) }))
    // A lead alone is its own total (older backends send no ``with_agents``).
    const all = lead.with_agents ?? (group.length === 1
      ? { turns: lead.turns, errors: lead.errors, estimated_cost_usd: lead.estimated_cost_usd, cache_percent: lead.cache_percent, agent_count: 0 }
      : undefined)
    const sum = (pick: (row: SessionUsage) => number) => group.reduce((total, row) => total + pick(row), 0)
    const input = sum((row) => row.input_tokens)
    groups.push({
      lead,
      agents,
      total: all
        ? { turns: all.turns, errors: all.errors, cost: all.estimated_cost_usd, cachePercent: all.cache_percent, agentCount: all.agent_count }
        : {
            turns: sum((row) => row.turns),
            errors: sum((row) => row.errors),
            cost: sum((row) => row.estimated_cost_usd),
            cachePercent: input > 0 ? (sum((row) => row.cached_tokens) / input) * 100 : 0,
            agentCount: agents.length,
          },
    })
  }
  return groups.sort((a, b) => b.total.cost - a.total.cost || b.total.turns - a.total.turns)
}

export type WorkspaceUsage = NonNullable<ObservabilitySummary['by_workspace']>[number]

/** A repository (or a plain folder) with the worktrees and subfolders filed under it. */
export interface WorkspaceGroup {
  /** The repository's path; ``null`` for turns no workspace was recorded for. */
  path: string | null
  /** Its own row; ``null`` when only its checkouts had turns in the range. */
  row: WorkspaceUsage | null
  label: string
  /** Ranked by spend; each named by its folder. */
  checkouts: Array<{ row: WorkspaceUsage; label: string }>
  total: { turns: number; errors: number; cost: number }
}

/** ``…/parent/name``'s ``parent/name``, for two folders with one name. */
function parentAndName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.slice(-2).join('/') || path
}

/**
 * ``by_workspace`` rows with each worktree and subfolder folded under its
 * repository (``repository``), ranked by the total. Folders that share a
 * name are told apart by their parent folder.
 */
export function groupWorkspaces(rows: WorkspaceUsage[]): WorkspaceGroup[] {
  const groups = new Map<string | null, WorkspaceGroup>()
  const groupFor = (path: string | null) => {
    let group = groups.get(path)
    if (!group) {
      group = { path, row: null, label: workspaceName(path), checkouts: [], total: { turns: 0, errors: 0, cost: 0 } }
      groups.set(path, group)
    }
    return group
  }
  for (const row of rows) {
    const group = groupFor(row.repository ?? row.workspace)
    if (row.repository && row.workspace !== null) group.checkouts.push({ row, label: pathBasename(row.workspace) })
    else group.row = row
    group.total.turns += row.turns
    group.total.errors += row.errors
    group.total.cost += row.estimated_cost_usd
  }
  const list = [...groups.values()]
  const names = new Map<string, number>()
  for (const group of list) names.set(group.label, (names.get(group.label) ?? 0) + 1)
  for (const group of list) {
    if (group.path !== null && (names.get(group.label) ?? 0) > 1) group.label = parentAndName(group.path)
    group.checkouts.sort((a, b) => b.row.estimated_cost_usd - a.row.estimated_cost_usd || b.row.turns - a.row.turns)
  }
  return list.sort((a, b) => b.total.cost - a.total.cost || b.total.turns - a.total.turns)
}

/**
 * The workspace filter's options: repositories in the facets' order, each
 * followed by its worktrees and subfolders (``repositories``: checkout →
 * repository), named by their folder one step in.
 */
export function workspaceOptions(paths: string[], repositories: Record<string, string> = {}): Array<{ path: string; label: string; depth: 0 | 1 }> {
  const under = new Map<string, string[]>()
  for (const path of paths) {
    const repo = repositories[path]
    if (repo) under.set(repo, [...(under.get(repo) ?? []), path])
  }
  const options: Array<{ path: string; label: string; depth: 0 | 1 }> = []
  const placed = new Set<string>()
  const place = (path: string, depth: 0 | 1) => {
    if (placed.has(path)) return
    placed.add(path)
    options.push({ path, label: depth === 0 ? workspaceName(path) : pathBasename(path), depth })
    if (depth === 0) for (const checkout of under.get(path) ?? []) place(checkout, 1)
  }
  for (const path of paths) {
    const repo = repositories[path]
    // A checkout whose repository had no turns of its own heads its group itself.
    if (repo && paths.includes(repo)) continue
    place(path, 0)
  }
  // Two repositories with one name are told apart by their parent folder, as in the breakdown.
  const names = new Map<string, number>()
  for (const o of options) if (o.depth === 0) names.set(o.label, (names.get(o.label) ?? 0) + 1)
  return options.map((o) => (o.depth === 0 && (names.get(o.label) ?? 0) > 1 ? { ...o, label: parentAndName(o.path) } : o))
}

export interface DayPoint {
  /** ``YYYY-MM-DD`` (UTC, matching the backend buckets). */
  day: string
  turns: number
  failed: number
  cost: number
}

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10)
}

/**
 * One point per UTC day from the window start to its end, zero-filled so the
 * chart's x-axis is continuous even on quiet days.
 */
export function dailySeries(summary: ObservabilitySummary): DayPoint[] {
  const byDay = new Map(summary.daily_turns.map((d) => [d.day, d]))
  const start = new Date(summary.window_start)
  const end = new Date(summary.window_end)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return summary.daily_turns.map((d) => ({ day: d.day, turns: d.turns, failed: d.errors, cost: d.estimated_cost_usd ?? 0 }))
  }
  const points: DayPoint[] = []
  const cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()))
  const last = utcDay(end)
  // Bounded by the 90-day API maximum; the guard only protects bad input.
  for (let i = 0; i < 400; i += 1) {
    const day = utcDay(cursor)
    const d = byDay.get(day)
    points.push({ day, turns: d?.turns ?? 0, failed: d?.errors ?? 0, cost: d?.estimated_cost_usd ?? 0 })
    if (day >= last) break
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return points
}

export interface Headline {
  spend: number
  /** What agent sessions spent; 0 on backends that do not report it. */
  agentSpend: number
  spendPerTurn: number
  turns: number
  failedTurns: number
  turnP50: number
  turnP95: number
  /** Time to first streamed output of an LLM call (ms); 0 when unmeasured. */
  ttftP50: number
  ttftP95: number
  /** Output tokens per second: median and the slow 5th percentile. */
  tpsP50: number
  tpsP5: number
  inputTokens: number
  outputTokens: number
  cachePercent: number
  cachedTokens: number
}

export function headline(summary: ObservabilitySummary): Headline {
  const { totals, latency_ms: latency } = summary
  const failedTurns = summary.daily_turns.reduce((sum, d) => sum + d.errors, 0)
  return {
    spend: totals.estimated_cost_usd,
    agentSpend: totals.agent_cost_usd ?? 0,
    spendPerTurn: totals.turns > 0 ? totals.estimated_cost_usd / totals.turns : 0,
    turns: totals.turns,
    failedTurns,
    turnP50: latency.turn_p50,
    turnP95: latency.turn_p95,
    ttftP50: latency.ttft_p50 ?? 0,
    ttftP95: latency.ttft_p95 ?? 0,
    tpsP50: summary.output_tps?.p50 ?? 0,
    tpsP5: summary.output_tps?.p5 ?? 0,
    inputTokens: totals.input_tokens,
    outputTokens: totals.output_tokens,
    cachePercent: totals.cache_percent,
    cachedTokens: totals.cached_tokens,
  }
}

/** Share of ``part`` in ``total`` as a 0–100 width, never NaN. */
export function sharePct(part: number, total: number): number {
  if (!(total > 0) || !(part > 0)) return 0
  return Math.min(100, (part / total) * 100)
}

/** Conversation id the backend records for runs outside a session. */
const NO_SESSION = 'no-session'
/** Mirrors the backend's ``WORKSPACE_ATTR`` on ``agent_run`` spans. */
const WORKSPACE_ATTR = 'openagentd.workspace'

function attrString(attrs: Record<string, unknown>, key: string): string | null {
  const value = attrs[key]
  return typeof value === 'string' && value !== '' ? value : null
}

function attrNumber(attrs: Record<string, unknown>, key: string): number {
  const raw = attrs[key]
  const n = typeof raw === 'number' ? raw : Number(raw)
  return Number.isFinite(n) ? n : 0
}

export interface TraceSummary {
  startMs: number
  durationMs: number
  agentName: string | null
  /** ``undefined`` when the trace has no turn span; ``null`` when unrecorded. */
  workspace: string | null | undefined
  providerModel: string | null
  sessionId: string | null
  inputTokens: number
  outputTokens: number
  cost: number
  failed: boolean
}

/**
 * Header facts for one trace, computed from its spans with the same rules
 * as the backend's trace list: the first ``agent_run`` span names the turn,
 * and usage sums over the turn's other spans (LLM calls, summarization,
 * titles). A sub-agent's turn is written into its lead's trace; its spans
 * carry their own ``run_id`` and count toward its own row, not this one.
 */
export function traceSummary(spans: SpanDetail[]): TraceSummary {
  const runs = spans.filter((s) => s.name.startsWith('agent_run'))
  const run = runs[0]
  const runId = run ? attrString(run.attributes, 'run_id') : null
  const ownSpan = (span: SpanDetail): boolean => {
    if (!run) return true
    const id = attrString(span.attributes, 'run_id')
    // Spans recorded without a run id belong to the trace's only turn.
    return id === null ? runs.length === 1 : id === runId
  }
  let startMs = Infinity
  let endMs = -Infinity
  let inputTokens = 0
  let outputTokens = 0
  let cost = 0
  for (const span of spans) {
    startMs = Math.min(startMs, span.start_ms)
    endMs = Math.max(endMs, span.end_ms)
    if (span.name.startsWith('agent_run') || !ownSpan(span)) continue
    inputTokens += attrNumber(span.attributes, 'gen_ai.usage.input_tokens')
    outputTokens += attrNumber(span.attributes, 'gen_ai.usage.output_tokens')
    cost += attrNumber(span.attributes, 'gen_ai.usage.estimated_cost_usd')
  }
  const attrs = run?.attributes ?? {}
  const provider = attrString(attrs, 'gen_ai.provider.name')
  const model = attrString(attrs, 'gen_ai.request.model')
  const conversation = attrString(attrs, 'gen_ai.conversation.id')
  return {
    startMs: Number.isFinite(startMs) ? startMs : 0,
    durationMs: run ? run.duration_ms : Math.max(0, endMs - startMs),
    agentName: attrString(attrs, 'gen_ai.agent.name'),
    workspace: run ? attrString(attrs, WORKSPACE_ATTR) : undefined,
    providerModel: provider && model ? `${provider}:${model}` : model,
    sessionId: conversation && conversation !== NO_SESSION ? conversation : null,
    inputTokens,
    outputTokens,
    cost,
    failed: run ? run.status === 'ERROR' : spans.some((s) => s.status === 'ERROR'),
  }
}
