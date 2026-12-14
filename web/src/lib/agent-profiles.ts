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
