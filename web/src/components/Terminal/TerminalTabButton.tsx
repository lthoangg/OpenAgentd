/**
 * TerminalTabButton — tab chip for a terminal session in
 * WorkspacePanel (terminal needs an attached workspace).
 *
 * Desktop: right-click opens a small menu (Rename / Clear / Close).
 * Mobile: long-press opens the same choice as the app's ActionSheet — no
 * native context menu on touch, matching the LongPressButton pattern used
 * elsewhere (Sidebar sessions, changed-files, commits). Both are text only. The × is on every
 * platform (36px on touch), the same ``DockTabCloseButton`` as on the dock's
 * other tabs. The menu spells the keys: F2 renames, ⌘W closes.
 * Rename edits the title in place, like a sidebar session; F2 or a
 * double-click on a desktop tab starts it too.
 * Both funnel into useTerminalStore.rename() / .clear() / .close().
 */

import { useReducer, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'

import { ActionSheet } from '@/components/ui/action-sheet'
import { ContextMenu, ContextMenuSeparator } from '@/components/ui/menu/context-menu'
import { MenuAction } from '@/components/ui/menu/menu-action'
import { InlineTitleInput } from '@/components/ui/inline-title-input'
import { LongPressButton } from '@/components/ui/long-press-button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { dockTabButtonClass, dockTabClass } from '@/components/WorkspacePanel/dock-tab-styles'
import { DockTabCloseButton } from '@/components/WorkspacePanel/DockTabCloseButton'
import { getPlatform, type OS } from '@/hooks/use-platform'
import { APP_SHORTCUTS, shortcutLabel } from '@/lib/app-shortcuts'
import { isMenuKey, isRenameKey, menuPointFor } from '@/lib/focus/item-keys'
import { cn } from '@/lib/utils'
import { TAB_IDLE, terminalTabStep } from './terminal-tab-state'
import { useTerminalStore, type TerminalSessionMeta } from '@/stores/useTerminalStore'

interface TerminalTabButtonProps {
  meta: TerminalSessionMeta
  active: boolean
  mobile: boolean
  onActivate: () => void
  className?: string
  buttonRef?: (node: HTMLButtonElement | null) => void
  /** Tab-strip items (Close Others, …) appended to the desktop menu. */
  extraMenuItems?: (dismiss: () => void) => ReactNode
  /** Closes the tab through the dock, which picks the next active tab. */
  onClose?: () => void
  /** The dock strip's tab id, marking the wrapper as a drag handle. */
  dockTabId?: string
  /** Spells the keys in the menu and the × tooltip; read from the platform when omitted. */
  os?: OS
}

export function TerminalTabButton({
  meta,
  active,
  mobile,
  onActivate,
  className,
  buttonRef,
  extraMenuItems,
  onClose,
  dockTabId,
  os: osProp,
}: TerminalTabButtonProps) {
  // The tab's menu (pointer or phone sheet) or its rename field: one at a time (terminal-tab-state).
  const [terminalTab, sendTab] = useReducer(terminalTabStep, TAB_IDLE)
  const renaming = terminalTab.kind === 'renaming'
  const desktopMenuAt = terminalTab.kind === 'menu' ? terminalTab.at : null
  const closeMenu = () => sendTab({ type: 'closeMenu' })
  const close = onClose ?? (() => useTerminalStore.getState().close(meta.id))
  const os = osProp ?? getPlatform().os
  // A command is running (not just the prompt): the tab shows a spinner and
  // says so to assistive tech; otherwise it is text only (design/redesign.md
  // → Stage icons and words). Desktop only for now.
  const running = !mobile && meta.busy === true

  const openRename = () => sendTab({ type: 'rename' })
  // The tab button remounts in place of the field; give it focus back so
  // the keyboard continues from the renamed tab.
  const endRename = () => {
    sendTab({ type: 'renamed' })
    requestAnimationFrame(() => {
      const active = document.activeElement
      if (active === document.body || active === null) {
        document.querySelector<HTMLElement>(`[data-terminal-tab="${CSS.escape(meta.id)}"]`)?.focus({ preventScroll: true })
      }
    })
  }

  return (
    <>
      {/* Same editor-tab chrome as the dock's file/diff/commit tabs: the
          wrapper carries the tab surface, the activate button and the close
          button are siblings (never a control nested inside a button). */}
      <div data-dock-tab={dockTabId} className={cn(dockTabClass(active), className)}>
        {renaming ? (
          <div className="flex h-full min-w-0 flex-1 items-center gap-1.5 px-2">
            <InlineTitleInput
              initial={meta.title}
              label="Terminal name"
              maxLength={64}
              onSubmit={(title) => {
                useTerminalStore.getState().rename(meta.id, title)
                endRename()
              }}
              onCancel={endRename}
              className="h-5 w-32 flex-1 text-xs"
            />
          </div>
        ) : (
        <Tooltip className="h-full min-w-0 flex-1">
          <TooltipTrigger
            className="h-full min-w-0 flex-1"
            render={
              <LongPressButton
                ref={buttonRef}
                type="button"
                data-terminal-tab={meta.id}
                aria-current={active ? 'true' : undefined}
                aria-description={running ? 'Running' : undefined}
                enabled={mobile}
                onLongPress={() => {
                  sendTab({ type: 'openMenu', at: null })
                }}
                onContextMenu={(e) => {
                  if (mobile) return
                  e.preventDefault()
                  sendTab({ type: 'openMenu', at: { x: e.clientX, y: e.clientY } })
                }}
                onKeyDown={(e) => {
                  if (mobile) return
                  if (isRenameKey(e)) {
                    e.preventDefault()
                    openRename()
                  } else if (isMenuKey(e)) {
                    e.preventDefault()
                    const at = menuPointFor(e.currentTarget)
                    sendTab({ type: 'openMenu', at: { x: at.clientX, y: at.clientY } })
                  }
                }}
                onClick={onActivate}
                onDoubleClick={() => {
                  if (!mobile) openRename()
                }}
                onAuxClick={(e) => {
                  if (mobile || e.button !== 1) return
                  e.preventDefault()
                  close()
                }}
                className={cn(dockTabButtonClass(true), 'flex-1')}
              >
                {running && <Loader2 data-terminal-running="" size={12} className="shrink-0 animate-spin text-(--color-text-2)" aria-hidden="true" />}
                {/* Words, as the other views' tabs: only paths and shas are mono. */}
                <span className="truncate">{meta.title}</span>
              </LongPressButton>
            }
          />
          <TooltipContent>{running ? `${meta.title} · Running` : meta.title}</TooltipContent>
        </Tooltip>
        )}
        {!renaming && (
          <DockTabCloseButton
            title={meta.title}
            active={active}
            os={os}
            onClick={(e) => {
              e.stopPropagation()
              close()
            }}
          />
        )}
      </div>

      {/* Desktop: right-click menu, in words; Close is neutral, as in the other tabs' menu. */}
      {desktopMenuAt && (
        <ContextMenu at={desktopMenuAt} label={`Actions for ${meta.title}`} onDismiss={closeMenu}>
          <MenuAction onDismiss={closeMenu} onSelect={openRename} shortcut="F2">
            Rename
          </MenuAction>
          <MenuAction onDismiss={closeMenu} onSelect={() => useTerminalStore.getState().clear(meta.id)}>
            Clear
          </MenuAction>
          <MenuAction onDismiss={closeMenu} onSelect={close} shortcut={shortcutLabel(APP_SHORTCUTS.closeTab, os)}>
            Close
          </MenuAction>
          {extraMenuItems && (
            <>
              <ContextMenuSeparator />
              {extraMenuItems(closeMenu)}
            </>
          )}
        </ContextMenu>
      )}

      {/* Phone: a long press opens the app's action sheet, as the Git rows do. */}
      <ActionSheet
        open={terminalTab.kind === 'menu' && terminalTab.at === null}
        onClose={closeMenu}
        title={meta.title}
        items={[
          { id: 'rename', label: 'Rename', run: openRename },
          { id: 'clear', label: 'Clear terminal', run: () => useTerminalStore.getState().clear(meta.id) },
          { id: 'close', label: 'Close terminal', separatorBefore: true, run: close },
        ]}
      />
    </>
  )
}
