/**
 * SettingsPageLink — a page's name inside a sentence that opens that page
 * ("Connect one in Models & keys"). The name comes from `sections.ts`, so a
 * renamed page is never named the old way; opening it goes through the
 * unsaved-changes check as every other move between pages does.
 */
import { Button } from '@/components/ui/button'
import { pageLabel } from '@/components/settings/sections'
import { useSettingsStore, type SettingsSection } from '@/stores/useSettingsStore'

export function SettingsPageLink({ to }: { to: SettingsSection }) {
  const setSection = useSettingsStore((s) => s.setSection)
  return (
    <Button variant="link" size="xs" className="h-auto px-0 align-baseline" onClick={() => setSection(to)}>
      {pageLabel(to)}
    </Button>
  )
}
