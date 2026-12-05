/**
 * A ``team`` result, which the backend answers in plain text: the agent a
 * send, interrupt or stop named, as one row that reads the live roster over
 * the call's snapshot; the team a ``list`` gave, one row per agent; or the
 * text itself (an error in the error colour). Results saved as JSON before
 * ``team`` took over the old tools fall back to the generic view.
 */

import type { TeamMember } from '@/api/types'
import { parseTeamResult, type TeamResult, type TeamResultKind } from '@/utils/team-results'
import { TeamRow, teamRowProps, type TeamRowProps } from '../ToolCall/TeamRow'
import { isFailedResult } from '../ToolCall/toolResultStatus'
import { useTeamRoster, type TeamRoster } from '../ToolCall/useTeamRoster'
import { GenericResult } from './GenericResult'

/**
 * ``- <handle> in '<workspace>': <status>; session <id>``, one line of a ``list`` answer.
 * Answers stored before agent profiles were removed carry ``(<profile>)`` after the handle.
 */
const LIST_LINE = /^- (\S+#\d+)(?: \(.*?\))? in '(.*)': ([^;]+); session ([0-9a-fA-F-]{36})\s*$/

/** The state a result implies when the roster is not there to say. */
const SNAPSHOT_STATUS: Partial<Record<TeamResultKind, string>> = {
  started: 'working',
  busy: 'working',
  interrupted: 'working',
  stopped: 'stopped',
}

/** What a row shows: the live roster first (where the agent is now), the call's own words behind it. */
function rowFor(member: TeamMember | undefined, snapshot: TeamRowProps): TeamRowProps {
  return member ? teamRowProps(member) : snapshot
}

function targetRow(target: TeamResult, roster: TeamRoster | null): TeamRowProps {
  return rowFor(roster?.find(target.handle, target.sessionId), {
    handle: target.handle,
    status: SNAPSHOT_STATUS[target.kind] ?? null,
    sessionId: target.sessionId ?? null,
    workspace: target.workspace ?? null,
  })
}

type Piece = { type: 'text'; lines: string[] } | { type: 'row'; row: TeamRowProps }

function listPieces(text: string, roster: TeamRoster | null): Piece[] | null {
  const pieces: Piece[] = []
  for (const line of text.split('\n')) {
    const m = LIST_LINE.exec(line)
    if (m) {
      const [, handle, , status, sessionId] = m
      pieces.push({ type: 'row', row: rowFor(roster?.find(handle, sessionId), { handle, status: status.trim(), sessionId }) })
      continue
    }
    const last = pieces[pieces.length - 1]
    if (last?.type === 'text') last.lines.push(line)
    else pieces.push({ type: 'text', lines: [line] })
  }
  return pieces.some((piece) => piece.type === 'row') ? pieces : null
}

const TEXT_CLASS = 'whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-(--color-text-muted)'

export function TeamToolResult({ result }: { result: string }) {
  const text = result.trim()
  const target = parseTeamResult(text)
  const pieces = target ? null : listPieces(text, null)
  const roster = useTeamRoster(Boolean(target || pieces))

  if (isFailedResult(text)) {
    return (
      <p role="alert" data-team-error="" className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-(--color-error)">
        {text}
      </p>
    )
  }
  if (target) {
    return (
      <div className="flex flex-col gap-1">
        <TeamRow {...targetRow(target, roster)} />
        <p className={`px-1.5 ${TEXT_CLASS}`}>{text}</p>
      </div>
    )
  }
  const live = pieces ? listPieces(text, roster) : null
  if (live) {
    return (
      <div className="flex flex-col gap-1">
        {live.map((piece, index) =>
          piece.type === 'row' ? (
            <TeamRow key={`${piece.row.handle}:${index}`} {...piece.row} />
          ) : (
            <p key={index} className={`px-1.5 ${TEXT_CLASS}`}>{piece.lines.join('\n').trim()}</p>
          ),
        )}
      </div>
    )
  }
  return <GenericResult result={result} />
}
