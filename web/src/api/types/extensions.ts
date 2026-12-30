// Skills, slash commands and snippets.
import type { MessageResponse } from './sessions'

export interface SkillSummary {
  name: string
  description: string
  valid: boolean
  error: string | null
  /** Lint note for a file the agent reads only after a safe repair. */
  warning?: string | null
  built_in: boolean
  editable: boolean
  source: string
  /** False when its SKILL.md sets `disable-model-invocation`. */
  model_invocable: boolean
  /** False when its SKILL.md sets `user-invocable: false`. */
  user_invocable: boolean
}

export interface SkillDetail {
  name: string
  path: string
  content: string
  description: string
  error: string | null
  /** Lint note for a file the agent reads only after a safe repair. */
  warning?: string | null
  built_in: boolean
  editable: boolean
  source: string
  /** Sent by GET only, not after a save. */
  model_invocable?: boolean
  user_invocable?: boolean
}

export interface SkillDeleteResponse {
  name: string
}

export interface SkillListResponse {
  skills: SkillSummary[]
}

export interface CommandSummary {
  name: string
  description: string
  source: string
  /** A skill's ``argument-hint`` (``[command] [target]``), shown after its name. */
  argument_hint?: string
  /** A skill's actions, from its "Commands" table, offered after ``/name ``. */
  actions?: SkillAction[]
  /** The form ``/name`` opens before it runs, when the skill declares one. */
  form?: SkillFormSpec
}

/** A skill's ``form:`` (``appv3_agent::skills::form``), validated by the server. */
export interface SkillFormSpec {
  title?: string
  description?: string
  /** The send button's label. */
  submit?: string
  fields: SkillFormField[]
}

export interface SkillFormField {
  id: string
  label: string
  type: 'text' | 'text-long' | 'choice' | 'select' | 'toggle'
  placeholder?: string
  /** One of ``options`` for a choice or select, a boolean for a toggle. */
  default?: string | boolean
  required: boolean
  options?: string[]
}

export interface SkillAction {
  name: string
  /** What to type after the action (``[target]``). */
  args?: string
  description: string
  /** The table's Category, when it has one. */
  group?: string
}

export interface CommandListResponse {
  commands: CommandSummary[]
}

export interface CommandRenderResponse {
  name: string
  content: string
}

interface SnippetSummary {
  name: string
  description: string
  source: string
}

export interface SnippetListResponse {
  snippets: SnippetSummary[]
}

export interface SnippetRenderResponse {
  name: string
  content: string
}

/**
 * Workspace paths the server's snapshot restore touched during a
 * ``undo`` / ``redo`` command. Empty lists mean the restore had no
 * filesystem effect (or no snapshot was recorded) — the client uses
 * that as a signal to skip the workspace cache invalidation
 * entirely, saving a full ``git diff`` fetch on a 30k-file workspace.
 */
interface ChangedPaths {
  added: string[]
  modified: string[]
  removed: string[]
}

export interface AgentCommandResponse {
  status: string
  session_id: string
  command: 'continue' | 'compact' | 'undo' | 'redo' | 'redo-all' | 'redo_all'
  message?: MessageResponse
  /**
   * Present on ``undo`` / ``redo`` responses only. The client uses
   * the union of all three buckets to drive a scoped
   * ``coding_workspace_paths`` invalidation — refreshing the diff bodies
   * of just these paths instead of every one on screen.
   */
  changed_paths?: ChangedPaths
  /** ``undo`` / ``redo``: folders the file restore left alone because they hold a git repository or files no snapshot has. */
  kept_folders?: string[]
  /** ``undo`` / ``redo``: the undone messages left the workspace files as they were. */
  keep_files?: boolean
}
