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
 * Desktop shows the sidebar beside the section. Phones show either the
 * grouped section list or one section full-screen (`mobileView`), with Back
 * in the header. On a phone the two are a navigation stack (PhoneStack): a
 * section slides in over the list, ‹ Settings, an edge swipe or Android Back
 * slide it away again.
 *
 * The sidebar is a labelled list from 900px up and an icon rail below it
 * (names in tooltips), so the form keeps its width on a narrow window. A
 * touch screen has no tooltip, so it keeps the labelled list at every width.
 * Search finds single settings as well as sections (`settings-index.ts`),
 * on the sidebar, in a dialog from the rail, and on the phone section list.
 *
 * The frame is the shared `AppOverlay` (wide, app-level): the same card, gap
 * above the status bar, border and motion as every other overlay.
 */
import { useEffect, useMemo, useRef, useState, type HTMLAttributes } from 'react'
import { Search } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { CloseButton } from '@/components/ui/close-button'
import { AppOverlay, OVERLAY_MAX_WIDTH, OverlayHeader } from '@/components/ui/app-overlay'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { useSettingsStore, type SettingsSection } from '@/stores/useSettingsStore'
import {
  SETTINGS_GROUPS,
  mobileBackTarget,
  pageLabel,
  parentSection,
  type SettingsSectionDef,
  type TopLevelSection,
} from '@/components/settings/sections'
import { useSettingsSectionCounts, useVisibleSettingsSections } from '@/components/settings/useVisibleSections'
import { PhoneStack } from '@/components/phone/PhoneStack'
import { useIsPhone } from '@/hooks/use-is-phone'
import { useIsMobile } from '@/hooks/use-mobile'
import { useTauriDrag } from '@/hooks/use-tauri-drag'
import { ICON_SIZE } from '@/components/settings/tokens'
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

// Below 900px with a mouse the sidebar is an icon rail: `settings-rail:` /
// `settings-list:` (index.css).
function SidebarRow({
  item,
  count,
  active,
  onClick,
}: {
  item: SettingsSectionDef
  /** What the section holds, in words ("4 skills"). */
  count?: string | null
  active: boolean
  onClick: () => void
}) {
  const Icon = item.icon
  return (
    <Tooltip className="w-full">
      <TooltipTrigger
        className="w-full"
        render={
          <button
            type="button"
            onClick={onClick}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'group flex h-8 w-full items-center gap-2.5 rounded-control px-2.5 text-left text-xs transition-colors duration-(--motion-instant) pointer-coarse:h-9',
              'settings-rail:justify-center settings-rail:px-0',
              'focus-visible:-outline-offset-2',
              // The open page reads at a glance: the selected fill, in bold.
              active
                ? 'bg-(--color-fill-selected) font-semibold text-(--color-text-on-selected)'
                : 'text-(--color-text-2) hover:bg-(--color-fill-hover) hover:text-(--color-text)',
            )}
          >
            <Icon size={ICON_SIZE} aria-hidden="true" className="shrink-0 settings-list:hidden" />
            {/* The name stays for screen readers when the rail shows only the icon. */}
            <span className="min-w-0 flex-1 truncate settings-rail:sr-only">{item.label}</span>
            {count && (
              <span className="shrink-0 text-meta tabular-nums text-(--color-text-muted) settings-rail:hidden">
                {count}
              </span>
            )}
          </button>
        }
      />
      <TooltipContent side="right">
        <span className="block">{item.label}</span>
        <span className="block">{item.description}</span>
      </TooltipContent>
    </Tooltip>
  )
}

function GroupLabel({ children, first = false }: { children: string; first?: boolean }) {
  return (
    // A small muted label over its rows, not a bold row of its own.
    <p className={cn('px-2.5 pb-1 text-meta text-(--color-text-subtle) select-none settings-rail:hidden', first ? 'pt-1' : 'pt-4')}>
      {children}
    </p>
  )
}

