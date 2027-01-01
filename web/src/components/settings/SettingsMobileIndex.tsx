/**
 * SettingsMobileIndex — the phone landing view of Settings: a search field
 * and every section, grouped as in the desktop sidebar, each with a one-line
 * description. Tapping a row opens that section full-screen; the overlay's
 * Back button returns here. A query lists matching sections and single
 * settings instead.
 *
 * On a phone (``phone``) it is words only, like an action sheet: a large
 * title and the sections' names. Descriptions live on each section's page.
 */
import { useEffect, type RefObject } from 'react'

import { PanelLinkRow } from '@/components/ui/link-row'
import { PanelSection } from '@/components/ui/panel-section'
import { SectionCard } from '@/components/ui/section-card'
import { SETTINGS_GROUPS } from '@/components/settings/sections'
import type { SettingsSection } from '@/stores/useSettingsStore'
import { SettingsSearchField, SettingsSearchResults, useSettingsSearch } from '@/components/settings/SettingsSearch'
import type { SettingsHit } from '@/components/settings/settings-index'
import { PAGE_BODY } from '@/components/settings/tokens'
import { useSettingsSectionNotes, useVisibleSettingsSections } from '@/components/settings/useVisibleSections'
import { cn } from '@/lib/utils'

export function SettingsMobileIndex({
  onSelect,
  onOpenHit,
  phone = false,
  clearSearchRef,
}: {
  onSelect: (section: SettingsSection) => void
  /** A search result: a section, or one setting inside it. Defaults to opening its section. */
  onOpenHit?: (hit: SettingsHit) => void
  /** A large title and no descriptions. */
  phone?: boolean
  /** Set to a function that clears a search in progress (true) or does nothing (false): Android Back clears it first. */
  clearSearchRef?: RefObject<(() => boolean) | null>
}) {
  const sections = useVisibleSettingsSections()
  const notes = useSettingsSectionNotes()
  const search = useSettingsSearch(sections)
  const openHit = onOpenHit ?? ((hit: SettingsHit) => onSelect(hit.section))
  const { searching, setQuery } = search
  useEffect(() => {
    if (!clearSearchRef) return
    clearSearchRef.current = () => {
      if (!searching) return false
      setQuery('')
      return true
    }
    return () => {
      clearSearchRef.current = null
    }
  }, [clearSearchRef, searching, setQuery])

  return (
    <nav data-settings-page="" aria-label="Settings sections" className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto bg-(--bg-page)">
      <div className={cn(PAGE_BODY, 'space-y-6 pt-4 pb-8')}>
        {phone && <h1 className="text-large-title font-semibold text-(--color-text)">Settings</h1>}
        <SettingsSearchField search={search} onOpen={openHit} />
        {search.searching && <SettingsSearchResults search={search} onOpen={openHit} className="pt-0" />}
        {!search.searching && SETTINGS_GROUPS.map((group) => {
          const items = sections.filter((s) => s.group === group.id)
          if (items.length === 0) return null
          const rows = items.map((item) => (
            <PanelLinkRow
              key={item.id}
              label={item.label}
              hint={phone ? undefined : item.description}
              count={notes[item.id]}
              onClick={() => onSelect(item.id)}
            />
          ))
          // The group without a heading (About) is a plain card.
          if (group.label === null) {
            return (
              <SectionCard key={group.id}>
                <div className="divide-y divide-(--color-border-subtle)">{rows}</div>
              </SectionCard>
            )
          }
          return (
            <PanelSection key={group.id} title={group.label} flush>
              {rows}
            </PanelSection>
          )
        })}
      </div>
    </nav>
  )
}
