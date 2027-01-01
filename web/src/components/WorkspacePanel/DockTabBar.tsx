/**
 * DockTabBar — the canvas's one editor-tab strip.
 *
 * One row: scrolling tabs on the left, a fixed action cluster on the right:
 * the tab list (when the strip overflows, with how many tabs are out of
 * sight), "+" (every view and tool, including Terminal and Preview) and
 * maximize on desktop. One 28px size and one 14px glyph for the buttons, as
 * for the tab's own ×. Refresh lives in the toolbar of the tabs that read
 * the workspace, not here. Tabs are text only (design/redesign.md → Stage
 * icons and words), file names in mono; a view may carry a count (Changes 3);
 * a terminal running a command shows a spinner. While the strip overflows,
 * its clipped edge fades, so a cut tab never reads as a whole word.
 * Views (Git, Plan, Result…) come before a hairline and documents after it, as
 * in an editor; the preview tab is set in italics until it is kept.
 * The strip's end is the Canvas button's (AgentChatView/CanvasButton, ⌘D),
 * which stays in the window's corner whether the canvas shows or not.
 * While the canvas covers the chat, its strip is the panel's only header: it
 * takes the chat header's lead (``lead``, the traffic lights' room and the
 * sidebar's buttons).
 *
 * Tabs are plain buttons with ``aria-current`` rather than an ARIA
 * ``tablist`` (each has a sibling close button and a context menu, which
 * tab semantics do not model). ⌘W, middle-click and the tab menu
 * (right-click or Shift+F10) also close tabs; double-click keeps a preview.
 * Every menu row that has a key shows it (read from ``APP_SHORTCUTS`` and the
 * dock's chords), so a menu and its key cannot drift apart.
 *
 * Tabs move by drag along the strip (fine pointers, see ``useTabDrag``) and
 * with ⌥⇧←/→ from the keyboard. A right-click on the strip's free end opens
 * the "+" menu there; a double-click there is the header's (it zooms the
 * window, as the chat header does).
 */
import { Fragment, useEffect, useReducer, useRef, useState, type HTMLAttributes, type ReactNode } from 'react'
import { Check, ChevronDown, Maximize2, Minimize2, Plus } from 'lucide-react'
import { MiddleCut } from '@/components/ui/text/middle-cut'
import { Button } from '@/components/ui/button'
import { CanvasButtonRoom } from '@/components/stage/CanvasButtonRoom'
import { IconButton } from '@/components/ui/icon-button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { CONTEXT_MENU_ITEM_CLASS, ContextMenu, ContextMenuSeparator } from '@/components/ui/menu/context-menu'
import { TerminalTabButton } from '../Terminal/TerminalTabButton'
import type { OS } from '@/hooks/use-platform'
import { DOCK_TAB_SHORTCUTS, type AppShortcutName } from '@/lib/app-shortcuts'
import { useShortcutLabel } from '@/lib/keyboard/hooks'
import { isMenuKey, menuPointFor } from '@/lib/focus/item-keys'
import { matchChord } from '@/lib/keyboard/chord'
import { useFlipReorder } from '@/hooks/useFlipReorder'
import { cn } from '@/lib/utils'
import { absoluteWorkspacePath } from '@/utils/workspace'
import type { TerminalSessionMeta } from '@/stores/useTerminalStore'
import { SHELL_CONNECTING } from '@/stores/terminal-state'
import {
  DOCK_TAB_LIFTED_CLASS,
  DOCK_TAB_STRIP_CLASS,
  dockTabButtonClass,
  dockTabClass,
} from './dock-tab-styles'
import { MOVE_TAB_LEFT_CHORD, MOVE_TAB_RIGHT_CHORD, type DockTab, dockTabLabel, dockTabTooltip, isViewTab } from './dock-tabs'
import { STRIP_MENU_CLOSED, dockStripMenuStep, stripMenuAt } from './dock-strip-menu-state'
import type { DockOpenItem } from './DockLauncher'
import { DockTabCloseButton } from './DockTabCloseButton'
import { MenuShortcut } from '@/components/ui/kbd'
import { MenuAction } from '@/components/ui/menu/menu-action'
import { DockOpenMenu, OPEN_MENU_WIDTH, menuPointBelow } from './DockOpenMenu'
import { takeDockAddMenuRequest, useDockAddMenuRequest } from './dock-add-menu-request'
import { DOCK_TAB_ATTR, useTabDrag } from './useTabDrag'
import { copyText } from '@/lib/copy-text'
import { revealFile, revealFileLabel } from '@/lib/files/reveal-file'

