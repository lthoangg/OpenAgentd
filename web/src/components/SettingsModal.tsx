/**
 * SettingsModal — VS Code–style settings overlay.
 *
 * All navigation is internal: sidebar buttons + editor back/onCreated
 * callbacks update `useSettingsStore` without touching the URL.
 * No /settings/* routes are needed.
 *
 * Section metadata (labels, icons, grouping, mobile nav) lives in
 * `settings/sections.ts`. Only the content switch is here, because each
 * section takes different props.
 *
 * Desktop shows the sidebar beside the section. Phones, and a window too
 * narrow for both, show either the grouped section list or one section over
 * it (`mobileView`), with Back in the header. On a phone the two are a
 * navigation stack (PhoneStack): a section slides in over the list, ‹
 * Settings, an edge swipe or Android Back slide it away again.
 *
 * Choosing a page moves focus into it, so its first control is one Tab away
 * and not behind the rest of the list. Search finds single settings as well
 * as sections (`settings-index.ts`), on the sidebar and on the section list.
 *
 * The frame is the shared `AppOverlay` (wide, app-level): the same card, gap
 * above the status bar, border and motion as every other overlay.
 */
import { useEffect, useMemo, useRef, useState, type HTMLAttributes } from 'react'

import { CloseButton } from '@/components/ui/close-button'
import { AppOverlay, OVERLAY_MAX_WIDTH, OverlayHeader } from '@/components/ui/app-overlay'
import { listRowSurface } from '@/components/ui/list-row'
import { cn } from '@/lib/utils'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { useTaskCardStore } from '@/stores/useTaskCardStore'
import { useSettingsStore, type SettingsSection } from '@/stores/useSettingsStore'
import {
  SETTINGS_GROUPS,
  mobileBackTarget,
  pageLabel,
  parentSection,
  type SettingsSectionDef,
  type TopLevelSection,
} from '@/components/settings/sections'
import { useSettingsSectionNotes, useVisibleSettingsSections } from '@/components/settings/useVisibleSections'
import { PhoneStack } from '@/components/phone/PhoneStack'
import { useIsPhone } from '@/hooks/use-is-phone'
import { useMediaQuery } from '@/hooks/use-media-query'
import { useIsMobile } from '@/hooks/use-mobile'
import { useTauriDrag } from '@/hooks/use-tauri-drag'
import { SETTINGS_ALONE } from '@/components/settings/tokens'
import { SettingsMobileIndex } from '@/components/settings/SettingsMobileIndex'
import { SettingsSearchField, SettingsSearchResults, useSettingsSearch } from '@/components/settings/SettingsSearch'
import { revealSetting, type SettingsHit } from '@/components/settings/settings-index'
import { AboutSettingsPage } from '@/components/settings/pages/settings.about'
import { AppearanceSettingsPage, ChatSettingsPage } from '@/components/settings/pages/settings.general'
import { VoiceSettingsPage } from '@/components/settings/pages/settings.voice'
import { KeyboardSettingsPage } from '@/components/settings/pages/settings.keyboard'
import { DesktopSettingsPage } from '@/components/settings/pages/settings.desktop'
import { AccountDevicesSettingsPage, PhoneAccountSettingsPage } from '@/components/settings/pages/settings.account_devices'
import { FEATURE_NAME } from '@/components/settings/pages/remote-copy'
import { LocalServersSettingsPage } from '@/components/settings/pages/settings.local_servers'
import { ToolsSettingsPage } from '@/components/settings/pages/settings.tools'
import { NewSkillPage } from '@/components/settings/pages/settings.skills.new'
import { SkillEditorPage } from '@/components/settings/pages/settings.skills.$name'
import { NewConnectorPage } from '@/components/settings/pages/settings.connectors.new'
import { ConnectorDetailPage } from '@/components/settings/pages/settings.connectors.$name'
import { MemorySettingsPage } from '@/components/settings/pages/settings.memory'
import { AgentsSettingsPage } from '@/components/settings/pages/settings.agents'
import { ModelsSettingsPage, ProviderSettingsPage } from '@/components/settings/pages/settings.models'
import { WebSearchSettingsPage } from '@/components/settings/pages/settings.web_search'
import { PermissionsSettingsPage } from '@/components/settings/pages/settings.permissions'
import { WorkspacesSettingsPage } from '@/components/settings/pages/settings.workspaces'
import { SessionsSettingsPage } from '@/components/settings/pages/settings.sessions'
import { ExtensionsSettingsPage } from '@/components/settings/pages/settings.extensions'
import { PluginsSettingsPage } from '@/components/settings/pages/settings.plugins'

// ── Sidebar ───────────────────────────────────────────────────────────────

