/**
 * /settings and /settings/<section> — deep links into Settings, which is a
 * modal: open it (on the section when it names one) and hand the URL back
 * to the workspace. Without this route "settings" read as a session id and
 * the window sat on "Opening session…".
 *
 * `/settings/plugins?install=<id>` also asks the marketplace to open the
 * install dialog of plugin `<id>` (`useSettingsStore.pluginToInstall`).
 */
import { useEffect } from 'react'
import { useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { LoadingSplash } from '@/components/LoadingSplash'
import { SETTINGS_SECTIONS } from '@/components/settings/sections'
import { isPluginId } from '@/api/client/misc'
import { MOVED_SECTIONS, useSettingsStore, type SettingsSection } from '@/stores/useSettingsStore'

/** A sidebar page, or where an old page went; an editor needs its item, so links never name one. */
function sectionFrom(value: unknown): SettingsSection | undefined {
  if (typeof value === 'string' && MOVED_SECTIONS[value]) return MOVED_SECTIONS[value]
  return SETTINGS_SECTIONS.find((s) => s.id === value)?.id
}

export function SettingsPage() {
  const navigate = useNavigate()
  const params = useParams({ strict: false }) as { section?: unknown }
  const search = useSearch({ strict: false }) as { install?: unknown }
  const section = sectionFrom(params.section)
  const install = section === 'plugins' && isPluginId(search.install) ? search.install : null

  useEffect(() => {
    if (install) useSettingsStore.getState().setPluginToInstall(install)
    useSettingsStore.getState().openSettings(section)
    void navigate({ to: '/', replace: true })
  }, [section, install, navigate])

  return <LoadingSplash label="Opening Settings" message="Opening Settings…" />
}
