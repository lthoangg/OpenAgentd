/**
 * The `config_changed` global event: agents, skills, MCP config, plugins,
 * sessions… changed outside this window, so refetch what each one feeds.
 */
import type { QueryClient } from '@tanstack/react-query'
import { queryKeys } from '@/queries'
import { useAgentStore } from '@/stores/useAgentStore'
import { isRunLive } from '@/stores/useAgentStore/run-state'

/**
 * Query prefixes behind each `config_changed` resource (the server watches the config
 * dirs). Prefix keys on purpose: e.g. `['agents']` also covers the registry,
 * and `['settings']` covers providers and every settings page.
 */
const CONFIG_RESOURCE_KEYS: Record<string, readonly (readonly unknown[])[]> = {
  agents: [queryKeys.agents(), queryKeys.agentProfiles.all()],
  skills: [queryKeys.skillFiles.all()],
  commands: [['commands']],
  snippets: [['snippets']],
  mcp: [queryKeys.mcp.all()],
  plugins: [queryKeys.plugins(), queryKeys.settings.providers()],
  settings: [['settings']],
  sessions: [queryKeys.session.sessions.all()],
}

/** Refetches what `resources` names; false when it names nothing known. */
export function applyConfigChanged(queryClient: QueryClient, resources: unknown): boolean {
  const named = Array.isArray(resources) ? resources : []
  let known = false
  for (const resource of named) {
    const keys = typeof resource === 'string' ? CONFIG_RESOURCE_KEYS[resource] : undefined
    if (!keys) continue
    known = true
    for (const queryKey of keys) queryClient.invalidateQueries({ queryKey })
  }
  // A session renamed from the command line: an open idle chat takes its
  // title from the history delta, as a running one does when its turn ends.
  const store = useAgentStore.getState()
  if (named.includes('sessions') && store.sessionId && !isRunLive(store.sessionRun)) {
    void store.reconcileTurnTail(store.sessionId, store._workspace)
  }
  return known
}
