/**
 * ToolCall — inline record of a tool invocation.
 *
 * Visual language follows the pencil source (nodes ``dqwZw`` / ``LJOUY``)
 * and the canonical spec at ``applications.md#tool-call-row``:
 *
 *   - Collapsed row: no card fill; sits on the ambient chat surface.
 *   - Header row: muted mono tool label, target, and the result at the right edge; no icon.
 *   - Expanded body: separate bordered inspector with section panels so
 *     args/results read as secondary diagnostic content.
 *
 * Running state is carried by subtle header animation, also while a
 * background command the call started still runs; that row opens the
 * command's output in the dock instead of unfolding. The row makes no
 * success/failure claim and shows no result summary: most tools' output
 * stays on the server (``resultBytes``) and is fetched when the row opens.
 * The row opens only when the user opens it, live output included: a
 * streaming tool never unfolds (or folds) the transcript by itself.
 *
 * The per-tool header/args customisation lives in ``./display.tsx``;
 * this module owns only the chrome (collapse, copy, the row's menu, motion).
 */

import { formatDuration } from '@/utils/format'
import { useContext, useEffect, useId, useRef, useState, useMemo, useCallback, memo } from 'react'
import { FileText, GitBranch } from 'lucide-react'
import { previewsAvailable } from '@/api/preview'
import { APP_EVENTS, dispatchAppEvent } from '@/lib/app-events'
import { ToolResult } from '../ToolResult'
import { tryParseJSON } from '../ToolResult/GenericResult'
import type { ChatMenuItem } from '../ChatContextMenu'
import { FileRefContext } from '../FileRefLink'
import { useOpenCommand, useRunningCommand } from '../AgentView/open-command-context'
import { workspaceRelativePath } from '@/utils/file-refs'
import { AskUser, useShowsConfirmationCard } from '../AskUser'
import { PlanReviewCard } from '../PlanReview/PlanReviewCard'
import { isPreviewTool, isPreviewOpenSuccess, previewTargetFromArgs, requestOpenPreview } from '../Preview/preview-events'
import { parseTeamResult } from '@/utils/team-results'
import { PINNED_HEADER, useCloseInPlace } from '@/hooks/transcript-scroll/useStickyFold'
import { cn } from '@/lib/utils'
import { Collapsible } from '@/components/ui/collapsible'
import { getToolDisplay } from './display'
import { webHalf } from './displayArgs'
import { HighlightedCode } from './HighlightedCode'
import { CommandOutput } from './CommandOutput'
import { DiffView } from './DiffView'
import { ReadView } from './ReadView'
import { parseScriptResult, scriptRunSummary } from './scriptTrace'
import type { ScriptRunSummary } from '@/api/types'
import { ImageViewChip } from './ImageViewChip'
import { parseImageRead } from './imageRead'
import { TOOL_CHIP_CLASS } from './chipStyles'
import { CopyButton } from '@/components/ui/copy-button'
import { MiddleCut } from '@/components/ui/text/middle-cut'
import { SectionHeader } from './SectionHeader'
import { ToolRow } from './ToolRow'
import { subscribeLiveClock } from './liveClock'
import { TeamMemberButton, TeamMemberChip } from './RowLink'
import { mcpSignInServer } from './mcpSignIn'
import { McpSignInChips } from './McpSignInChips'
import { MemoryChips } from './MemoryChips'
import { MemoryView } from './MemoryView'
import { memoryRoom, memoryShowsDetails, memorySummary, parseMemoryResult } from './memoryResult'
import { getDiffStats } from './diffUtils'
import { isFailedResult } from './toolResultStatus'
import { parseBackgroundStart, parseShellOutcome } from './summary'
import { useToolArguments, useToolResult } from './useToolResult'
import { toolFileTargets } from './fileTargets'
import type { ToolCallState } from './types'
import { isAskHuman, isPlanSubmission, opensConfirmation } from '@/utils/tool-names'
import { GoalClaimCard } from '../GoalClaimCard'
import { UPDATE_GOAL_TOOL } from '@/lib/goal'
import { lazySurface } from '@/lib/lazy-surface'
import { LoadFailed } from './LoadFailed'
import { useApprovalLabel } from './approvalStatus'