function SidebarRow({
  item,
  note,
  active,
  onClick,
}: {
  item: SettingsSectionDef
  /** What needs you there ("1 needs sign-in"). */
  note?: string | null
  active: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex h-8 w-full items-center gap-2 rounded-control px-3 text-left text-xs text-(--color-text) transition-colors duration-(--motion-instant) pointer-coarse:h-9',
        'focus-visible:-outline-offset-2',
        listRowSurface(active),
      )}
    >
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {note && <span className="shrink-0 text-meta text-(--color-text-muted)">{note}</span>}
    </button>
  )
}

function GroupLabel({ children, first = false }: { children: string; first?: boolean }) {
  return (
    // A small muted label over its rows, not a bold row of its own.
    <p className={cn('px-3 pb-1 text-meta text-(--color-text-muted) select-none', first ? 'pt-1' : 'pt-4')}>
      {children}
    </p>
  )
}

function ModalSidebar({
  section,
  onSelect,
  onOpenHit,
  titled,
  dragHandlers,
}: {
  section: SettingsSection
  onSelect: (s: TopLevelSection) => void
  onOpenHit: (hit: SettingsHit) => void
  /** Heads the sidebar with "Settings" (a desktop window has no title band). */
  titled: boolean
  /** The title's strip moves the desktop app's window, as the band did. */
  dragHandlers?: HTMLAttributes<HTMLElement>
}) {
  const sections = useVisibleSettingsSections()
  const notes = useSettingsSectionNotes()
  const active = parentSection(section)
  const search = useSettingsSearch(sections)

  return (
    <nav
      data-settings-nav=""
      aria-label="Settings categories"
      className="flex h-full w-60 shrink-0 flex-col overflow-x-hidden overflow-y-auto border-r border-(--color-border) bg-(--bg-sidebar) px-2 pt-2 pb-4 select-none settings-alone:hidden"
    >
      {titled && (
        <h2 {...dragHandlers} className="px-3 pt-2 pb-3 text-title font-semibold text-(--color-text)">Settings</h2>
      )}
      {/* The search field's own gap sits over the first heading (General). */}
      <SettingsSearchField search={search} onOpen={onOpenHit} wrapperClassName="mb-3" />
      {search.searching && <SettingsSearchResults search={search} onOpen={onOpenHit} className="pt-0" />}
      <div className={cn('flex flex-1 flex-col', search.searching && 'hidden')}>
        {SETTINGS_GROUPS.map((group, index) => {
          const items = sections.filter((s) => s.group === group.id)
          if (items.length === 0) return null
          // The footer group (About) sits apart at the bottom.
          if (group.id === 'footer') {
            return (
              <div key={group.id} className="mt-auto flex flex-col gap-0.5 border-t border-(--color-border-subtle) pt-2">
                {items.map((item) => (
                  <SidebarRow
                    key={item.id}
                    item={item}
                    note={notes[item.id]}
                    active={active === item.id}
                    onClick={() => onSelect(item.id)}
                  />
                ))}
              </div>
            )
          }
          return (
            <div
              key={group.id}
              role="group"
              aria-label={group.label ?? 'Pages'}
            >
              {group.label && <GroupLabel first={index === 0}>{group.label}</GroupLabel>}
              <div className="flex flex-col gap-0.5">
                {items.map((item) => (
                  <SidebarRow
                    key={item.id}
                    item={item}
                    note={notes[item.id]}
                    active={active === item.id}
                    onClick={() => onSelect(item.id)}
                  />
                ))}
              </div>
            </div>
          )
        })}
      </div>
    </nav>
  )
}

// ── Section content ───────────────────────────────────────────────────────

/**
 * Kept as an explicit switch rather than folded into the registry: each
 * section takes a different prop shape (list pages need selection callbacks,
 * editors need a name and a back handler), and a union type covering all of
 * them would be harder to read than this.
 */