/** File, diff and commit tabs name a path or a sha: mono. Views and terminals are words. */
// A page's address (or its own title) is not a path: only a file's name is set in code type.
const namesAPath = (tab: DockTab) => !isViewTab(tab) && tab.type !== 'terminal' && !(tab.type === 'preview' && (tab.fromPage || tab.target.kind === 'url'))

/** A file's name is cut in its middle, in the code font; any other title at its end. */
function TabTitle({ tab, className }: { tab: DockTab; className?: string }) {
  return namesAPath(tab)
    ? <MiddleCut text={tab.title} className={cn('font-mono', className)} />
    : <span className={cn('truncate', className)}>{tab.title}</span>
}

/** Which ends of the strip cut tabs off. */
type Clipped = 'none' | 'start' | 'end' | 'both'

/** What the strip shows of its tabs: which ends are clipped, and how many tabs are out of sight. */
interface StripView {
  clipped: Clipped
  hidden: number
}

const ALL_SHOWN: StripView = { clipped: 'none', hidden: 0 }

function clippedEnds(start: boolean, end: boolean): Clipped {
  if (start) return end ? 'both' : 'start'
  return end ? 'end' : 'none'
}

/** Scrolls the strip until the tab is whole. `onlyIfCut` leaves one the user scrolled out of view where it is. */
function showTabWhole(strip: HTMLElement, tabId: string, { onlyIfCut = false } = {}) {
  const tab = strip.querySelector<HTMLElement>(`[${DOCK_TAB_ATTR}="${CSS.escape(tabId)}"]`)
  if (!tab) return
  const box = strip.getBoundingClientRect()
  const rect = tab.getBoundingClientRect()
  if (onlyIfCut && (rect.left >= box.right || rect.right <= box.left)) return
  if (rect.right > box.right) strip.scrollLeft += rect.right - box.right
  else if (rect.left < box.left) strip.scrollLeft -= box.left - rect.left
}

/** Measures the scroller: a tab counts as hidden when any of it is cut off. */
function measureStrip(scroller: HTMLElement): StripView {
  const overflowing = scroller.scrollWidth > scroller.clientWidth + 1
  if (!overflowing) return ALL_SHOWN
  const box = scroller.getBoundingClientRect()
  let hidden = 0
  for (const node of scroller.querySelectorAll<HTMLElement>(`[${DOCK_TAB_ATTR}]`)) {
    const rect = node.getBoundingClientRect()
    if (rect.left < box.left - 1 || rect.right > box.right + 1) hidden += 1
  }
  return {
    clipped: clippedEnds(scroller.scrollLeft > 1, scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1),
    hidden,
  }
}

/** Fades whichever edge of the strip has more tabs beyond it. */
const FADE: Record<Clipped, string | undefined> = {
  none: undefined,
  start: '[mask-image:linear-gradient(to_right,transparent,black_24px)]',
  end: '[mask-image:linear-gradient(to_left,transparent,black_24px)]',
  both: '[mask-image:linear-gradient(to_right,transparent,black_24px,black_calc(100%-24px),transparent)]',
}

