/**
 * What a ``team`` call's answer says about the agent it reached, read from
 * the plain text the backend answers with (``appv3_agent::tools::team``,
 * ``sent_text`` and the stop branch). Only such answers reach the client
 * with the call (``appv3_db::api::result_rides_inline``): change both
 * together. Answers stored before ``workspace`` and ``team`` merged keep
 * their old words, which still parse.
 */

export type TeamResultKind = 'started' | 'delivered' | 'busy' | 'interrupted' | 'stopped' | 'owed_nothing'

export interface TeamResult {
  kind: TeamResultKind
  /** ``agent#<n>`` (older answers: ``<profile>#<n>``); for an answer from before the merge, the workspace's name when it named no agent. */
  handle: string
  /** Given when the answer names it: a new session, or a delivery to an idle one. */
  sessionId?: string
  /** Where a new session runs (``started``). */
  workspaceName?: string
  workspace?: string
  /** The send created this worktree first. */
  createdWorktree?: { name: string; branch: string | null }
}

const H = String.raw`(\S+#\d+)`
const UUID = String.raw`([0-9a-fA-F-]{36})`

const PATTERNS: Array<[RegExp, (m: RegExpExecArray) => TeamResult]> = [
  [new RegExp(String.raw`^${H} started in '(.+?)' \((.+?)\), session ${UUID}\.`), (m) => ({ kind: 'started', handle: m[1], workspaceName: m[2], workspace: m[3], sessionId: m[4] })],
  [new RegExp(String.raw`^Message delivered to ${H} \(session ${UUID}\)\.`), (m) => ({ kind: 'delivered', handle: m[1], sessionId: m[2] })],
  [new RegExp(String.raw`^Message delivered to ${H}[;.]`), (m) => ({ kind: 'delivered', handle: m[1] })],
  [new RegExp(String.raw`^${H} is busy:`), (m) => ({ kind: 'busy', handle: m[1] })],
  [new RegExp(String.raw`^${H} was interrupted\b`), (m) => ({ kind: 'interrupted', handle: m[1] })],
  [new RegExp(String.raw`^${H} stopped\.`), (m) => ({ kind: 'stopped', handle: m[1] })],
  [new RegExp(String.raw`^${H} owed you nothing\b`), (m) => ({ kind: 'owed_nothing', handle: m[1] })],
  // Before the merge: ``team`` named a "subagent '…'" …
  [/^Subagent '([^'\n]+)' (?:dispatched|was interrupted|stopped)/i, (m) => ({ kind: /stopped/i.test(m[0]) ? 'stopped' : /interrupted/i.test(m[0]) ? 'interrupted' : 'started', handle: m[1] })],
  [/^Message delivered to subagent '([^'\n]+)'/i, (m) => ({ kind: 'delivered', handle: m[1] })],
  // … and ``workspace`` sends named the workspace and the session.
  [
    new RegExp(String.raw`^Sent to '(.+?)' \((.+)\) — (new session|delivered to session|queued in busy session|stopped the running turn in session) ${UUID}\b`),
    (m) => ({
      kind: m[3] === 'new session' ? 'started' : m[3] === 'queued in busy session' ? 'busy' : m[3].startsWith('stopped') ? 'interrupted' : 'delivered',
      handle: m[1],
      workspaceName: m[1],
      workspace: m[2],
      sessionId: m[4],
    }),
  ],
]

const CREATED_RE = / Created worktree '(.+?)'(?: on branch (\S+?))?\./

/** The agent a ``team`` call's answer names, or ``null`` for an error, a list, a card's answer or any other text. */
export function parseTeamResult(result: string | null | undefined): TeamResult | null {
  const text = result?.trim()
  if (!text) return null
  const first = text.split('\n', 1)[0]
  for (const [re, build] of PATTERNS) {
    const m = re.exec(first)
    if (!m) continue
    const out = build(m)
    const created = CREATED_RE.exec(first)
    if (created) out.createdWorktree = { name: created[1], branch: created[2] ?? null }
    return out
  }
  return null
}
