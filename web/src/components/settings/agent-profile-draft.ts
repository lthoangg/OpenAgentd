/**
 * The agent editor's form (Settings → Agents → edit): a profile as the draft
 * the fields change, what the draft must satisfy before Save, and the body
 * `PUT /agent-profiles` takes. Pure, so the editor page only draws it.
 */
import type { AgentProfile, AgentProfileSaveBody, AgentProfileScope } from '@/api/types'

export interface AgentDraft {
  name: string
  scope: AgentProfileScope
  description: string
  /** `provider:model`; empty runs on the default model. */
  model: string
  thinkingLevel: string | null
  userInvocable: boolean
  modelInvocable: boolean
  /** `true`: every tool (`tools: null`); `false`: only `tools`. */
  allTools: boolean
  tools: string[]
  skills: string[]
  /** Empty: every connector. */
  connectors: string[]
  instructions: string
}

export const BLANK_DRAFT: AgentDraft = {
  name: '',
  scope: 'global',
  description: '',
  model: '',
  thinkingLevel: null,
  userInvocable: true,
  modelInvocable: true,
  allTools: true,
  tools: [],
  skills: [],
  connectors: [],
  instructions: '',
}

/** A profile as a draft. A plugin's has no file of the user's, so it starts as a global one. */
export function draftFromProfile(profile: AgentProfile): AgentDraft {
  return {
    name: profile.name,
    scope: profile.source === 'project' ? 'project' : 'global',
    description: profile.description,
    model: profile.model ?? '',
    thinkingLevel: profile.thinking_level ?? null,
    userInvocable: profile.user_invocable,
    modelInvocable: profile.model_invocable,
    allTools: profile.tools === null,
    tools: profile.tools ?? [],
    skills: profile.skills,
    connectors: profile.connectors ?? [],
    instructions: profile.instructions,
  }
}

const NAME = /^[a-z0-9][a-z0-9-]*$/

export interface DraftProblems {
  name?: string
  description?: string
  tools?: string
}

/** What stops Save: the name, the description, and a tool list left empty. `self` is the profile being edited, which may keep its own name. */
export function draftProblems(
  draft: AgentDraft,
  existing: readonly Pick<AgentProfile, 'name' | 'source'>[],
  self?: { scope: AgentProfileScope; name: string },
): DraftProblems {
  const problems: DraftProblems = {}
  const name = draft.name.trim()
  if (!name) problems.name = 'Give it a name.'
  else if (!NAME.test(name)) problems.name = 'Use lowercase letters, digits and dashes.'
  else if (
    existing.some((p) => p.source === draft.scope && p.name === name)
    && !(self && self.scope === draft.scope && self.name === name)
  ) {
    problems.name = `A ${draft.scope} agent named ${name} already exists.`
  }
  if (!draft.description.trim()) problems.description = 'Say when another agent should hand it work.'
  if (!draft.allTools && draft.tools.length === 0) problems.tools = 'Add a tool, or choose All tools.'
  return problems
}

/**
 * The body to save. `original` is the profile being edited: an edit inside
 * its place names it as `previous_name`, which lets the server overwrite its
 * file, and on a rename drop the old one (without it a save under an
 * existing name is refused). A move to the other place leaves the old file
 * for the caller to delete; a plugin's profile is only copied.
 * Its disallowed tools are kept, since the form has no field for them.
 */
export function saveBodyOf(
  draft: AgentDraft,
  options: { workspace: string | null; original?: AgentProfile },
): AgentProfileSaveBody {
  const name = draft.name.trim()
  const { original } = options
  const editedInPlace = original !== undefined && original.source === draft.scope
  return {
    scope: draft.scope,
    ...(draft.scope === 'project' && options.workspace ? { workspace: options.workspace } : {}),
    ...(editedInPlace ? { previous_name: original.name } : {}),
    name,
    description: draft.description.trim(),
    model: draft.model.trim() || null,
    thinking_level: draft.thinkingLevel,
    tools: draft.allTools ? null : draft.tools,
    disallowed_tools: original?.disallowed_tools ?? [],
    skills: draft.skills,
    connectors: draft.connectors.length > 0 ? draft.connectors : null,
    user_invocable: draft.userInvocable,
    model_invocable: draft.modelInvocable,
    instructions: draft.instructions,
  }
}

/** Where Save writes, as the page shows it under the name. */
export function draftPath(scope: AgentProfileScope, name: string): string {
  const file = `${name.trim() || '<name>'}.md`
  return scope === 'project' ? `.agents/agents/${file}` : `~/.config/openagentd/agents/${file}`
}