// The body of an open `script` row, which shows only once the row is opened:
// kept out of the startup bundle and prefetched while the app is idle.
const ScriptView = lazySurface(() => import('./ScriptView'), 'ScriptView')

/** Matches ``appv3_agent::tools::plan::PLAN_TOOL``. */
const PLAN_TOOL = 'plan'
const TEAM_TOOL = 'team'
const SCRIPT_TOOL = 'script'

interface ToolCallProps {
  name: string
  args?: string
  done?: boolean
  liveOutput?: string
  result?: string // tool response content
  /** Bytes of output that stayed on the server; fetched when the row opens. */
  resultBytes?: number
  /** A finished ``script`` call whose result stayed on the server: what its closed row says. */
  scriptRun?: ScriptRunSummary
  /** A failed ``shell`` call whose result stayed on the server: the exit code the server sent with it, shown on the collapsed row. */
  exitCode?: number
  /**
   * Set when ``args`` is the short form history sends (a shell call without
   * its command, a patch's files, a plan without its Markdown): the full
   * arguments' size. They are fetched when the row opens.
   */
  argsBytes?: number
  /** What the permission gate did (``extra.permission``): its approval label. */
  permission?: string
  durationMs?: number
  startedAt?: number
  /** Needed by ``ask_human`` to match the call against the open question. */
  toolCallId?: string
}

function parseJsonStrings(val: unknown): unknown {
  if (typeof val === 'string') {
    const trimmed = val.trim()
    if (
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    ) {
      const parsed = tryParseJSON(trimmed)
      if (parsed !== null && typeof parsed === 'object') {
        return parseJsonStrings(parsed)
      }
    }
    return val
  }
  if (Array.isArray(val)) {
    return val.map(parseJsonStrings)
  }
  if (val !== null && typeof val === 'object') {
    const res: Record<string, unknown> = {}
    for (const key of Object.keys(val)) {
      res[key] = parseJsonStrings((val as Record<string, unknown>)[key])
    }
    return res
  }
  return val
}

/** The args as the details view shows them: JSON-encoded strings unwrapped, pretty-printed. */
function formatArgsDetails(formattedArgs: string | null | undefined): string {
  if (!formattedArgs) return ''
  const parsed = tryParseJSON(formattedArgs)
  if (parsed !== null && typeof parsed === 'object') {
    return JSON.stringify(parseJsonStrings(parsed), null, 2)
  }
  return formattedArgs
}

const MAX_LIVE_LINES = 100

// The shared live clock moved to ./liveClock (ToolResult uses it too); the
// reader's work row still imports it from here.
export { subscribeLiveClock }

function clampLiveOutput(output: string | undefined): string | undefined {
  if (!output) return undefined
  if (output.length < 50_000) return output
  const lines = output.split('\n')
  if (lines.length <= MAX_LIVE_LINES) return output
  return `… [${lines.length - MAX_LIVE_LINES} earlier lines hidden while streaming]\n` + lines.slice(-MAX_LIVE_LINES).join('\n')
}

const APPROVAL_TONE = {
  wait: 'text-(--accent-orange-text)',
  refused: 'text-(--color-diff-del-text)',
  muted: '',
} as const

