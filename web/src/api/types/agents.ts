// Agents, their profiles, status and the registry catalogue.

// API Response Types
export interface AgentToolInfo {
  name: string
  description: string
}

export interface AgentInputCapabilities {
  vision: boolean
  document_text: boolean
  audio: boolean
  video: boolean
}

export interface AgentOutputCapabilities {
  text: boolean
  image: boolean
  audio: boolean
}

export interface AgentCapabilities {
  input: AgentInputCapabilities
  output: AgentOutputCapabilities
}

export interface AgentInfo {
  name: string
  description: string
  model: string | null
  /** The agent file's thinking level; v2 backends omit it. */
  thinking_level?: string | null
  summary_trigger_tokens?: number
  tools: AgentToolInfo[]
  /** MCP server names this agent was configured with. Includes servers that
   *  exist but contribute no tools (e.g. not yet ready). */
  mcp_servers?: string[]
  capabilities?: AgentCapabilities
}

export interface AgentRegistryResponse {
  agents: AgentInfo[]
  mode?: string
  workspace?: string | null
}

export interface AgentStatusAgent {
  name: string
  model: string
  state: string
}


export interface AgentSummary {
  name: string
  role: string
  description?: string | null
  model?: string | null
  tools?: string[]
  valid: boolean
  error?: string | null
}

export interface AgentListResponse {
  agents: AgentSummary[]
}

/**
 * What a delegated session still owes the session that handed it work
 * (`delegations.status`, `appv3_agent::delegation::state`): `working` and
 * `stalled` will report back; `notified` failed and its sender was told;
 * `answered` reported; `stopped` was stopped; `handed_off` owes no report.
 */
export type TeamStatus = 'working' | 'stalled' | 'notified' | 'answered' | 'stopped' | 'handed_off'

/** One session this session handed work to (`GET /agent/sessions/{id}/team`). */
export interface TeamMember {
  /** The link's id. */
  id: string
  sender_session_id: string
  session_id: string
  /** `<profile>#<n>`, the name the sender's `team` calls use (`explorer#1`). */
  handle: string
  profile: string | null
  status: TeamStatus | string
  /** Why it stalled, or the error its sender was told. */
  detail: string | null
  created_at: string
  updated_at: string
  /** A turn runs in it now. */
  running: boolean
  title: string | null
  /** Where it runs; the sender's own workspace unless it was sent elsewhere. */
  workspace: string
  workspace_name: string
}

export interface TeamResponse {
  team: TeamMember[]
}

/**
 * One thing a finished turn still waits for, or that it left running
 * (`GET /agent/sessions/{id}/waiting`).
 */
export interface WaitingItem {
  /**
   * A session this one handed work to that still owes it a report, or a
   * background `shell` command of the session still running.
   */
  kind: 'session' | 'command'
  /** A command: the session it belongs to. */
  session_id: string
  /** A command: its description, when the agent gave one. */
  title: string | null
  /** A session's handle (`worker#1`), or the command. */
  label: string
  /** Where a session runs; empty for a command, which runs in the session's own workspace. */
  workspace: string
  /** `needs_input`: stopped on a question or a plan review. `idle`: not running. A command is always `working`. */
  state: 'working' | 'needs_input' | 'idle'
  /** A command: its number within the session. */
  number?: number
  /** A command: whether the session waits for its result. `false` for one that only keeps running (a server). */
  waited?: boolean
  /** A command: when it started, in Unix seconds. */
  started_at?: number
}

export interface WaitingResponse {
  items: WaitingItem[]
}

/**
 * One background command, running or ended, with a piece of its output
 * (`GET /agent/sessions/{id}/commands/{n}/output?from=`).
 */
export interface CommandOutputResponse {
  number: number
  command: string
  /** What the agent called it; empty when it gave nothing. */
  description: string
  /** Unix seconds. */
  started_at: number | null
  waited: boolean
  running: boolean
  /** `null` while it runs. `end: "cut_off"`: a restart lost it, so how it ended is unknown. */
  outcome: {
    end: 'exited' | 'timed_out' | 'stopped_by_user' | 'turn_stopped' | 'session_deleted' | 'shutdown' | 'cut_off'
    exit_code: number | null
    signal: number | null
    ran_seconds: number | null
  } | null
  /** `null` when the log is gone. */
  output: {
    text: string
    /** Byte offsets: where `text` starts, and where the next read starts. */
    from: number
    next: number
    size: number
    /** The log is longer than one read; output before `from` was left out. */
    earlier_hidden: boolean
    /** The log was cut back below the asked offset; this read starts over. */
    reset: boolean
  } | null
}

export interface AgentStatusResponse {
  lead: AgentStatusAgent
  members: AgentStatusAgent[]
}

// Agent Usage Stats
export interface AgentUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  cachedTokens: number
  cachedPercent?: number
  /** Estimated USD cost accumulated for this agent in the active session. */
  estimatedCostUsd?: number
  turnPromptTokens?: number
  turnCompletionTokens?: number
  turnTotalTokens?: number
  turnCachedTokens?: number
}

/** Parsed frontmatter config — matches backend AgentConfig. */
export interface AgentConfig {
  name: 'code'
  role: 'lead'
  description?: string | null
  system_prompt?: string
  tools?: string[]
  model?: string | null
  thinking_level?: string | null
}

/** Full view of one agent — raw file + parsed config. */
export interface AgentDetail {
  name: string
  path: string
  content: string
  config: AgentConfig | null
  error: string | null
}

export interface ToolCatalogEntry {
  name: string
  description: string
  /** A lead agent's file can list it (false: every lead has it already). */
  lead?: boolean
  /** A member agent's file can list it. */
  member?: boolean
}

export interface SkillCatalogEntry {
  name: string
  description: string
}

export interface ModelCatalogEntry {
  id: string       // provider:model
  provider: string
  model: string
  vision: boolean
  output_image: boolean
  output_video: boolean
  thinking_levels: string[]
  summary_trigger_tokens: number
  fast_mode: boolean
}

export interface RegistryResponse {
  tools: ToolCatalogEntry[]
  skills: SkillCatalogEntry[]
  providers: string[]
  models: ModelCatalogEntry[]
}
