/** Agent profiles as the server lists them, for the suites that show or pick one. */
import type { AgentProfile } from '@/api/types'

/** A profile everyone can start, from the global folder; `over` says how it differs. */
export const profile = (name: string, over: Partial<AgentProfile> = {}): AgentProfile => ({
  name,
  description: `${name} does its work.`,
  source: 'global',
  path: `/home/user/.config/openagentd/agents/${name}.md`,
  model: null,
  thinking_level: null,
  tools: null,
  disallowed_tools: [],
  skills: [],
  connectors: null,
  user_invocable: true,
  model_invocable: true,
  instructions: 'Be useful.',
  is_default: false,
  warnings: [],
  ...over,
})