function SectionContent({
  section,
  selectedName,
  setSection,
}: {
  section: SettingsSection
  selectedName: string | null
  setSection: (s: SettingsSection, name?: string) => void
}) {
  switch (section) {
    case 'appearance':
      return <AppearanceSettingsPage />
    case 'keyboard':
      return <KeyboardSettingsPage />
    case 'chat':
      return <ChatSettingsPage />
    case 'voice':
      return <VoiceSettingsPage />
    case 'desktop':
      return <DesktopSettingsPage />
    case 'local_servers':
      return <LocalServersSettingsPage />
    case 'account_devices':
      return <AccountDevicesSettingsPage />
    case 'account_devices-account':
      return <PhoneAccountSettingsPage />
    case 'tools':
      return <ToolsSettingsPage />
    // The Extensions group: a page per kind (an editor's Back lands on its list).
    case 'skills':
      return <ExtensionsSettingsPage kind="skills" onOpen={setSection} />
    case 'skills-new':
      return (
        <NewSkillPage
          onBack={() => setSection('skills')}
          onCreated={(name) => setSection('skills-edit', name)}
        />
      )
    case 'skills-edit':
      return selectedName ? (
        <SkillEditorPage name={selectedName} onBack={() => setSection('skills')} />
      ) : null
    case 'connectors':
      return <ExtensionsSettingsPage kind="connectors" onOpen={setSection} />
    case 'connectors-new':
      return (
        <NewConnectorPage
          onBack={() => setSection('connectors')}
          onCreated={(name) => setSection('connectors-edit', name)}
        />
      )
    case 'connectors-edit':
      return selectedName ? (
        <ConnectorDetailPage name={selectedName} onBack={() => setSection('connectors')} />
      ) : null
    case 'memory':       return <MemorySettingsPage />
    case 'agents':       return <AgentsSettingsPage />
    case 'plugins':      return <PluginsSettingsPage />
    case 'models':        return <ModelsSettingsPage />
    // Only a phone opens one: a desktop folds a provider open in the list.
    case 'models-edit':   return selectedName ? <ProviderSettingsPage id={selectedName} /> : null
    case 'web_search': return <WebSearchSettingsPage />
    case 'permissions': return <PermissionsSettingsPage />
    case 'workspaces':   return <WorkspacesSettingsPage />
    case 'sessions':     return <SessionsSettingsPage />
    case 'about':        return <AboutSettingsPage />
  }
  // No default above: a section without a case is a type error on this line.
  section satisfies never
  return <AboutSettingsPage />
}

// ── Modal ─────────────────────────────────────────────────────────────────

