// Agent profiles: Markdown files that say how an agent runs (`GET /api/agent-profiles`).

/** Where a profile's file lives: the workspace, the user's config, or a plugin. */
export type AgentProfileSource = 'project' | 'global' | 'plugin'

/** Where an edited profile is saved; a plugin's profile is copied into one of these. */
export type AgentProfileScope = 'global' | 'project'

export interface AgentProfile {
  name: string
  /** When another agent should hand it work. Required in the file. */
  description: string
  source: AgentProfileSource
  /** The plugin it comes from, for `source: 'plugin'`. */
  plugin?: string
  /** The file it was read from. */
  path: string
  /** `provider:model`; absent runs on the default model. */
  model?: string | null
  thinking_level?: string | null
  /** The tools it may use; `null` is every tool. */
  tools: string[] | null
  disallowed_tools: string[]
  /** Skills loaded in full at the start of each session. */
  skills: string[]
  /** The connectors it may use; `null` is every connector. */
  connectors: string[] | null
  /** You can pick it on New session. */
  user_invocable: boolean
  /** Other agents can start it with `team`. */
  model_invocable: boolean
  /** The Markdown body, added after the built-in rules. */
  instructions: string
  /** The profile of a lower source it hides (same name). */
  overrides?: 'global' | 'plugin'
  /** The one a session runs as when none is picked. */
  is_default: boolean
  /** What was ignored or adjusted while reading the file. */
  warnings: string[]
}

export interface AgentProfilesResponse {
  profiles: AgentProfile[]
}

/** `PUT /api/agent-profiles`: an absent field takes its default; the file is written whole. */
export interface AgentProfileSaveBody {
  scope: AgentProfileScope
  /** Required for `scope: 'project'`. */
  workspace?: string
  /**
   * The profile this save edits, in `scope`: its file is overwritten, or on
   * a rename removed. Without it a save under an existing name is refused.
   */
  previous_name?: string
  name: string
  description: string
  model?: string | null
  thinking_level?: string | null
  tools?: string[] | null
  disallowed_tools?: string[]
  skills?: string[]
  connectors?: string[] | null
  user_invocable?: boolean
  model_invocable?: boolean
  instructions?: string
}