export interface DockTabBarProps {
  tabs: DockTab[]
  activeTabId: string
  /** The preview tab (italic, replaced by the next preview). */
  previewTabId?: string | null
  workspace: string
  terminalMetas: TerminalSessionMeta[]
  mobile: boolean
  os: OS
  registerTabRef: (id: string, node: HTMLButtonElement | null) => void
  onActivate: (id: string) => void
  onClose: (id: string) => void
  /** Tab menu: close every other tab / the tabs after this one / every tab. */
  onCloseOthers?: (id: string) => void
  onCloseToRight?: (id: string) => void
  onCloseAll?: (id: string) => void
  /** Moves a tab to an index of ``tabs``; omitted, tabs stay put. */
  onMove?: (id: string, toIndex: number) => void
  /** Keep a preview tab (double-click, Keep Open). */
  onKeep?: (id: string) => void
  /** Tab menu on files and diffs: the Changes list with the file's diff open. */
  onRevealInGit?: (path: string) => void
  /** A count beside a view's name, by tab type (Changes: its changed files). */
  counts?: Partial<Record<DockTab['type'], number>>
  /**
   * The "+" menu's rows (see ``dockOpenItems``); empty hides the button. A
   * phone's Review page keeps "+" in its navigation bar instead (``DockOpenMenu``).
   */
  openItems?: DockOpenItem[]
  /**
   * Spell ⌘1–⌘9 beside the tabs in the "All tabs" list: the app is the
   * desktop one (a browser keeps those keys for its own tabs).
   */
  numberKeys?: boolean
  /** ``null`` hides the toggle (mobile, or a forced narrow-window overlay). */
  maximized: boolean | null
  onToggleMaximized: () => void
  /**
   * The chat header's lead, folded open while ``covering``: the strip is then
   * the panel's only header. Kept mounted so it folds in and out.
   */
  lead?: ReactNode
  /** The canvas covers the chat panel (maximized, or a narrow window). */
  covering?: boolean
  /** Receives the element the open tab puts its own actions in (``StripSlot``), before "+". */
  onActionsSlot?: (node: HTMLElement | null) => void
  /** ``useTauriDrag``'s handlers: a press on the strip's free space moves the window. */
  dragHandlers?: HTMLAttributes<HTMLElement>
}

/** An icon action at the strip's end; one that opens a menu says whether it is showing. */
function ActionButton({ label, shortcut, onClick, children, expanded, ...data }: {
  label: string
  /** The app shortcut that does the same; the tooltip names it. */
  shortcut?: AppShortcutName
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void
  children: React.ReactNode
  /** Set on a button that opens a menu: whether it is showing. */
  expanded?: boolean
} & { [data: `data-${string}`]: string }) {
  return (
    <IconButton
      label={label}
      shortcut={shortcut}
      onClick={onClick}
      aria-haspopup={expanded === undefined ? undefined : 'menu'}
      aria-expanded={expanded}
      className={cn(expanded && 'bg-(--bg-key) text-(--color-text)')}
      {...data}
    >
      {children}
    </IconButton>
  )
}

/** The path a file or diff tab shows, absolute, for "Copy Path". */
function tabPath(tab: DockTab, workspace: string): string | null {
  const path = tab.type === 'file' ? tab.file.path : tab.type === 'diff' ? tab.path : null
  if (!path) return null
  return absoluteWorkspacePath(workspace, path)
}

/** Whether the tab's file is gone from the workspace: nothing to reveal. */
const isDeleted = (tab: DockTab) => (tab.type === 'file' ? tab.file.deleted === true : tab.type === 'diff' && tab.status === 'D')

/**
 * The tab-strip items every tab's menu shares (terminal tabs add theirs
 * first), in order and groups: closing, then keeping, then the path. Close all stands apart from the
 * other closings (it is the one that empties the strip). Moving a tab along
 * its strip is the drag's and ⌥⇧←/→'s. ``dismiss`` closes the menu before
 * the action runs.
 */
function DockTabMenuItems({ tab, tabs, workspace, dismiss, onClose, onCloseOthers, onCloseToRight, onCloseAll, preview = false, onKeep, onRevealInGit }: {
  tab: DockTab
  tabs: DockTab[]
  workspace: string
  dismiss: () => void
  onClose?: (id: string) => void
  onCloseOthers?: (id: string) => void
  onCloseToRight?: (id: string) => void
  onCloseAll?: (id: string) => void
  preview?: boolean
  onKeep?: (id: string) => void
  onRevealInGit?: (path: string) => void
}): ReactNode {
  const shortcut = useShortcutLabel()
  const index = tabs.findIndex((item) => item.id === tab.id)
  const hasOthers = tabs.length > 1
  const hasRight = index >= 0 && index < tabs.length - 1
  const path = tabPath(tab, workspace)
  const changedPath = tab.type === 'diff' ? tab.path : tab.type === 'file' ? tab.file.path : null
  const revealLabel = path && !isDeleted(tab) ? revealFileLabel() : null
  const item = (label: string, run: () => void, disabled = false, keys?: string) => (
    <MenuAction key={label} onDismiss={dismiss} onSelect={run} disabled={disabled} shortcut={keys}>
      {label}
    </MenuAction>
  )
  const groups: ReactNode[][] = [
    [
      onClose && item('Close', () => onClose(tab.id), false, shortcut('closeTab')),
      onCloseOthers && item('Close others', () => onCloseOthers(tab.id), !hasOthers),
      onCloseToRight && item('Close to the right', () => onCloseToRight(tab.id), !hasRight),
    ],
    [
      onCloseAll && item('Close all', () => onCloseAll(tab.id)),
    ],
    [
      preview && onKeep && item('Keep open', () => onKeep(tab.id)),
    ],
    [
      path && revealLabel && item(revealLabel, () => { void revealFile(workspace, path) }),
      path && item('Copy path', () => { void copyText(path) }),
      changedPath && onRevealInGit && item('Show in Changes', () => onRevealInGit(changedPath)),
    ],
  ].map((group) => group.filter(Boolean)).filter((group) => group.length > 0)
  return (
    <>
      {groups.map((group, at) => (
        <Fragment key={at}>
          {at > 0 && <ContextMenuSeparator />}
          {group}
        </Fragment>
      ))}
    </>
  )
}

