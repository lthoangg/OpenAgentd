/**
 * ToolCall — inline record of a tool invocation.
 *
 * Visual language follows the pencil source (nodes ``dqwZw`` / ``LJOUY``)
 * and the canonical spec at ``applications.md#tool-call-row``:
 *
 *   - Collapsed row: no card fill; sits on the ambient chat surface.
 *   - Header row: mono tool label + optional summary + chevron.
 *   - Expanded body: separate bordered inspector with section panels so
 *     args/results read as secondary diagnostic content.
 *
 * Running state is carried by subtle header animation. The row makes no
 * success/failure claim and shows no result summary: most tools' output
 * stays on the server (``resultBytes``) and is fetched when the row opens.
 * The row opens only when the user opens it, live output included: a
 * streaming tool never unfolds (or folds) the transcript by itself.
 *
 * The per-tool header/args customisation lives in ``./display.tsx``;
 * this module owns only the chrome (collapse, copy, the row's menu, motion).
 */

import { useContext, useEffect, useId, useRef, useState, useMemo, useCallback, memo } from 'react'
import { ChevronRight, FileText, GitBranch, Globe, SquareTerminal } from 'lucide-react'
import { previewsAvailable } from '@/api/preview'
import { APP_EVENTS, dispatchAppEvent } from '@/lib/app-events'
import { ToolResult } from '../ToolResult'
import type { ChatMenuItem } from '../ChatContextMenu'
import { FileRefContext } from '../FileRefLink'
import { useOpenCommand } from '../AgentView/open-command-context'
import { workspaceRelativePath } from '@/utils/file-refs'
import { AskUser, useShowsConfirmationCard } from '../AskUser'
import { PlanReviewCard } from '../PlanReview/PlanReviewCard'
import { isBrowserTool, isPreviewOpenSuccess, previewTargetFromArgs, requestOpenPreview } from '../Preview/preview-events'
import { parseSendResult, requestOpenSession } from '@/utils/workspace-messages'
import { tokenizeCode } from '@/utils/code-highlight'
import { PINNED_HEADER, useCloseInPlace } from '@/hooks/useStickyFold'
import { cn } from '@/lib/utils'
import { Collapsible } from '@/components/ui/collapsible'
import { getToolDisplay } from './display'
import { DiffView } from './DiffView'
import { ReadView } from './ReadView'
import { parseScriptResult, scriptRunSummary } from './scriptTrace'
import type { ScriptRunSummary } from '@/api/types'
import { ImageViewChip } from './ImageViewChip'
import { parseImageRead } from './imageRead'
import { TOOL_CHIP_CLASS } from './chipStyles'
import { CopyButton } from './CopyButton'
import { SectionHeader } from './SectionHeader'
import { ToolRow } from './ToolRow'
import { subscribeLiveClock } from './liveClock'
import { RowLinkButton, RowLinkChip, TeamMemberButton, TeamMemberChip } from './RowLink'
import { teamMemberFromResult } from './subagentStatus'
import { mcpSignInServer } from './mcpSignIn'
import { McpSignInChips } from './McpSignInChips'
import { getDiffStats } from './diffUtils'
import { isFailedResult } from './toolResultStatus'
import { parseBackgroundStart, parseShellOutcome } from './summary'
import { useToolArguments, useToolResult } from './useToolResult'
import { toolFileTargets } from './fileTargets'
import { formatMetaDuration } from '@/components/ui/meta-row'
import type { ToolCallState } from './types'
import { canonicalToolName, isPlanSubmission, isSecretRequest, opensConfirmation } from '@/utils/tool-names'
import { GoalClaimCard } from '../GoalClaimCard'
import { UPDATE_GOAL_TOOL } from '@/lib/goal'
import { lazySurface } from '@/lib/lazy-surface'

// The body of an open `script` row, which shows only once the row is opened:
// kept out of the startup bundle and prefetched while the app is idle.
const ScriptView = lazySurface(() => import('./ScriptView'), 'ScriptView')