export function SettingsModal() {
  const open = useSettingsStore((s) => s.open)
  const section = useSettingsStore((s) => s.section)
  const selectedName = useSettingsStore((s) => s.selectedName)
  const setSection = useSettingsStore((s) => s.setSection)
  const showIndex = useSettingsStore((s) => s.showIndex)
  const mobileView = useSettingsStore((s) => s.mobileView)
  const closeSettings = useSettingsStore((s) => s.closeSettings)
  const pendingNavigation = useSettingsStore((s) => s.pendingNavigation)
  const resolveNavigation = useSettingsStore((s) => s.resolvePendingNavigation)
  const discards = useSettingsStore((s) => s.discards)
  // A phone's Settings is a stack: the list, a section pushed over it. Back
  // (Android's included, which reaches the overlay as Escape) climbs a level
  // before it closes the sheet.
  const phone = useIsPhone()

  // A search result for one setting opens its section, then scrolls to the
  // setting and focuses its control once the page has rendered it.
  const mainRef = useRef<HTMLElement>(null)
  const clearSearch = useRef<(() => boolean) | null>(null)
  const [reveal, setReveal] = useState<{ anchor: string; nonce: number } | null>(null)
  // A page chosen from a list takes the focus; one that an unsaved draft
  // holds back leaves it with the question.
  const openPage = (next: SettingsSection) => {
    setSection(next)
    if (phone || useSettingsStore.getState().pendingNavigation) return
    requestAnimationFrame(() => mainRef.current?.focus({ preventScroll: true }))
  }
  const openHit = (hit: SettingsHit) => {
    openPage(hit.section)
    setReveal(hit.kind === 'setting' ? { anchor: hit.anchor, nonce: Date.now() } : null)
  }
  useEffect(() => {
    if (!open || !reveal) return undefined
    let tries = 0
    let timer: number | undefined
    const attempt = () => {
      if (revealSetting(mainRef.current, reveal.anchor) || (tries += 1) > 12) return
      timer = window.setTimeout(attempt, 100)
    }
    attempt()
    return () => window.clearTimeout(timer)
  }, [open, reveal])

  // Focus starts where a Settings window's does: in the search field that is
  // on screen, or in the page when it stands alone. A phone's field would
  // raise the keyboard, so a phone starts on the page.
  const initialFocus = useMemo(() => ({
    get current(): HTMLElement | null {
      const modal = document.querySelector<HTMLElement>('[data-settings-modal]')
      const fields = phone ? [] : [...modal?.querySelectorAll<HTMLElement>('nav input[type="search"]') ?? []]
      return [...fields, mainRef.current].find((el) => el && el.getClientRects().length > 0) ?? null
    },
  }), [phone])
  const atIndex = mobileView === 'index'
  // A page under a list is named for itself (Remote control under Account devices); an editor keeps its list's name, with its own as the page's title.
  const sectionLabel = section === 'account_devices-account' ? FEATURE_NAME : pageLabel(section)
  // A task opened on this page (a provider's sign-in, a new device) is drawn
  // over it: Back leaves the task first.
  const task = useTaskCardStore((s) => s.page === section && (s.open !== null || s.notes !== null))
  useEffect(() => { if (open) useTaskCardStore.getState().pageShown(section) }, [open, section])
  const backTarget = mobileBackTarget(section)
  const goBack = () => {
    if (task) useTaskCardStore.getState().leave()
    else if (backTarget === 'index') showIndex()
    else setSection(backTarget)
  }
  // A desktop window has no title band (mockup 7, option 1): "Settings" heads
  // the sidebar and Close sits in the page's corner. A phone, and a narrow or
  // short window where the page list stands alone, keep the band and its Back.
  const alone = useMediaQuery(SETTINGS_ALONE)
  const short = useIsMobile()
  const banded = alone || short || phone
  // The desktop app: the header's bare strip moves the window, as the chat header does.
  const dragHandlers = useTauriDrag()

  const page = (
    <section
      ref={mainRef}
      aria-label={sectionLabel}
      // Focusable, so Settings can open with focus in the page.
      tabIndex={-1}
      className={cn(
        'relative flex min-w-0 flex-1 flex-col overflow-hidden bg-(--bg-page) outline-none',
        atIndex && !phone && 'settings-alone:hidden',
        phone && 'h-full',
      )}
    >
      {!banded && (
        <CloseButton className="absolute top-3 right-3 z-10" onClick={closeSettings} label="Close settings" />
      )}
      {/* Keyed by the page, so a new section fades in (``fast``), and by
          Discard, so a discarded page comes back without its edits. */}
      <div key={`${section}:${selectedName ?? ''}:${discards}`} inert={task} className={cn('oa-fade-in-fast min-h-0 flex-1 overflow-hidden flex flex-col', task && 'invisible')}>
        <SectionContent
          section={section}
          selectedName={selectedName}
          setSection={setSection}
        />
      </div>
      <div ref={useTaskCardStore.getState().setSlot} data-settings-task="" className="contents" />
    </section>
  )

  return (
    <AppOverlay
      open={open}
      onClose={closeSettings}
      // A phone's Back (and Escape) goes up a level; on the index it clears a search first.
      onEscape={phone ? (atIndex ? () => { if (!clearSearch.current?.()) closeSettings() } : goBack) : undefined}
      label="Settings"
      maxWidth={OVERLAY_MAX_WIDTH.wide}
      appLevel
      initialFocus={initialFocus}
      // ⌘, closes Settings even with unsaved changes (the prompt asks first);
      // opening something else over it is what `allowSwitch` blocks, so the
      // prompt never opens under the palette.
      toggleShortcut="settings"
      allowSwitch={() => Object.keys(useSettingsStore.getState().dirtyDrafts).length === 0}
    >
      {/* Settings pages scope their own shortcuts (⌘S) to this root. */}
      <div data-settings-modal="" className="group/settings relative flex min-h-0 flex-1 flex-col">
        {banded && <OverlayHeader
          title={
            // A phone's index carries a large title of its own.
            atIndex ? (phone ? '' : 'Settings') : phone ? sectionLabel : (
              <>
                <span className="settings-beside:hidden">{sectionLabel}</span>
                <span className="settings-alone:hidden">Settings</span>
              </>
            )
          }
          onClose={closeSettings}
          closeLabel="Close settings"
          dragHandlers={dragHandlers}
          back={atIndex ? undefined : {
            label: task ? sectionLabel : backTarget === 'index' ? 'Settings' : pageLabel(backTarget),
            onBack: goBack,
            // An editor shows its own "‹ Skills" where this one is hidden (EditorSubHeader).
            className: 'settings-beside:hidden',
          }}
        />}

        {/* Body */}
        {phone ? (
          <div className="relative min-h-0 flex-1">
            <PhoneStack
              root={(
                <div className="flex h-full min-w-0 flex-col overflow-hidden">
                  <SettingsMobileIndex phone onSelect={openPage} onOpenHit={openHit} clearSearchRef={clearSearch} />
                </div>
              )}
              page={page}
              pushed={!atIndex}
              onBack={goBack}
              // A page two levels down (an editor, Remote control) goes back with the bar's ‹.
              backEnabled={backTarget === 'index' && !task}
            />
          </div>
        ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <ModalSidebar section={section} onSelect={openPage} onOpenHit={openHit} titled={!banded} dragHandlers={dragHandlers} />

          {atIndex && (
            <div className="flex min-w-0 flex-1 flex-col overflow-hidden settings-beside:hidden">
              <SettingsMobileIndex onSelect={openPage} onOpenHit={openHit} />
            </div>
          )}

          {page}
        </div>
        )}
      </div>
      <ConfirmDialog
        open={pendingNavigation !== null}
        onOpenChange={(next) => { if (!next) resolveNavigation(false) }}
        title="Discard changes?"
        description="Your unsaved changes will be lost."
        confirmLabel="Discard changes"
        onConfirm={() => resolveNavigation(true)}
      />
    </AppOverlay>
  )
}
