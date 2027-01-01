/**
 * Whether a tool call submits the session plan for review: ``plan`` with
 * ``submit: true``. The raw arguments are matched, so a call still streaming counts as
 * soon as the flag arrives; a ``"submit"`` inside the plan text is escaped
 * and does not match.
 */
export function isPlanSubmission(name: string | undefined, args: string | undefined): boolean {
  return name === 'plan' && /"submit"\s*:\s*(?:true|"true")/.test(args ?? '')
}

/** Actions that change OpenAgentd's setup, per tool (``appv3_agent::confirm::opens``). */
const CONFIRMING_ACTIONS: Record<string, readonly string[]> = {
  mcp: ['save', 'remove'],
  team: ['set_groups', 'add_workspace', 'hide_workspace', 'relocate_workspace'],
}

/**
 * Whether a tool call asks the user to confirm a change on a card (an MCP
 * server, a repository's workspace groups or the sidebar's workspaces:
 * ``team`` with ``set_groups`` or a ``*_workspace`` action) instead of applying it. Only the
 * top-level ``action`` counts; arguments still streaming count once it has
 * arrived.
 */
export function opensConfirmation(name: string | undefined, args: string | undefined): boolean {
  const actions = name && Object.hasOwn(CONFIRMING_ACTIONS, name) ? CONFIRMING_ACTIONS[name] : undefined
  if (!actions || !args) return false
  let action: unknown
  try {
    action = (JSON.parse(args) as { action?: unknown } | null)?.action
  } catch {
    // Streaming: the first "action" key is the top-level one, since the tool's
    // schema lists it first and the model writes it first.
    action = /^\s*\{\s*"action"\s*:\s*"([^"]*)"/.exec(args)?.[1]
  }
  return typeof action === 'string' && actions.includes(action.trim())
}

/**
 * Whether a tool call is the question tool, ``ask_human``. Sessions saved
 * before its rename call it ``ask_user``; those calls still render as questions.
 */
export function isAskHuman(name: string | undefined): boolean {
  return name === 'ask_human' || name === 'ask_user'
}

/** Mirrors ``plan::decision::submitted_text``: the result of a submission that ended its turn. */
const SUBMITTED_PLAN_RE = /^Submitted plan revision (\d+) for review\./m

/** The revision a submission's result names, or ``null`` for any other result. */
export function submittedPlanRevision(result: string | undefined): number | null {
  const match = result?.trim().match(SUBMITTED_PLAN_RE)
  return match ? Number(match[1]) : null
}

/**
 * Calls that wait on the user: ``ask_human``, a plan submitted for review, a
 * change to confirm. Their cards stay out of the work fold while they wait
 * (``useQuestionAwaitsUser``); a submitted plan always does, as it ends its
 * turn on the user's decision.
 */
export function isUserGated(block: { toolName?: string; toolArgs?: string }): boolean {
  return isAskHuman(block.toolName) || isPlanSubmission(block.toolName, block.toolArgs) || opensConfirmation(block.toolName, block.toolArgs)
}

/**
 * A call's stored result while its question waits for an answer
 * (``questions::PLACEHOLDER_RESULT``); older rows say "user".
 */
export function isWaitingResult(result: string): boolean {
  return /^Waiting for the (?:human|user) to answer/.test(result)
}