/** Matches ``app.agent.agent_loop.core.ASK_USER``. */
const ASK_USER = 'ask_user'
/** Matches ``appv3_agent::tools::plan::PLAN_TOOL``. */
const PLAN_TOOL = 'plan'
const WORKSPACE_TOOL = 'workspace'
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
  /**
   * Set when ``args`` is the short form history sends (a shell call without
   * its command, a patch's files, a plan without its Markdown): the full
   * arguments' size. They are fetched when the row opens.
   */
  argsBytes?: number
  durationMs?: number
  startedAt?: number
  /** Needed by ``ask_user`` to match the call against the open question. */
  toolCallId?: string
}


function tryParseJSON(raw: string): unknown | null {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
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

/**
 * Syntax-highlights a shell command string.
 *
 * Rendered inline inside the `<pre>` terminal block — sits right after the
 * `$ ` prompt. Commands are short, so tokens are rendered as React elements
 * rather than injected HTML — the text is escaped by React, and the element
 * count stays trivial.
 */
const ShellCommand = memo(function ShellCommand({ command }: { command: string }) {
  const highlighted = useMemo(
    () =>
      tokenizeCode(command, 'shell').map((token, index) =>
        token.className ? (
          <span key={index} className={`th-token th-${token.className}`}>
            {token.value}
          </span>
        ) : (
          token.value
        ),
      ),
    [command],
  )

  return <code>{highlighted}</code>
})

export const ToolCall = memo(function ToolCall({ name, args, done, liveOutput, result: inlineResult, resultBytes, scriptRun: sentScriptRun, argsBytes, durationMs, startedAt, toolCallId }: ToolCallProps) {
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
  const shellArgsOmitted = name === 'shell' && Boolean(done) && typeof args === 'string' && !/"command"\s*:/.test(args)
  const argsOnServer = (argsBytes !== undefined || shellArgsOmitted) && Boolean(toolCallId)
  const remoteArgs = useToolArguments(toolCallId, argsOnServer, fetchWanted)
  const fullArgs = argsOnServer ? remoteArgs.text : args
  const awaitingArgs = argsOnServer && fullArgs === undefined
  // A change to OpenAgentd's setup waits on the user's Apply / Cancel.
  const confirmationCard = useShowsConfirmationCard(opensConfirmation(name, args ?? undefined), toolCallId, result)
  // A secret request owns a card while it waits and keeps a names-only
  // summary once the user answered it (a result that starts "The user").
  const secretRequest = isSecretRequest(name, args ?? undefined)
  const secretCard = useShowsConfirmationCard(secretRequest, toolCallId, result) || (secretRequest && (result ?? '').startsWith('The user '))

  // Status: start (name only) → running (args) → done. No success/failure:
  // the agent reads its tools' output and acts on a failure itself.
  const isPending = args === undefined || args === null
  const isRunning = !isPending && !done
  const state: ToolCallState = isPending ? 'start' : isRunning ? 'running' : 'success'

  // Me: getToolDisplay/getDiffStats are pure functions of (name, args,
  // result) — memoize them so ToolCall's own 1s elapsed-timer tick
  // (`now`, below) doesn't re-run a full JSON.parse and, for edit/patch/
  // write, an O(oldLines*newLines) diff on every tick for the entire
  // lifetime of a running tool call just to redraw the duration label.
  const { header, headerTitle, fullTarget, language, suppressResult } =
    useMemo(() => getToolDisplay(name, args), [name, args])
  // The details show the full arguments, once here.
  const { formattedArgs } = useMemo(
    () => (fullArgs === undefined ? { formattedArgs: null } : getToolDisplay(name, fullArgs)),
    [name, fullArgs],
  )
  const toolOperation = useMemo(() => {
    if (name !== 'lsp' || !args) return undefined
    const parsed = tryParseJSON(args)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    const operation = (parsed as Record<string, unknown>).operation
    return typeof operation === 'string' ? operation : undefined
  }, [name, args])
  const usesDiffView = name === 'patch'
  const usesReadView = name === 'read'
  const usesScriptView = name === SCRIPT_TOOL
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
    () => (isBrowserTool(name) && done && isPreviewOpenSuccess(result) && previewsAvailable() ? previewTargetFromArgs(args) : null),
    [name, done, result, args],
  )
  // The session a workspace message reached, so the user can switch to it.
  const sentSession = useMemo(
    () => (canonicalToolName(name) === WORKSPACE_TOOL && done ? parseSendResult(result) : null),
    [name, done, result],
  )
  const openSentSession = () => {
    if (sentSession) requestOpenSession({ sessionId: sentSession.sessionId, workspace: sentSession.workspace })
  }
  // A saved plan opens in the Plan tab.
  const planLink = name === PLAN_TOOL && done && !isFailedResult(result) ? 'Open plan' : null
  // The subagent a team call started or messaged: its state sits in the
  // call's row, and a tap on it opens the session (``RowLink``).
  const teamMember = useMemo(
    () => (canonicalToolName(name) === TEAM_TOOL && done ? teamMemberFromResult(result) : null),
    [name, done, result],
  )
  // An image the agent read opens in the dock.
  const imageRead = useMemo(() => (name === 'read' && done ? parseImageRead(result) : null), [name, done, result])
  // A call refused because its MCP server waits on sign-in offers Sign in here.
  const signInServer = useMemo(() => (canonicalToolName(name) === 'mcp' && done ? mcpSignInServer(result) : null), [name, done, result])
  // Pending-state header comes from getToolDisplay's no-args branch
  // (e.g. ``recall`` → "Checking memory…"). Tools without a custom pending header return
  // ``header: null`` from that branch and fall back to the raw tool name
  // below, preserving the previous behaviour for every other tool.
  const visibleHeader = header
  const shownResult = suppressResult ? undefined : result
  const rawLiveOutput = (suppressResult || shownResult) ? undefined : liveOutput
  const shownLiveOutput = done ? rawLiveOutput : clampLiveOutput(rawLiveOutput)
  const hasReadResult = usesReadView || (usesScriptView && Boolean(args))
  const isBackgroundProcess = name === 'bg'
  const isScheduleTaskList = canonicalToolName(name) === 'schedule' && shownResult?.startsWith('Scheduled tasks (')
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
  // A background command's output opens in the dock, where there is one.
  const openCommand = useOpenCommand()
  const commandOutputNumber = shellStarted && openCommand ? shellStarted.number : null
  const shellBody = shellStatus ? shellStatus.body || null : isShell ? shownResult || null : null
  const shellOutput = shellBody ?? shownLiveOutput

  useEffect(() => {
    if (done || !startedAt) return
    return subscribeLiveClock((currentTime) => {
      setNow(currentTime)
    })
  }, [done, startedAt])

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
  const hasDetails = Boolean(argsShown || shownLiveOutput || shownResult || hasReadResult || awaitingResult || awaitingArgs)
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
  const elapsedMs = durationMs ?? (!done && startedAt ? now - startedAt : undefined)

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

  // ``ask_user`` owns its whole card — frame and label included, since
  // both track whether the question is still open. An unanswered question must
  // not be hidden behind a disclosure triangle, and once answered it is a
  // two-line summary with nothing to collapse. It also must not show the
  // persisted "waiting for the user" placeholder as a finished tool result.
  if (name === ASK_USER || confirmationCard) {
    return <AskUser toolCallId={toolCallId} args={args} result={result} />
  }
  if (secretCard) {
    return <AskUser toolCallId={toolCallId} args={args} result={result} secret />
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
          key={hasDetails ? 'details' : 'plain'}
          menuLabel={`Actions for ${displayName}`}
          menuItems={menuItems}
          {...(hasDetails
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
          meta={
            <>
              {elapsedMs !== undefined && <span>{formatMetaDuration(elapsedMs)}</span>}
              {hasDetails ? (
                <ChevronRight
                  size={12}
                  className={`shrink-0 transition-transform duration-(--motion-fast) ease-(--ease-out) ${expanded ? 'rotate-90' : ''}`}
                  aria-hidden
                />
              ) : (
                <span className="w-3 shrink-0" aria-hidden="true" />
              )}
            </>
          }
        >
          <span className="shrink-0 font-mono font-medium text-(--color-text)">{displayName}</span>
          {visibleHeader && (
            <span className="min-w-0 truncate font-mono text-(--color-text-2)">{visibleHeader}</span>
          )}
          {scriptRun && (
            <span className="shrink-0 font-mono text-(--color-text-muted)" data-script-summary="">
              {scriptRun.calls} {scriptRun.calls === 1 ? 'call' : 'calls'}
              {scriptRun.saved ? ` · saved as ${scriptRun.saved}` : ''}
              {scriptRun.stopped ? ' · stopped' : ''}
            </span>
          )}
          {diffStats && (diffStats.additions > 0 || diffStats.deletions > 0) && (
            <span className="inline-flex shrink-0 items-center gap-1 font-mono select-none">
              {diffStats.additions > 0 && <span className="text-(--color-diff-add-text)">+{diffStats.additions}</span>}
              {diffStats.deletions > 0 && <span className="text-(--color-diff-del-text)">−{diffStats.deletions}</span>}
            </span>
          )}
          {state === 'running' ? (
            <span className="oa-shimmer shrink-0">running…</span>
          ) : null}
          {shellStarted && <span className="shrink-0 text-(--color-text-muted)">started · command {shellStarted.number}</span>}
          {teamMember && <TeamMemberChip handle={teamMember} />}
          {sentSession && (
            <RowLinkChip onOpen={openSentSession} title={`Switch to the session in ${sentSession.workspace}`}>
              Open
            </RowLinkChip>
          )}
        </ToolRow>
        {teamMember && <TeamMemberButton handle={teamMember} />}
        {sentSession && <RowLinkButton label={`Open in ${sentSession.workspaceName}`} onOpen={openSentSession} />}
        {(previewTarget || planLink || imageRead || sentSession?.createdWorktree || signInServer || commandOutputNumber !== null) && (
          <div className="flex flex-wrap items-center gap-1.5 px-1.5 pb-1">
        {commandOutputNumber !== null && openCommand && (
          <button
            type="button"
            onClick={() => openCommand(commandOutputNumber, headerTitle ?? '')}
            className={TOOL_CHIP_CLASS}
            aria-label={`Open output of command ${commandOutputNumber}`}
          >
            <SquareTerminal size={12} aria-hidden="true" />
            Open output
          </button>
        )}
        {previewTarget && (
          <button
            type="button"
            onClick={() => requestOpenPreview(previewTarget)}
            className={TOOL_CHIP_CLASS}
          >
            <Globe size={12} aria-hidden="true" />
            Open in Browser
          </button>
        )}
        {planLink && (
          <button
            type="button"
            onClick={() => dispatchAppEvent(APP_EVENTS.openPlan)}
            className={TOOL_CHIP_CLASS}
          >
            <FileText size={12} aria-hidden="true" />
            {planLink}
          </button>
        )}
        {imageRead && <ImageViewChip path={imageRead.path} />}
        {signInServer && <McpSignInChips server={signInServer} />}
        {sentSession?.createdWorktree && (
          <span
            className="inline-flex max-w-[60%] items-center gap-1 align-middle text-meta text-(--color-text-muted)"
            data-created-worktree=""
          >
            <GitBranch size={12} aria-hidden="true" className="shrink-0 text-(--accent-orange-text)" />
            <span className="truncate">
              Created worktree <span className="font-mono">{sentSession.createdWorktree.name}</span>
              {sentSession.createdWorktree.branch && <> on <span className="font-mono">{sentSession.createdWorktree.branch}</span></>}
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
            <section className="group relative mt-1 overflow-hidden rounded-sm border border-(--color-border) bg-(--bg-input)">
              {awaitingArgs && (usesDiffView || !formattedArgs) && (
                <div>
                  <SectionHeader label="arguments" controls={detailsId} onCollapse={collapse} />
                  <p className="bg-(--bg-input) px-3 py-2.5 text-xs text-(--color-text-muted)" role="status">
                    {remoteArgs.error ? `Couldn't load the arguments: ${remoteArgs.error}` : 'Loading arguments…'}
                  </p>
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
                  controls={detailsId}
                  onCollapse={collapse}
                />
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
                        <div className="flex flex-col gap-1 bg-(--bg-input) p-2.5">
                          <pre
                            ref={liveOutputRef}
                            onScroll={handleScroll}
                            className="max-h-40 sm:max-h-64 phone:max-h-[12lh] phone:text-code scroll-y touch-pan-y whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-(--color-text)"
                          >
                            <span className="block">
                              {formattedArgs ? (
                                <><span className="select-none text-(--color-text-muted)">$ </span><ShellCommand command={formattedArgs} /></>
                              ) : (
                                <span className="text-(--color-text-muted)">{remoteArgs.error ? `$ (could not load the command: ${remoteArgs.error})` : '$ …'}</span>
                              )}
                              {shellOutput ? `\n${shellOutput}` : ''}
                            </span>
                            {awaitingResult && !shellOutput && (
                              <span className="block text-(--color-text-muted)" role="status">
                                {remote.error ? `Couldn't load the output: ${remote.error}` : 'Loading output…'}
                              </span>
                            )}
                          </pre>
                        </div>
                      ) : formattedArgs ? (
                        <pre className="max-h-[calc(8*1.55em)] sm:max-h-[calc(10*1.55em)] scroll-y whitespace-pre-wrap break-all bg-(--bg-input) px-3 py-2.5 font-mono text-xs leading-relaxed text-(--color-text)">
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
                      <p className="whitespace-pre-wrap break-all bg-(--bg-input) px-3 py-2.5 font-mono text-xs leading-relaxed text-(--color-text)">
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
                        className="max-h-40 scroll-y touch-pan-y sm:max-h-64 phone:max-h-[12lh] phone:text-code whitespace-pre-wrap break-words bg-(--bg-input) px-3 py-2.5 font-mono text-xs leading-relaxed text-(--color-text)"
                      >
                        {shownLiveOutput}
                      </pre>
                    </div>
                  )}

                  {/* Background-process output owns its PID/status header, so it
                      replaces the generic Result caption rather than nesting below it. */}
                  {awaitingResult && !shownLiveOutput && !isShellTerminal && (
                    <div>
                      <SectionHeader
                        label="result"
                        controls={detailsId}
                        onCollapse={collapse}
                        divided={argsShown}
                      />
                      <p className="bg-(--bg-input) px-3 py-2.5 text-xs text-(--color-text-muted)" role="status">
                        {remote.error ? `Couldn't load the result: ${remote.error}` : 'Loading result…'}
                      </p>
                    </div>
                  )}
                  {shownResult && !isShellTerminal && (
                    isBackgroundProcess ? (
                      <ToolResult toolName={name} operation={toolOperation} result={shownResult} headerAction={resultCopyButton} onCollapse={() => setManualExpanded(false)} />
                    ) : isScheduleTaskList ? (
                      <ToolResult toolName={name} operation={toolOperation} result={shownResult} />
                    ) : (
                      <div>
                        <SectionHeader
                          label="result"
                          controls={detailsId}
                          onCollapse={collapse}
                          divided={Boolean(argsShown || shownLiveOutput)}
                          action={resultCopyButton}
                        />
                        <div className="bg-(--bg-input) px-3 py-2.5 text-xs leading-relaxed text-(--color-text)">
                          <ToolResult toolName={name} operation={toolOperation} result={shownResult} />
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