/** Focus a tab's activate button (the first button in its wrapper). */
function focusTabButton(strip: HTMLElement | null, id: string) {
  const node = Array.from(strip?.querySelectorAll(`[${DOCK_TAB_ATTR}]`) ?? []).find((el) => el.getAttribute(DOCK_TAB_ATTR) === id)
  node?.querySelector<HTMLElement>('button')?.focus()
}

export function DockTabBar({
  tabs,
  activeTabId,
  previewTabId = null,
  workspace,
  terminalMetas,
  mobile,
  os,
  registerTabRef,
  onActivate,
  onClose,
  onCloseOthers,
  onCloseToRight,
  onCloseAll,
  onMove,
  onKeep,
  onRevealInGit,
  counts,
  openItems = [],
  numberKeys = false,
  maximized,
  onToggleMaximized,
  lead,
  covering = false,
  onActionsSlot,
  dragHandlers,
}: DockTabBarProps) {
  const shortcut = useShortcutLabel()
  const stripRef = useRef<HTMLDivElement>(null)
  const drag = useTabDrag({ enabled: !mobile && onMove !== undefined, onMove: onMove ?? (() => {}) })
  // A moved tab's node is re-inserted, which drops its focus: put it back
  // when the move came from the keyboard or the tab menu.
  const moveAndFocus = onMove && ((id: string, toIndex: number) => {
    onMove(id, toIndex)
    requestAnimationFrame(() => focusTabButton(stripRef.current, id))
  })
  // The one open menu: a tab's, "+", or every tab's list (dock-strip-menu-state).
  const [stripMenu, sendMenu] = useReducer(dockStripMenuStep, STRIP_MENU_CLOSED)
  const openMenuAt = stripMenuAt(stripMenu, 'add')
  const listMenuAt = stripMenuAt(stripMenu, 'list')
  // New tab (⌘T): open "+" under its button, now or as the strip mounts on a
  // canvas shown for it, empty or not.
  const addMenuRequested = useDockAddMenuRequest((s) => s.pending)
  const canOpenAdd = openItems.length > 0
  useEffect(() => {
    if (!addMenuRequested) return
    takeDockAddMenuRequest()
    const plus = stripRef.current?.querySelector<HTMLElement>('[data-dock-add]')
    if (canOpenAdd && plus) sendMenu({ type: 'openAdd', at: menuPointBelow(plus) })
  }, [addMenuRequested, canOpenAdd])
  const menuTab = stripMenu.kind === 'tab' ? tabs.find((tab) => tab.id === stripMenu.id) : undefined
  const tabMenuProps = { onKeep, onRevealInGit }
  const sharedMenu = (tab: DockTab, dismiss: () => void) => (
    <DockTabMenuItems
      tab={tab}
      tabs={tabs}
      workspace={workspace}
      dismiss={dismiss}
      onCloseOthers={onCloseOthers}
      onCloseToRight={onCloseToRight}
      onCloseAll={onCloseAll}
      preview={tab.id === previewTabId}
      {...tabMenuProps}
    />
  )
  // The tab list shows only when the strip cannot show every tab.
  const scrollerRef = useRef<HTMLDivElement>(null)
  // A closed tab's right-hand neighbours slide left into the gap and a new
  // tab rises in. A tab being dragged (or just dropped inside the strip) has
  // already moved the others, see ``useTabDrag``.
  useFlipReorder(scrollerRef, {
    axis: 'x',
    attr: DOCK_TAB_ATTR,
    enter: 'rise',
    skip: () => drag.draggingId !== null || drag.reorderedByDrag(),
  })
  const [view, setView] = useState<StripView>(ALL_SHOWN)
  const overflowing = view.clipped !== 'none'
  // The active tab is shown whole, its × included: a phone's strip fits
  // about two tabs, and a third opened at the end was cut off at the edge.
  useEffect(() => {
    const node = scrollerRef.current
    if (node) showTabWhole(node, activeTabId)
  }, [tabs.length, activeTabId])
  useEffect(() => {
    const node = scrollerRef.current
    if (!node || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      const next = measureStrip(node)
      setView((prev) => (prev.clipped === next.clipped && prev.hidden === next.hidden ? prev : next))
    }
    measure()
    const observer = new ResizeObserver(() => {
      // The tab list's button, and its "+1", take their room from the strip.
      showTabWhole(node, activeTabId, { onlyIfCut: true })
      measure()
    })
    observer.observe(node)
    node.addEventListener('scroll', measure, { passive: true })
    return () => {
      observer.disconnect()
      node.removeEventListener('scroll', measure)
    }
  }, [tabs.length, activeTabId])
  const viewCount = tabs.filter(isViewTab).length
  // ⌥⇧←/→ moves the focused tab one place; focus stays on it.
  const handleStripKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!moveAndFocus) return
    const direction = matchChord(event.nativeEvent, MOVE_TAB_LEFT_CHORD, os) ? -1 : matchChord(event.nativeEvent, MOVE_TAB_RIGHT_CHORD, os) ? 1 : 0
    if (direction === 0) return
    const id = (event.target as Element).closest(`[${DOCK_TAB_ATTR}]`)?.getAttribute(DOCK_TAB_ATTR)
    const index = id ? tabs.findIndex((tab) => tab.id === id) : -1
    if (!id || index < 0) return
    event.preventDefault()
    const to = index + direction
    if (to < 0 || to >= tabs.length) return
    moveAndFocus(id, to)
  }
  // ⌘1–⌘8 pick the tab at that position, ⌘9 the last one (see ``useDockTabs``).
  const tabNumberKey = (index: number): string | undefined => {
    if (!numberKeys) return undefined
    const slot = index < DOCK_TAB_SHORTCUTS.length - 1 ? index : index === tabs.length - 1 ? DOCK_TAB_SHORTCUTS.length - 1 : -1
    return slot < 0 ? undefined : shortcut(DOCK_TAB_SHORTCUTS[slot])
  }
  const gapOpensMenu = !mobile && openItems.length > 0
  // The strip is the canvas's header, so its free space moves the window,
  // and a double-click there zooms it, as the chat header does. A tab,
  // padding and × included, is pressed to pick it or drag it along the strip.
  const startWindowDrag = dragHandlers?.onMouseDown
  const handleStripMouseDown = startWindowDrag && ((event: React.MouseEvent<HTMLDivElement>) => {
    if ((event.target as Element).closest(`[${DOCK_TAB_ATTR}]`)) return
    startWindowDrag(event)
  })
  return (
    <div ref={stripRef} data-dock-strip="" className={DOCK_TAB_STRIP_CLASS} onMouseDown={handleStripMouseDown}>
      {lead && (
        // The same fold as the chat header's: a column sliding between 0 and
        // the lead's width, so the tabs glide aside as the canvas covers.
        <div
          data-dock-strip-lead=""
          inert={!covering}
          className={cn(
            'grid shrink-0 overflow-clip transition-[grid-template-columns,opacity]',
            covering
              ? 'grid-cols-[minmax(0,1fr)] opacity-100 duration-(--motion-base) ease-(--ease-sheet)'
              : 'grid-cols-[minmax(0,0fr)] opacity-0 duration-(--motion-fast) ease-(--ease-in-out)',
          )}
        >
          <div className="flex min-w-0">{lead}</div>
        </div>
      )}
      <div
        ref={scrollerRef}
        data-dock-tab-scroller=""
        data-clipped={overflowing ? view.clipped : undefined}
        className={cn('scrollbar-none flex min-w-0 flex-1 gap-0.5 overflow-x-auto overflow-y-hidden py-1 pl-1', FADE[view.clipped])}
        onKeyDown={handleStripKeyDown}
        {...drag.handlers}
      >
        {tabs.map((tab, index) => {
          const active = activeTabId === tab.id
          const dragging = drag.draggingId === tab.id
          // Views first, then a hairline, then documents.
          const divider = index === viewCount && viewCount > 0 && index < tabs.length
            ? <span key={`${tab.id}:divider`} aria-hidden="true" data-dock-tab-divider="" className="mx-1 my-2 w-px shrink-0 self-stretch bg-(--color-border-subtle)" />
            : null
          if (tab.type === 'terminal') {
            return [divider, (
              <TerminalTabButton
                key={tab.id}
                dockTabId={tab.id}
                className={dragging ? DOCK_TAB_LIFTED_CLASS : undefined}
                buttonRef={(node) => registerTabRef(tab.id, node)}
                meta={terminalMetas.find((m) => m.id === tab.termId) ?? {
                  id: tab.termId, contextKey: workspace, title: tab.title, shellState: SHELL_CONNECTING, order: 0,
                }}
                active={active}
                mobile={mobile}
                onActivate={() => onActivate(tab.id)}
                onClose={() => onClose(tab.id)}
                extraMenuItems={(dismiss) => sharedMenu(tab, dismiss)}
              />
            )]
          }
          const label = dockTabLabel(tab)
          const preview = tab.id === previewTabId
          const count = isViewTab(tab) ? counts?.[tab.type] : undefined
          const counted = count !== undefined && count > 0
          // A preview tab says so in its tooltip and, for screen readers, in
          // its description (the tooltip's exists only while it shows); its
          // name stays the file's.
          const previewNote = 'Preview: the next file replaces it; double-click to keep it'
          const pathTooltip = dockTabTooltip(tab)
          const tooltip = preview ? (pathTooltip ? `${pathTooltip} · ${previewNote}` : previewNote) : pathTooltip
          const tabButton = (
            <button
              ref={(node) => registerTabRef(tab.id, node)}
              type="button"
              aria-current={active ? 'true' : undefined}
              aria-label={label === tab.title && !counted ? undefined : label}
              aria-description={preview ? previewNote : counted && tab.type === 'review' ? `${count} changed ${count === 1 ? 'file' : 'files'}` : undefined}
              onClick={() => onActivate(tab.id)}
              // Double-click keeps a preview tab, as in editors.
              onDoubleClick={preview && onKeep ? () => onKeep(tab.id) : undefined}
              onContextMenu={(event) => {
                if (mobile) return
                event.preventDefault()
                sendMenu({ type: 'openTab', id: tab.id, at: { x: event.clientX, y: event.clientY } })
              }}
              onKeyDown={(event) => {
                if (mobile || !isMenuKey(event)) return
                event.preventDefault()
                const at = menuPointFor(event.currentTarget)
                sendMenu({ type: 'openTab', id: tab.id, at: { x: at.clientX, y: at.clientY } })
              }}
              onAuxClick={(event) => {
                if (event.button !== 1) return
                event.preventDefault()
                onClose(tab.id)
              }}
              className={cn(dockTabButtonClass(true), 'flex-1')}
            >
              <TabTitle tab={tab} className={cn(preview && 'italic')} />
              {counted && (
                <span data-dock-tab-count="" aria-hidden="true" className="shrink-0 font-mono phone:font-sans text-meta tabular-nums text-(--color-text-muted)">{count}</span>
              )}
            </button>
          )
          return [divider, (
            <div key={tab.id} data-dock-tab={tab.id} data-dock-tab-preview={preview || undefined} className={cn(dockTabClass(active), dragging && DOCK_TAB_LIFTED_CLASS)}>
              {tooltip ? (
                <Tooltip className="h-full min-w-0 flex-1">
                  <TooltipTrigger className="h-full min-w-0 flex-1" render={tabButton} />
                  <TooltipContent side="bottom">{tooltip}</TooltipContent>
                </Tooltip>
              ) : tabButton}
              <DockTabCloseButton title={label} active={active} onClick={() => onClose(tab.id)} />
            </div>
          )]
        })}
        {/* The strip's free end: a right-click opens the "+" menu where the
            pointer is. */}
        <div
          aria-hidden="true"
          data-dock-strip-gap=""
          className="min-w-2 flex-1"
          onContextMenu={gapOpensMenu ? (event) => {
            event.preventDefault()
            sendMenu({ type: 'openAdd', at: { x: event.clientX, y: event.clientY } })
          } : undefined}
        />
      </div>
      <div className="flex shrink-0 items-center gap-0.5 px-1">
        {overflowing && tabs.length > 1 && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="quiet"
                  size="trigger"
                  onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect()
                    sendMenu({ type: 'openList', at: { x: rect.right - OPEN_MENU_WIDTH, y: rect.bottom + 2 } })
                  }}
                  className={cn(
 'gap-0.5 px-2 py-0 font-mono phone:font-sans text-meta tabular-nums',
 listMenuAt !== null && 'bg-(--bg-key) text-(--color-text)',
 )}
                  aria-label={`All tabs (${tabs.length})`}
                  aria-description={view.hidden > 0 ? `${view.hidden} out of sight` : undefined}
                  aria-haspopup="menu"
                  aria-expanded={listMenuAt !== null}
                >
                  {view.hidden > 0 && <span data-dock-hidden-count="">+{view.hidden}</span>}
                  <ChevronDown size={12} className="size-3" aria-hidden="true" />
                </Button>
              }
            />
            <TooltipContent side="bottom">{view.hidden > 0 ? `All tabs · ${view.hidden} out of sight` : 'All tabs'}</TooltipContent>
          </Tooltip>
        )}
        {onActionsSlot && <span data-dock-strip-actions="" ref={onActionsSlot} className="flex items-center gap-0.5 empty:hidden" />}
        {openItems.length > 0 && (
          <ActionButton
            label="Open in canvas"
            shortcut="newTab"
            data-dock-add=""
            expanded={openMenuAt !== null}
            onClick={(event) => sendMenu({ type: 'openAdd', at: menuPointBelow(event.currentTarget) })}
          >
            <Plus size={16} aria-hidden="true" />
          </ActionButton>
        )}
        {!mobile && maximized !== null && (
          <ActionButton
            label={`${maximized ? 'Restore' : 'Maximize'} canvas`}
            shortcut="maximizeDock"
            onClick={onToggleMaximized}
          >
            {maximized
              ? <Minimize2 size={16} aria-hidden="true" />
              : <Maximize2 size={16} aria-hidden="true" />}
          </ActionButton>
        )}
        {/* The Canvas button floats over this corner (AgentChatView/CanvasButton). */}
        {!mobile && <CanvasButtonRoom />}
      </div>
      {listMenuAt && (
        <ContextMenu at={listMenuAt} label="All tabs" onDismiss={() => sendMenu({ type: 'close', menu: 'list' })} className="w-56">
          {tabs.map((tab, index) => {
            const keys = tabNumberKey(index)
            return (
              <button
                key={tab.id}
                type="button"
                role="menuitemradio"
                aria-checked={tab.id === activeTabId}
                className={cn(CONTEXT_MENU_ITEM_CLASS, 'pointer-coarse:h-9 pointer-coarse:text-sm')}
                onClick={() => { sendMenu({ type: 'close', menu: 'list' }); onActivate(tab.id) }}
              >
                <TabTitle tab={tab} className={cn('min-w-0 flex-1', tab.id === previewTabId && 'italic')} />
                {keys && <MenuShortcut>{keys}</MenuShortcut>}
                {tab.id === activeTabId && <Check size={12} className="shrink-0" aria-hidden="true" />}
              </button>
            )
          })}
        </ContextMenu>
      )}
      {openMenuAt && (
        <DockOpenMenu at={openMenuAt} items={openItems} onDismiss={() => sendMenu({ type: 'close', menu: 'add' })} />
      )}
      {stripMenu.kind === 'tab' && menuTab && (
        <ContextMenu at={stripMenu.at} label={`Actions for ${dockTabLabel(menuTab)}`} onDismiss={() => sendMenu({ type: 'close', menu: 'tab' })} className="min-w-44">
          <DockTabMenuItems
            tab={menuTab}
            tabs={tabs}
            workspace={workspace}
            dismiss={() => sendMenu({ type: 'close', menu: 'tab' })}
            onClose={onClose}
            onCloseOthers={onCloseOthers}
            onCloseToRight={onCloseToRight}
            onCloseAll={onCloseAll}
            preview={menuTab.id === previewTabId}
            {...tabMenuProps}
          />
        </ContextMenu>
      )}
    </div>
  )
}
