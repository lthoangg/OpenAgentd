/**
 * Which profile a name means. The server lists every profile it found, the
 * ones another hides included; a session starts as the nearest: a project's
 * beats a global one, and a global one beats a plugin's.
 */
import type { AgentProfile, AgentProfileSource } from '@/api/types'

const NEARNESS: Record<AgentProfileSource, number> = { project: 0, global: 1, plugin: 2 }

/** The profiles a session can start as, one per name, in the server's order. */
export function effectiveProfiles(profiles: readonly AgentProfile[]): AgentProfile[] {
  const nearest = new Map<string, AgentProfile>()
  for (const profile of profiles) {
    const seen = nearest.get(profile.name)
    if (!seen || NEARNESS[profile.source] < NEARNESS[seen.source]) nearest.set(profile.name, profile)
  }
  return profiles.filter((profile) => nearest.get(profile.name) === profile)
}

/** The profile a session starts as when none is picked: the default, else the first. */
export function defaultProfile(profiles: readonly AgentProfile[]): AgentProfile | undefined {
  return profiles.find((profile) => profile.is_default) ?? profiles[0]
}

/**
 * The profile name a session's header shows beside its title: the profile it
 * runs as when that is not the default one, else nothing. A delegated
 * session is titled `<profile>#n`, which already says it. Until the list is
 * loaded the default is taken to be `openagentd`, so the default's name never
 * flashes in.
 */
export function headerProfileName(
  name: string | null | undefined,
  sessionTitle: string | null | undefined,
  profiles: readonly AgentProfile[] | undefined,
): string | null {
  if (!name) return null
  const fallback = profiles ? defaultProfile(effectiveProfiles(profiles))?.name : undefined
  if (name === (fallback ?? 'openagentd')) return null
  if (sessionTitle?.startsWith(`${name}#`)) return null
  return name
}
