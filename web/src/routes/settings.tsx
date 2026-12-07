/**
 * /settings and /settings/<section> — deep links into Settings, which is a
 * modal: open it (on the section when it names one) and hand the URL back
 * to the workspace. Without this route "settings" read as a session id and
 * the window sat on "Opening chat…".
 */
import { useEffect } from 'react'
import { useNavigate, useParams } from '@tanstack/react-router'
import { LoadingSplash } from '@/components/LoadingSplash'
import { SETTINGS_PAGES, SETTINGS_SECTIONS } from '@/components/settings/sections'
import { useSettingsStore, type SettingsSection } from '@/stores/useSettingsStore'

/** The six pages and the pages under them; an editor needs its item, so links never name one. */
function sectionFrom(value: unknown): SettingsSection | undefined {
  return SETTINGS_SECTIONS.find((s) => s.id === value)?.id ?? SETTINGS_PAGES.find((p) => p.id === value)?.id
}

export function SettingsPage() {
  const navigate = useNavigate()
  const params = useParams({ strict: false }) as { section?: unknown }
  const section = sectionFrom(params.section)

  useEffect(() => {
    useSettingsStore.getState().openSettings(section)
    void navigate({ to: '/', replace: true })
  }, [section, navigate])

  return <LoadingSplash label="Opening Settings" message="Opening Settings…" />
}