/** The rail's search: an icon that opens the same search in a dialog. */
function RailSearch({ onOpen }: { onOpen: (hit: SettingsHit) => void }) {
  const sections = useVisibleSettingsSections()
  const search = useSettingsSearch(sections)
  const [open, setOpen] = useState(false)
  const choose = (hit: SettingsHit) => {
    setOpen(false)
    search.setQuery('')
    onOpen(hit)
  }
  return (
    <div className="flex justify-center settings-list:hidden">
      <Tooltip>
        <TooltipTrigger
          render={
            <Button type="button" variant="quiet" size="icon-sm" aria-label="Search settings" onClick={() => setOpen(true)}>
              <Search size={ICON_SIZE} aria-hidden="true" />
            </Button>
          }
        />
        <TooltipContent side="right">Search settings</TooltipContent>
      </Tooltip>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="md">
          <DialogTitle>Search settings</DialogTitle>
          <DialogDescription className="sr-only">Find a section or a single setting.</DialogDescription>
          <div className="mt-3 max-h-[60vh] scroll-y">
            <SettingsSearchField search={search} onOpen={choose} autoFocus />
            <SettingsSearchResults search={search} onOpen={choose} />
          </div>
        </DialogContent>
      </Dialog>
    </div>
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
  const counts = useSettingsSectionCounts()
  const active = parentSection(section)
  const search = useSettingsSearch(sections)

  return (
    <nav
      data-settings-nav=""
      aria-label="Settings categories"
      className={cn(
        'hidden h-full w-12 shrink-0 flex-col overflow-x-hidden overflow-y-auto border-r border-(--color-border) bg-(--bg-sidebar) px-1.5 pt-2 pb-4 select-none md:flex',
        'settings-list:w-60 settings-list:px-2',
      )}
    >
      {titled && (
        <h2 {...dragHandlers} className="px-2.5 pt-2 pb-3 text-title font-semibold text-(--color-text) settings-rail:sr-only">Settings</h2>
      )}
      {/* The search field's own gap sits over the first heading (General). */}
      <SettingsSearchField search={search} onOpen={onOpenHit} wrapperClassName="mb-3 settings-rail:hidden" />
      <RailSearch onOpen={onOpenHit} />
      {search.searching && <SettingsSearchResults search={search} onOpen={onOpenHit} className="pt-0 settings-rail:hidden" />}
      <div className={cn('flex flex-1 flex-col', search.searching && 'settings-list:hidden')}>
        {SETTINGS_GROUPS.map((group, index) => {
          const items = sections.filter((s) => s.group === group.id)
          if (items.length === 0) return null
          // The footer group (About) sits apart at the bottom.
          if (group.id === 'footer') {
            return (
              <div key={group.id} className="mt-auto flex flex-col gap-0.5 border-t border-(--color-border-subtle) pt-1.5 settings-list:pt-2">
                {items.map((item) => (
                  <SidebarRow
                    key={item.id}
                    item={item}
                    count={counts[item.id]}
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
              className="settings-rail:mt-1.5 settings-rail:border-t settings-rail:border-(--color-border-subtle) settings-rail:pt-1.5 settings-rail:first:mt-0 settings-rail:first:border-t-0 settings-rail:first:pt-0"
            >
              {group.label && <GroupLabel first={index === 0}>{group.label}</GroupLabel>}
              <div className="flex flex-col gap-0.5">
                {items.map((item) => (
                  <SidebarRow
                    key={item.id}
                    item={item}
                    count={counts[item.id]}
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

  // A search result for one setting opens its section, then scrolls to the
  // setting and focuses its control once the page has rendered it.
  const mainRef = useRef<HTMLElement>(null)
  const clearSearch = useRef<(() => boolean) | null>(null)
  const [reveal, setReveal] = useState<{ anchor: string; nonce: number } | null>(null)
  const openHit = (hit: SettingsHit) => {
    setSection(hit.section)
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

  // Focus starts where a Settings window's does: in the search field, or,
  // where the icon rail hides the field behind an icon, in the page itself.
  // On Close (or a rail icon) it drew a ring and opened a tooltip the moment
  // ⌘, opened Settings.
  const initialFocus = useMemo(() => ({
    get current(): HTMLElement | null {
      const modal = document.querySelector<HTMLElement>('[data-settings-modal]')
      const shown = (el: HTMLElement | null | undefined) => (el && el.getClientRects().length > 0 ? el : null)
      return shown(modal?.querySelector<HTMLElement>('nav[aria-label="Settings categories"] input[type="search"]')) ?? shown(modal?.querySelector<HTMLElement>('main'))
    },
  }), [])
  const atIndex = mobileView === 'index'
  // A page under a list is named for itself (Remote control under Account devices); an editor keeps its list's name, with its own as the page's title.
  const sectionLabel = section === 'account_devices-account' ? FEATURE_NAME : pageLabel(section)
  const backTarget = mobileBackTarget(section)
  const goBack = () => {
    if (backTarget === 'index') showIndex()
    else setSection(backTarget)
  }
  // A phone's Settings is a stack: the list, a section pushed over it. Back
  // (Android's included, which reaches the overlay as Escape) climbs a level
  // before it closes the sheet.
  const phone = useIsPhone()
  // A desktop window has no title band (mockup 7, option 1): "Settings" heads
  // the sidebar and Close sits in the page's corner. A phone, and a narrow or
  // short window where the page list stands alone, keep the band and its Back.
  const banded = useIsMobile() || phone
  // The desktop app: the header's bare strip moves the window, as the chat header does.
  const dragHandlers = useTauriDrag()

  const page = (
    <main
      ref={mainRef}
      // Focusable, so Settings can open with focus in the page.
      tabIndex={-1}
      className={cn(
        'relative flex min-w-0 flex-1 flex-col overflow-hidden bg-(--bg-page) outline-none',
        atIndex && !phone && 'max-md:hidden',
        phone && 'h-full',
      )}
    >
      {!banded && (
        <CloseButton className="absolute top-3 right-3 z-10" onClick={closeSettings} label="Close settings" />
      )}
      {/* Keyed by the page, so a new section fades in (``fast``), and by
          Discard, so a discarded page comes back without its edits. */}
      <div key={`${section}:${selectedName ?? ''}:${discards}`} className="oa-fade-in-fast min-h-0 flex-1 overflow-hidden flex flex-col">
        <SectionContent
          section={section}
          selectedName={selectedName}
          setSection={setSection}
        />
      </div>
    </main>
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
                <span className="md:hidden">{sectionLabel}</span>
                <span className="max-md:hidden">Settings</span>
              </>
            )
          }
          onClose={closeSettings}
          closeLabel="Close settings"
          dragHandlers={dragHandlers}
          back={atIndex ? undefined : {
            label: backTarget === 'index' ? 'Settings' : pageLabel(backTarget),
            onBack: goBack,
            // An editor shows its own "‹ Skills" where this one is hidden (EditorSubHeader).
            className: 'md:hidden',
          }}
        />}

        {/* Body */}
        {phone ? (
          <div className="relative min-h-0 flex-1">
            <PhoneStack
              root={(
                <div className="flex h-full min-w-0 flex-col overflow-hidden">
                  <SettingsMobileIndex phone onSelect={(s) => setSection(s)} onOpenHit={openHit} clearSearchRef={clearSearch} />
                </div>
              )}
              page={page}
              pushed={!atIndex}
              onBack={goBack}
              // A page two levels down (an editor, Remote control) goes back with the bar's ‹.
              backEnabled={backTarget === 'index'}
            />
          </div>
        ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <ModalSidebar section={section} onSelect={(s) => setSection(s)} onOpenHit={openHit} titled={!banded} dragHandlers={dragHandlers} />

          {atIndex && (
            <div className="flex min-w-0 flex-1 flex-col overflow-hidden md:hidden">
              <SettingsMobileIndex onSelect={(s) => setSection(s)} onOpenHit={openHit} />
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
