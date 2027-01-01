import { useHealthQuery } from '@/queries/useHealthQuery'
import { useHardwareKeyboard } from '@/hooks/use-hardware-keyboard'
import { useIsPhone } from '@/hooks/use-is-phone'
import { isPhoneCloudShell } from '@/api/phone-cloud'
import { isDesktopShell } from '@/lib/desktop-shell'
import { useMcpServersQuery } from '@/queries'
import type { SettingsSection } from '@/stores/useSettingsStore'
import { SETTINGS_SECTIONS, type SettingsSectionDef } from './sections'

/**
 * The section registry minus sections whose backend capability is missing
 * (outside the apps, for one marked `inApps`), and desktop-only sections
 * outside the desktop app, and on a touch phone with no hardware keyboard
 * yet, the pages only a keyboard can use.
 */
export function useVisibleSettingsSections(): readonly SettingsSectionDef[] {
  const capabilities = useHealthQuery().data?.capabilities
  const desktop = isDesktopShell()
  const app = desktop || isPhoneCloudShell()
  const phone = useIsPhone()
  const hardwareKeyboard = useHardwareKeyboard()
  const keys = !phone || hardwareKeyboard
  return SETTINGS_SECTIONS.filter((s) =>
    (!s.capability || (s.inApps && app) || (capabilities?.includes(s.capability) ?? false))
    && (!s.desktopOnly || desktop)
    && (!s.keyboardOnly || keys),
  )
}

/**
 * What needs you on a page, beside its name in the list ("1 needs sign-in");
 * how many things a page holds is said on the page.
 */
export function useSettingsSectionNotes(): Partial<Record<SettingsSection, string | null>> {
  const servers = useMcpServersQuery().data?.servers
  const signIn = servers?.filter((s) => s.enabled && s.state === 'auth_required').length ?? 0
  return { connectors: signIn > 0 ? `${signIn} ${signIn === 1 ? 'needs' : 'need'} sign-in` : null }
}