export const ToolCall = memo(function ToolCall({ name, args, done, liveOutput, result: inlineResult, resultBytes, scriptRun: sentScriptRun, exitCode: sentExitCode, argsBytes, durationMs, startedAt, toolCallId, permission }: ToolCallProps) {
  // Hooks must be called unconditionally — before any early returns
  // Closed until the user opens it; nothing opens the row on its own.
  const [expanded, setManualExpanded] = useState(false)
  // The open details region: the row's toggle and every section header point at it.
  const detailsId = useId()
  const liveOutputRef = useRef<HTMLPreElement>(null)
  const isAttachedRef = useRef(true)
  const [now, setNow] = useState(() => Date.now())
  // The enter animation marks a tool that just joined a live transcript, so
  // it is decided once, at mount: a row that mounts finished is history (a
  // reopen, a revealed turn, an older page, a reconnect replay), and
  // animating those started hundreds of compositor animations at once.
  const [animatesIn] = useState(() => !done)
  // The output stayed on the server: the row fetches it once opened.
  const onServer = Boolean(done) && inlineResult === undefined && resultBytes !== undefined && Boolean(toolCallId)
  // The fetch waits for the user to open the row.
  const [fetchWanted, setFetchWanted] = useState(false)
  const remote = useToolResult(toolCallId, onServer, fetchWanted)
  const result = inlineResult ?? remote.text
  // Short arguments: the row reads them; the open details need the full ones.
  // A described shell call's live event carries only its description
  // (`publisher::stream_arguments`): its command comes from history.
  // A `stop` call has no command to fetch.
  const shellArgsOmitted = name === 'shell' && Boolean(done) && typeof args === 'string' && !/"(command|stop)"\s*:/.test(args)
  const argsOnServer = (argsBytes !== undefined || shellArgsOmitted) && Boolean(toolCallId)
  const remoteArgs = useToolArguments(toolCallId, argsOnServer, fetchWanted)
  const fullArgs = argsOnServer ? remoteArgs.text : args
  const awaitingArgs = argsOnServer && fullArgs === undefined
  // A change to OpenAgentd's setup waits on the user's Apply / Cancel.
  const confirmationCard = useShowsConfirmationCard(opensConfirmation(name, args ?? undefined), toolCallId, result)
  // Waiting for the user's approval, how they answered, or why it did not run.
  const approvalLabel = useApprovalLabel(toolCallId, permission)

  // Status: start (name only) → running (args) → done. No success/failure:
  // the agent reads its tools' output and acts on a failure itself.
  const isPending = args === undefined || args === null
  const isRunning = !isPending && !done
  const state: ToolCallState = isPending ? 'start' : isRunning ? 'running' : 'success'
  // A call waiting for approval has not started: no sweep, no clock.
  const awaitingApproval = approvalLabel?.tone === 'wait'

  // Me: getToolDisplay/getDiffStats are pure functions of (name, args,
  // result) — memoize them so ToolCall's own 1s elapsed-timer tick
  // (`now`, below) doesn't re-run a full JSON.parse and, for edit/patch/
  // write, an O(oldLines*newLines) diff on every tick for the entire
  // lifetime of a running tool call just to redraw the duration label.
  const { header, headerTitle, fileName, fullTarget, language, suppressResult } =
    useMemo(() => getToolDisplay(name, args), [name, args])
  // `web` shows its result as a search's hits or a fetched page, by its arguments.
  const resultTool = name === 'web' ? webHalf(args) : name
  // The details show the full arguments, once here.
  const { formattedArgs } = useMemo(
    () => (fullArgs === undefined ? { formattedArgs: null } : getToolDisplay(name, fullArgs)),
    [name, fullArgs],
  )
  const usesDiffView = name === 'patch'
  const usesReadView = name === 'read'
  const usesScriptView = name === SCRIPT_TOOL
  const usesMemoryView = name === 'memory'
  // A memory row opens only when it has a change or a result to show.
  const memoryShows = useMemo(() => usesMemoryView && fullArgs !== undefined && memoryShowsDetails(fullArgs, result), [usesMemoryView, fullArgs, result])
  // A finished script's call count and save note: from its result once that
  // is here, until then from what the server sent with the call.
  const scriptRun = useMemo(() => {
    if (!usesScriptView || !done) return null
    const run = parseScriptResult(result)
    return run ? scriptRunSummary(run) : sentScriptRun ?? null
  }, [usesScriptView, done, result, sentScriptRun])
  const diffStats = useMemo(
    () => usesDiffView && args && !isFailedResult(result) ? getDiffStats(name, args, result) : null,
    [usesDiffView, name, args, result],
  )
  const previewTarget = useMemo(
    () => (isPreviewTool(name) && done && isPreviewOpenSuccess(result) && previewsAvailable() ? previewTargetFromArgs(args) : null),
    [name, done, result, args],
  )
  // A saved plan opens in the Plan tab.
  const planLink = name === PLAN_TOOL && done && !isFailedResult(result) ? 'Open plan' : null
  // The agent a team call started or messaged (here or in another workspace):
  // its state sits in the call's row, and a tap on it opens the session
  // (``RowLink``).
  const teamTarget = useMemo(
    () => (name === TEAM_TOOL && done ? parseTeamResult(result) : null),
    [name, done, result],
  )
  // An image the agent read opens in the dock.
  const imageRead = useMemo(() => (name === 'read' && done ? parseImageRead(result) : null), [name, done, result])
  // A memory save says what it saved, with Open page.
  const memoryOutcome = useMemo(() => (name === 'memory' && done ? parseMemoryResult(result) : null), [name, done, result])
  // A call refused because its MCP server waits on sign-in offers Sign in here.
  const signInServer = useMemo(() => (name === 'mcp' && done ? mcpSignInServer(result) : null), [name, done, result])
  // Without arguments getToolDisplay returns ``header: null``, and the row
  // falls back to the raw tool name below.
  const visibleHeader = header
  const shownResult = suppressResult ? undefined : result
  const rawLiveOutput = (suppressResult || shownResult) ? undefined : liveOutput
  const shownLiveOutput = done ? rawLiveOutput : clampLiveOutput(rawLiveOutput)
  const hasReadResult = usesReadView || (usesScriptView && Boolean(args))
  const isScheduleTaskList = name === 'schedule' && shownResult?.startsWith('Scheduled tasks (')
  const isShell = language === 'bash'
  // The terminal block holds a shell call's command, output and result
  // state, even while the command or the result is still loading.
  const isShellTerminal = isShell && Boolean(formattedArgs || awaitingArgs || shellArgsOmitted || done)
  // The `[Succeeded]` / `[Failed — exit code 1]` status line is protocol, not
  // output: the row's exit chip carries it.
  const shellParsed = isShell ? parseShellOutcome(shownResult) : null
  // A background call only started its command; how that ended arrives
  // later, as a report of its own.
  const shellStarted = isShell && !shellParsed ? parseBackgroundStart(shownResult) : null
  const shellStatus = shellParsed ?? shellStarted
  // A background command's row looks busy while the command runs, and a
  // click on it opens the command's output in the dock, where there is one.
  const openCommand = useOpenCommand()
  const commandOutputNumber = shellStarted && openCommand ? shellStarted.number : null
  const commandStartedAt = useRunningCommand(shellStarted ? shellStarted.number : null)
  const commandRunning = commandStartedAt !== undefined
  const shellBody = shellStatus ? shellStatus.body || null : isShell ? shownResult || null : null
  const shellOutput = shellBody ?? shownLiveOutput

  // The clock ticks while the call runs, then while the command it started runs.
  const clockFrom = done ? commandStartedAt ?? undefined : startedAt
  useEffect(() => {
    if (!clockFrom) return
    return subscribeLiveClock((currentTime) => {
      setNow(currentTime)
    })
  }, [clockFrom])

  const handleScroll = useCallback((e: React.UIEvent<HTMLPreElement>) => {
    const el = e.currentTarget
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    isAttachedRef.current = distFromBottom <= 30
  }, [])

  useEffect(() => {
    const el = liveOutputRef.current
    if (el && isAttachedRef.current) {
      el.scrollTop = el.scrollHeight
    }
  }, [shownLiveOutput, shellOutput])

  // What the arguments' Copy control takes: a terminal block is the command
  // with its output; any other section is the args as the details show them.
  const argsCopyText = () =>
    isShellTerminal
      ? `${formattedArgs}${shellOutput ? `\n${shellOutput}` : ''}`
      : formatArgsDetails(formattedArgs) || args || ''
  const argsCopyLabel = isShellTerminal ? (shellOutput ? 'Copy command and output' : 'Copy command') : 'Copy arguments'

  const resultCopyButton = <CopyButton label="Copy result" text={result || ''} />

  const awaitingResult = onServer && !suppressResult && result === undefined
  // A target the header cut (a long URL, query or pattern) shows whole in the
  // open row, as its arguments, when the tool has no other arguments to show.
  const targetArg = formattedArgs ? null : fullTarget ?? null
  const argsShown = Boolean(formattedArgs || targetArg)
  const hasDetails = usesMemoryView
    ? Boolean(memoryShows || awaitingArgs)
    : Boolean(argsShown || shownLiveOutput || shownResult || hasReadResult || awaitingResult || awaitingArgs)
  // Open, the header pins while long details scroll under it (inside a reader
  // fold, just below the fold's row); closing leaves it where it was pressed.
  const pinned = expanded && hasDetails
  const { anchorRef: headerRef, markClose } = useCloseInPlace(pinned)
  const collapse = (control: HTMLElement) => {
    markClose(control)
    setManualExpanded(false)
  }
  const open = () => {
    setFetchWanted(true)
    setManualExpanded(true)
  }
  // Only an open row shows these, and reopening a long run mounts hundreds of
  // collapsed rows at once: the parse + pretty-print waits for the expand.
  const displayedArgs = useMemo(() => (expanded ? formatArgsDetails(formattedArgs) : ''), [expanded, formattedArgs])
  const displayName = name || 'tool'
  // The whole label, for tools and tests that read it. The row has no
  // tooltip: what it cuts, the open row shows (``ToolDisplay.fullTarget``).
  const label = headerTitle ? `${displayName}: ${headerTitle}` : displayName
  const elapsedMs = done && commandStartedAt
    ? now - commandStartedAt
    : durationMs ?? (!done && startedAt ? now - startedAt : undefined)
  // Running: the call itself (not while it waits for approval), or the
  // background command it started.
  const looksRunning = (state === 'running' && !awaitingApproval) || commandRunning

  // The row's right-click menu and touch long-press sheet open files: each
  // one a patch left in place, the file a read read (``fileTargets``), named
  // relative to the workspace. No file, no menu: the system's stays. Copy is
  // the open details' own (each section's Copy button).
  const fileOpener = useContext(FileRefContext)
  const menuItems = (): ChatMenuItem[] => {
    if (!fileOpener) return []
    // A patch still running has applied nothing yet: like a failed one.
    return toolFileTargets(name, args, !done || isFailedResult(result))
      .filter((ref) => fileOpener.canOpen(ref))
      .map((ref) => ({
        label: `Open ${workspaceRelativePath(ref.path, fileOpener.workspace ?? null) ?? ref.path}`,
        icon: FileText,
        run: () => fileOpener.open(ref),
      }))
  }

  // ``ask_human`` owns its whole card — frame and label included, since
  // both track whether the question is still open. An unanswered question must
  // not be hidden behind a disclosure triangle, and once answered it is a
  // two-line summary with nothing to collapse. It also must not show the
  // persisted "waiting for the user" placeholder as a finished tool result.
  if (isAskHuman(name) || confirmationCard) {
    return <AskUser toolCallId={toolCallId} args={args} result={result} />
  }
  // A plan submission is reviewed in the Plan tab; its card records the outcome.
  if (isPlanSubmission(name, args)) {
    return <PlanReviewCard toolCallId={toolCallId} args={args} result={result} done={done} />
  }
  // ``update_goal`` reads as the claim's outcome: achieved, not yet, or blocked.
  if (name === UPDATE_GOAL_TOOL) {
    return <GoalClaimCard args={args} result={result} done={done} animatesIn={animatesIn} />
  }

  return (
    <div data-tool-call="" className={animatesIn ? 'tool-row-enter my-0.5' : 'my-0.5'}>
      {/* The row: real tool name, target, result summary, and a right-aligned
          meta column (exit code, duration). A row with nothing to open is a
          plain div, so it adds no empty Tab stop. */}
      <div className={cn(pinned && cn(PINNED_HEADER, 'bg-(--bg-page)'))}>
        <ToolRow
          // The row is a div until it has details, then a button: a new element
          // remounts it, so the menu re-registers its touch surface.
          key={hasDetails || commandOutputNumber !== null ? 'details' : 'plain'}
          menuLabel={`Actions for ${displayName}`}
          menuItems={menuItems}
          {...(commandOutputNumber !== null && openCommand
            ? {
                // A background command's row opens its output in the dock.
                as: 'button' as const,
                onClick: () => openCommand(commandOutputNumber, headerTitle ?? ''),
                'aria-label': `Open output of command ${commandOutputNumber}`,
              }
            : hasDetails
            ? {
                as: 'button' as const,
                ref: headerRef,
                onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
                  if (expanded) collapse(event.currentTarget)
                  else open()
                },
                'aria-expanded': expanded,
                'aria-controls': expanded ? detailsId : undefined,
                'aria-label': `${expanded ? 'Collapse' : 'Expand'} ${displayName} details`,
              }
            : { 'aria-label': `${displayName} (no details)` })}
          data-tool-label={label}
          className="group"
          // A failed exit code at the right edge, a memory save's room on
          // its page, else the time it took. No icon: the row is words.
          meta={
            approvalLabel ? (
              <span className={APPROVAL_TONE[approvalLabel.tone]}>{approvalLabel.text}</span>
            ) : shellParsed?.exitCode ? (
              <span className="text-(--color-diff-del-text)">exit {shellParsed.exitCode}</span>
            ) : sentExitCode ? (
              // The output stayed on the server: the exit code came with
              // the call, so the row says it before the output is fetched.
              <span className="text-(--color-diff-del-text)">exit {sentExitCode}</span>
            ) : memoryOutcome && memoryRoom(memoryOutcome) ? (
              <span>{memoryRoom(memoryOutcome)}</span>
            ) : elapsedMs !== undefined ? <span>{formatDuration(elapsedMs, { whole: looksRunning })}</span> : null
          }
        >
          {looksRunning ? (
            // Running: a light sweeps over the name and its target, as one
            // run of words so the sweep crosses both at once; the meta
            // column's timer counts. The target sits where it will rest.
            <span className={cn('min-w-0 font-mono oa-shimmer', fileName ? 'flex' : 'truncate')} data-tool-running="">
              {displayName}
              {fileName ? <MiddleCut text={fileName} className="ml-2" /> : visibleHeader && <span className="ml-2">{visibleHeader}</span>}
              <span className="sr-only"> running</span>
            </span>
          ) : (
            <span className="shrink-0 font-mono text-(--color-text-muted)">{displayName}</span>
          )}
          {!looksRunning && visibleHeader && (
            <span className="min-w-0 truncate font-mono text-(--color-text)">{fileName ? <MiddleCut text={fileName} /> : visibleHeader}</span>
          )}
          {/* A file edit's lines added and removed sit right after what it
              changed; the time stays at the right edge. */}
          {diffStats && (diffStats.additions > 0 || diffStats.deletions > 0) && (
            <span className="inline-flex shrink-0 items-center gap-1 font-mono text-meta tabular-nums select-none" data-diff-stats="">
              {diffStats.additions > 0 && <span className="text-(--color-diff-add-text)">+{diffStats.additions}</span>}
              {diffStats.deletions > 0 && <span className="text-(--color-diff-del-text)">−{diffStats.deletions}</span>}
            </span>
          )}
          {scriptRun && (
            <span className="shrink-0 font-mono text-(--color-text-muted)" data-script-summary="">
              {scriptRun.calls} {scriptRun.calls === 1 ? 'call' : 'calls'}
              {scriptRun.saved ? ` · saved as ${scriptRun.saved}` : ''}
              {scriptRun.stopped ? ' · stopped' : ''}
            </span>
          )}
          {shellStarted && <span className="shrink-0 text-(--color-text-muted)">started · command {shellStarted.number}</span>}
          {memoryOutcome && (
            <span className={cn('shrink-0', memoryOutcome.kind === 'refused' ? 'text-(--color-error)' : 'text-(--color-text-muted)')} data-memory-summary="">
              {memorySummary(memoryOutcome)}
            </span>
          )}
          {teamTarget && <TeamMemberChip result={teamTarget} />}
        </ToolRow>
        {teamTarget && <TeamMemberButton result={teamTarget} />}
        {(previewTarget || planLink || imageRead || teamTarget?.createdWorktree || signInServer || (memoryOutcome && memoryOutcome.kind !== 'refused' && memoryOutcome.kind !== 'deleted')) && (
          <div className="flex flex-wrap items-center gap-2 px-2 pb-1">
        {previewTarget && (
          <button
            type="button"
            onClick={() => requestOpenPreview(previewTarget)}
            className={TOOL_CHIP_CLASS}
          >
            Open in Preview
          </button>
        )}
        {planLink && (
          <button
            type="button"
            onClick={() => dispatchAppEvent(APP_EVENTS.openPlan)}
            className={TOOL_CHIP_CLASS}
          >
            <FileText size={16} aria-hidden="true" />
            {planLink}
          </button>
        )}
        {imageRead && <ImageViewChip path={imageRead.path} />}
        {signInServer && <McpSignInChips server={signInServer} />}
        {memoryOutcome && <MemoryChips outcome={memoryOutcome} />}
        {teamTarget?.createdWorktree && (
          <span
            className="inline-flex max-w-full min-w-0 items-center gap-1 align-middle text-meta text-(--color-text-muted)"
            data-created-worktree=""
          >
            <GitBranch size={12} aria-hidden="true" className="shrink-0 text-(--accent-orange-text)" />
            <span className="truncate">
              Created worktree <span className="font-mono">{teamTarget.createdWorktree.name}</span>
              {teamTarget.createdWorktree.branch && <> on <span className="font-mono">{teamTarget.createdWorktree.branch}</span></>}
            </span>
          </span>
        )}
          </div>
        )}
      </div>

      {/* Expandable details — divider then warm paper body per pencil LJOUY */}
      {/* The shared fold (grid rows, no per-frame measuring), as every
          other fold in the transcript. */}
      <Collapsible open={expanded && hasDetails} id={detailsId}>
            <section className="group relative mt-1 overflow-hidden rounded-(--radius-control) border border-(--color-border-subtle) bg-(--bg-page) dark:bg-(--bg-card)">
              {awaitingArgs && (usesDiffView || !formattedArgs) && (
                <div>
                  <SectionHeader label="arguments" controls={detailsId} onCollapse={collapse} />
                  {remoteArgs.error ? (
                    <LoadFailed what="the arguments" error={remoteArgs.error} onRetry={remoteArgs.retry} />
                  ) : (
                    <p className="bg-(--bg-page) px-3 py-2 text-xs text-(--color-text-muted)" role="status">Loading arguments…</p>
                  )}
                </div>
              )}
              {usesDiffView ? (
                fullArgs !== undefined && (
                <DiffView
                  toolName={name}
                  args={fullArgs || ''}
                  result={result}
                  onCollapse={() => setManualExpanded(false)}
                />
                )
              ) : usesReadView ? (
                <ReadView
                  args={args || ''}
                  result={result}
                  loading={remote.loading}
                  onCollapse={() => setManualExpanded(false)}
                />
              ) : usesScriptView ? (
                <ScriptView
                  args={fullArgs ?? args ?? ''}
                  result={result}
                  liveOutput={liveOutput}
                  done={Boolean(done)}
                  loading={remote.loading || awaitingResult}
                  loadError={remote.error ?? null}
                  onRetry={remote.retry}
                  controls={detailsId}
                  onCollapse={collapse}
                />
              ) : usesMemoryView ? (
                fullArgs !== undefined && <MemoryView args={fullArgs} result={result} controls={detailsId} onCollapse={collapse} />
              ) : (
                <>
                  {/* Args section — caption (closes the row) and Copy sit above the content. */}
                  {(formattedArgs || isShellTerminal) && (
                    <div>
                      <SectionHeader
                        label={isShellTerminal ? 'terminal' : 'arguments'}
                        controls={detailsId}
                        onCollapse={collapse}
                        action={<CopyButton label={argsCopyLabel} text={argsCopyText} />}
                      />
                      {isShellTerminal ? (
                        <div className="flex flex-col gap-1 bg-(--bg-page) p-3">
                          <pre
                            ref={liveOutputRef}
                            onScroll={handleScroll}
                            className="max-h-40 sm:max-h-64 phone:max-h-[12lh] phone:text-code scroll-y touch-pan-y whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-(--color-text)"
                          >
                            <span className="block">
                              {formattedArgs ? (
                                <><span className="select-none text-(--color-text-muted)">$ </span><HighlightedCode code={formattedArgs} language="shell" /></>
                              ) : (
                                <span className="text-(--color-text-muted)">$ …</span>
                              )}
                              {shellOutput ? <>{'\n'}<CommandOutput text={shellOutput} /></> : null}
                            </span>
                            {awaitingResult && !shellOutput && !remote.error && (
                              <span className="block text-(--color-text-muted)" role="status">Loading output…</span>
                            )}
                          </pre>
                          {remoteArgs.error && !formattedArgs && (
                            <LoadFailed what="the command" error={remoteArgs.error} onRetry={remoteArgs.retry} />
                          )}
                          {awaitingResult && !shellOutput && remote.error && (
                            <LoadFailed what="the output" error={remote.error} onRetry={remote.retry} />
                          )}
                        </div>
                      ) : formattedArgs ? (
                        <pre className="max-h-[calc(8*1.55em)] sm:max-h-[calc(10*1.55em)] scroll-y whitespace-pre-wrap break-all bg-(--bg-page) px-3 py-2 font-mono text-xs leading-relaxed text-(--color-text)">
                          {displayedArgs}
                        </pre>
                      ) : null}
                    </div>
                  )}
                  {targetArg && (
                    <div>
                      <SectionHeader
                        label="arguments"
                        controls={detailsId}
                        onCollapse={collapse}
                        action={<CopyButton label="Copy arguments" text={targetArg} />}
                      />
                      <p className="whitespace-pre-wrap break-all bg-(--bg-page) px-3 py-2 font-mono text-xs leading-relaxed text-(--color-text)">
                        {targetArg}
                      </p>
                    </div>
                  )}

                  {shownLiveOutput && !isShellTerminal && (
                    <div>
                      <SectionHeader
                        label="output"
                        controls={detailsId}
                        onCollapse={collapse}
                        divided={argsShown}
                        action={<CopyButton label="Copy output" text={shownLiveOutput} />}
                      />
                      <pre
                        ref={liveOutputRef}
                        onScroll={handleScroll}
                        className="max-h-40 scroll-y touch-pan-y sm:max-h-64 phone:max-h-[12lh] phone:text-code whitespace-pre-wrap break-words bg-(--bg-page) px-3 py-2 font-mono text-xs leading-relaxed text-(--color-text)"
                      >
                        {shownLiveOutput}
                      </pre>
                    </div>
                  )}

                  {awaitingResult && !shownLiveOutput && !isShellTerminal && (
                    <div>
                      <SectionHeader
                        label="result"
                        controls={detailsId}
                        onCollapse={collapse}
                        divided={argsShown}
                      />
                      {remote.error ? (
                        <LoadFailed what="the result" error={remote.error} onRetry={remote.retry} />
                      ) : (
                        <p className="bg-(--bg-page) px-3 py-2 text-xs text-(--color-text-muted)" role="status">Loading result…</p>
                      )}
                    </div>
                  )}
                  {shownResult && !isShellTerminal && (
                    isScheduleTaskList ? (
                      <ToolResult toolName={resultTool} result={shownResult} />
                    ) : (
                      <div>
                        <SectionHeader
                          label="result"
                          controls={detailsId}
                          onCollapse={collapse}
                          divided={Boolean(argsShown || shownLiveOutput)}
                          action={resultCopyButton}
                        />
                        <div className="bg-(--bg-page) px-3 py-2 text-xs leading-relaxed text-(--color-text)">
                          <ToolResult toolName={resultTool} result={shownResult} />
                        </div>
                      </div>
                    )
                  )}
                </>
              )}
            </section>
      </Collapsible>
    </div>
  )
})
