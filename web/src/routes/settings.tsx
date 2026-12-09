/**
 * /settings and /settings/<section> — deep links into Settings, which is a
 * modal: open it (on the section when it names one) and hand the URL back
 * to the workspace. Without this route "settings" read as a session id and
 * the window sat on "Opening session…".
 */
import { useEffect } from 'react'
import { useNavigate, useParams } from '@tanstack/react-router'
import { LoadingSplash } from '@/components/LoadingSplash'
import { SETTINGS_SECTIONS } from '@/components/settings/sections'
import { MOVED_SECTIONS, useSettingsStore, type SettingsSection } from '@/stores/useSettingsStore'

/** A sidebar page, or where an old page went; an editor needs its item, so links never name one. */
function sectionFrom(value: unknown): SettingsSection | undefined {
  if (typeof value === 'string' && MOVED_SECTIONS[value]) return MOVED_SECTIONS[value]
  return SETTINGS_SECTIONS.find((s) => s.id === value)?.id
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
