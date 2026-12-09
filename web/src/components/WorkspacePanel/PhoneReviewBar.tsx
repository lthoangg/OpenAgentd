/**
 * A phone's canvas page bar: ‹ Chat, the chat's title over "Canvas · <the
 * open tab>" (so the page says whose canvas it is; the plan adds its
 * status, "rev 2 · Needs you", which its tab then draws no row for), the
 * open tab's own actions (a slot it portals into: the plan's ⋯), and the "+"
 * that opens a view or tool, as the tab strip's "+" does on other layouts,
 * with the action sheet it opens.
 */
// Not compiled, as when this code was part of WorkspacePanel, which the React
// Compiler skipped; compiling it is a change of its own to verify.
'use no memo'
import { useState } from 'react'
import { Plus } from 'lucide-react'
import { PhoneNavBar } from '@/components/phone/PhoneNavBar'
import { Button } from '@/components/ui/button'
import type { DockOpenItem } from './DockLauncher'
import { DockOpenSheet } from './DockOpenMenu'

export function PhoneReviewBar({
  phone,
  items: phoneOpenItems,
  stripShown: phoneStripShown,
  chatTitle,
  tabTitle,
  tabStatus,
  onActionsSlot,
  onRequestClose,
}: {
  /** Off a phone only the (closed) sheet is mounted; the tab strip has the "+". */
  phone: boolean
  /** What the "+" opens, for the pane in focus. */
  items: DockOpenItem[]
  /** The focused pane draws a tab strip under the bar. */
  stripShown: boolean
  /** The chat this canvas belongs to; without one the bar says "Canvas". */
  chatTitle?: string | null
  /** The open tab's name, after "Canvas ·" under the chat's title. */
  tabTitle?: string | null
  /** The open tab's status, after its name (the plan's revision and state). */
  tabStatus?: string | null
  /** Receives the element the open tab puts its own actions in (``PhoneBarSlot``). */
  onActionsSlot?: (node: HTMLElement | null) => void
  onRequestClose?: () => void
}) {
  // Where the phone bar's "+" menu is open, if it is.
  const [phoneOpenMenu, setPhoneOpenMenu] = useState(false)
  // A phone's navigation bar: ‹ Chat (the one way out: no × beside it), the
  // title, and the "+" that opens a view or tool, as the tab strip's does on
  // other layouts. The tab strip under it draws the hairline; an empty page
  // has none, so the bar does.
  return (
    <>
      {phone && (
        <PhoneNavBar
          className={phoneStripShown ? 'border-transparent!' : undefined}
          back={onRequestClose ? { label: 'Chat', onBack: onRequestClose } : undefined}
          title={chatTitle || 'Canvas'}
          subtitle={chatTitle ? ['Canvas', tabTitle, tabTitle && tabStatus].filter(Boolean).join(' · ') : undefined}
          trailing={(
            <>
              <span data-phone-bar-actions="" ref={onActionsSlot} className="flex items-center empty:hidden" />
              {phoneOpenItems.length > 0 && (
                <Button
                  type="button"
                  variant="quiet"
                  size="icon-sm"
                  aria-label="Open in canvas"
                  aria-haspopup="dialog"
                  aria-expanded={phoneOpenMenu}
                  className="text-(--color-accent)!"
                  onClick={() => setPhoneOpenMenu(true)}
                >
                  <Plus size={20} aria-hidden="true" className="size-5" />
                </Button>
              )}
            </>
          )}
        />
      )}
      <DockOpenSheet open={phoneOpenMenu} items={phoneOpenItems} onClose={() => setPhoneOpenMenu(false)} />
    </>
  )
}
