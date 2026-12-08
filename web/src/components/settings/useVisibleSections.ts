import { useHealthQuery } from '@/queries/useHealthQuery'
import { isPhoneCloudShell } from '@/api/phone-cloud'
import { isDesktopShell } from '@/lib/desktop-shell'
import { useMcpServersQuery, useSkillFilesQuery } from '@/queries'
import type { SettingsSection } from '@/stores/useSettingsStore'
import { SETTINGS_SECTIONS, type SettingsSectionDef } from './sections'
import { pluralOrNull } from '@/lib/plural'

/**
 * The section registry minus sections whose backend capability is missing
 * (outside the apps, for one marked `inApps`), and desktop-only sections
 * outside the desktop app.
 */
export function useVisibleSettingsSections(): readonly SettingsSectionDef[] {
  const capabilities = useHealthQuery().data?.capabilities
  const desktop = isDesktopShell()
  const app = desktop || isPhoneCloudShell()
  return SETTINGS_SECTIONS.filter((s) =>
    (!s.capability || (s.inApps && app) || (capabilities?.includes(s.capability) ?? false))
    && (!s.desktopOnly || desktop),
  )
}


/**
 * What sits beside a section's nav entry, in words ("4 skills",
 * "1 needs sign-in"), so a bare number never has to be guessed; `null`
 * while loading or when there is nothing worth saying.
 */
export function useSettingsSectionCounts(): Partial<Record<SettingsSection, string | null>> {
  const skillsQ = useSkillFilesQuery()
  const mcpQ = useMcpServersQuery()
  const servers = mcpQ.data?.servers
  const signIn = servers?.filter((s) => s.enabled && s.state === 'auth_required').length ?? 0
  const skills = skillsQ.data?.skills.length
  return {
    skills: pluralOrNull(skills, 'skill'),
    // What needs you first, else how many.
    connectors: signIn > 0 ? `${signIn} needs sign-in` : pluralOrNull(servers?.length, 'connector'),
  }
}
