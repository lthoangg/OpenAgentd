/**
 * Dropdown — select/menu primitive, zero external dependencies.
 *
 * Two modes:
 *
 *  Action menu (no value prop):
 *    <Dropdown trigger={<>Label</>}>
 *      <DropdownItem onSelect={() => …}>Option</DropdownItem>
 *    </Dropdown>
 *
 *  Controlled select (value + onValueChange):
 *    <Dropdown value={current} onValueChange={setValue} trigger="Choose…">
 *      <DropdownItem value="a">Option A</DropdownItem>
 *      <DropdownItem value="b">Option B</DropdownItem>
 *    </Dropdown>
 *
 * The panel is portal-rendered and anchored below (flip to top if needed).
 * Panel min-width matches the trigger width via inline style.
 *
 * On a phone the same items open in a bottom sheet under ``title`` (or the
 * aria-label), in 44px rows, as every phone menu does (design/phone.md →
 * menus are action sheets). The sheet closes itself on a tap outside, a pull
 * down or Back, so the outside-click and key-layer handling are desktop's.
 *
 * ## Keyboard
 *
 * Focus stays on the trigger the whole time and the active option is published
 * via `aria-activedescendant`. That is deliberate: the panel is portalled to
 * `document.body`, so it sits *outside* any modal focus trap (which scopes its
 * query to the dialog element). Moving real focus into the panel would put it
 * beyond the trap's reach and strand keyboard users with an open menu they
 * cannot operate.
 *
 *   ArrowDown / ArrowUp  open, then move the active option (no wrap)
 *   Home / End           jump to the first / last option
 *   Enter / Space        open, or select the active option
 *   Escape               close the menu only, without reaching outer layers
 *   Tab                  close the menu and let focus move on
 */
import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Check } from 'lucide-react'
import { cn } from '@/lib/utils'
import { getVisibleViewport, onVisibleViewportChange } from '@/lib/visible-viewport'
import { DURATIONS_S } from '@/lib/motion'
import { buttonVariants } from '@/components/ui/button'
import { useDeferredUnmount } from '@/components/ui/_use-deferred-unmount'
import { usePresenceMotion } from '@/components/ui/_use-presence-motion'
import { MENU_ITEM_CLASS, MENU_PANEL_CLASS, MENU_SEPARATOR_CLASS } from '@/components/ui/menu/menu-styles'
import { blinkThen, isBlinking, shouldBlink } from '@/components/ui/menu/_menu-blink'
import { KeyLayerScope, useKeyLayer } from '@/lib/keyboard/hooks'
import { hoverIntent } from '@/hooks/use-hover-intent'
import { useIsPhone } from '@/hooks/use-is-phone'
import { BottomSheet } from '@/components/ui/bottom-sheet'

// ─── Context ────────────────────────────────────────────────────────────────

interface DropdownCtx {
  open: boolean
  setOpen: (v: boolean) => void
  triggerRef: React.RefObject<HTMLButtonElement | null>
}
const DropdownContext = createContext<DropdownCtx | null>(null)

function useDropdownCtx() {
  const ctx = useContext(DropdownContext)
  if (!ctx) throw new Error('DropdownItem must be inside Dropdown')
  return ctx
}

// ─── Item ────────────────────────────────────────────────────────────────────

interface DropdownItemProps extends ComponentPropsWithRef<'button'> {
  /** Checked: the picked option, or in an action menu one of a few choices that is on. */
  active?: boolean
  /** A hairline above: another group of rows starts here. */
  separatorBefore?: boolean
  value?: string
  onSelect?: () => void
  /** Set by Dropdown: this item is the keyboard's active option. */
  highlighted?: boolean
  /** Set by Dropdown: a value picker renders options, an action menu menu items. */
  selectMode?: boolean
}

function DropdownItem({
  active,
  separatorBefore = false,
  value: _value,
  onSelect,
  highlighted,
  selectMode,
  className,
  children,
  ...props
}: DropdownItemProps) {
  const { setOpen } = useDropdownCtx()
  const row = (
    <button
      type="button"
      role={selectMode ? 'option' : active === undefined ? 'menuitem' : 'menuitemradio'}
      aria-selected={selectMode ? !!active : undefined}
      aria-checked={selectMode ? undefined : active}
      // Focus never enters the panel (see the module docstring), so the active
      // option is conveyed by attribute rather than by focus.
      tabIndex={-1}
      data-highlighted={highlighted || undefined}
      className={cn(
        MENU_ITEM_CLASS,
        'shrink-0 outline-none',
        'text-(--color-text)',
        className,
      )}
      onClick={(event) => {
        const row = event.currentTarget
        const run = () => {
          onSelect?.()
          setOpen(false)
        }
        // The chosen row blinks once before it acts and the menu closes.
        if (isBlinking(row)) return
        if (shouldBlink(row)) blinkThen(row, run)
        else run()
      }}
      {...props}
    >
      <span className="flex-1">{children}</span>
      {active && <Check size={12} className="shrink-0 text-(--color-text-muted)" aria-hidden="true" />}
    </button>
  )
  return separatorBefore ? <><div aria-hidden="true" className={cn(MENU_SEPARATOR_CLASS, 'shrink-0')} />{row}</> : row
}

// ─── Root ────────────────────────────────────────────────────────────────────

interface DropdownProps {
  trigger: ReactNode
  children: ReactNode
  value?: string
  onValueChange?: (value: string) => void
  /** Trigger text for the selected value, when it should differ from the
   *  option's own label (e.g. "Workspace: site"). */
  renderValue?: (value: string, label: ReactNode) => ReactNode
  className?: string
  panelClassName?: string
  /** Which trigger edge the panel lines up with; ``end`` suits triggers at a right edge. */
  align?: 'start' | 'end'
  id?: string
  'aria-label'?: string
  /** The phone sheet's title; the aria-label without one. */
  title?: string
  'aria-invalid'?: boolean | 'true' | 'false'
  'aria-describedby'?: string
  disabled?: boolean
  /** Keep the trigger's own height on touch instead of growing it to 36px,
   *  for triggers inside a 32px toolbar (they size themselves). */
  dense?: boolean
  /** Draw the trigger with ``className`` alone, not as a select: an icon
   *  button, whose 32px has no room for a select's side padding, or a phone
   *  bar button. */
  bare?: boolean
}

function Dropdown({
  trigger,
  children,
  value,
  onValueChange,
  renderValue,
  className,
  panelClassName,
  align = 'start',
  id,
  'aria-label': ariaLabel,
  title,
  'aria-invalid': ariaInvalid,
  'aria-describedby': ariaDescribedby,
  disabled,
  dense = false,
  bare = false,
}: DropdownProps) {
  const [open, setOpen] = useState(false)
  const phone = useIsPhone()
  // Unmounts when the ``fast`` exit (usePresenceMotion) ends.
  const { mounted: panelMounted, closing: panelClosing } = useDeferredUnmount(open, DURATIONS_S.fast * 1000)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  usePresenceMotion(panelRef, panelMounted, panelClosing)
  const [pos, setPos] = useState<{ top: number; left: number; width: number; maxHeight?: number; flipsUp: boolean }>({
    top: 0,
    left: 0,
    width: 0,
    flipsUp: false,
  })
  const uid = useId()
  /** Index of the keyboard's active option, or -1 for none. */
  const [highlight, setHighlight] = useState(-1)

  const reposition = useCallback(() => {
    const t = triggerRef.current
    if (!t) return
    const rect = t.getBoundingClientRect()
    const panel = panelRef.current
    const panelH = (panel && Math.max(panel.scrollHeight, panel.offsetHeight)) || 200
    const panelW = panel?.offsetWidth ?? rect.width
    // Measure against the *visible* area: on iOS the soft keyboard covers the
    // bottom of the screen without shrinking ``innerHeight``.
    const vp = getVisibleViewport()
    const below = vp.bottom - rect.bottom - 12
    const above = rect.top - vp.top - 12
    // Flip upward only when the panel overflows below and there is more room above.
    const flipsUp = panelH > below && above > below
    const space = Math.max(0, Math.floor(flipsUp ? above : below))
    setPos({
      top: flipsUp ? Math.max(vp.top + 8, rect.top - Math.min(panelH, space || panelH) - 4) : rect.bottom + 4,
      left: align === 'end' ? Math.max(8, rect.right - Math.max(panelW, rect.width)) : rect.left,
      width: rect.width,
      maxHeight: space || undefined,
      flipsUp,
    })
  }, [align])

  useEffect(() => {
    if (!panelMounted) return
    reposition()
    const onScroll = (e: Event) => {
      if (!panelRef.current?.contains(e.target as Node)) reposition()
    }
    window.addEventListener('scroll', onScroll, { passive: true, capture: true })
    const stopViewport = onVisibleViewportChange(reposition)
    return () => {
      window.removeEventListener('scroll', onScroll, { capture: true })
      stopViewport()
    }
  }, [panelMounted, reposition])

  // A click or focus outside closes: focus covers what a click cannot, such
  // as a shortcut that opens a dialog, which takes focus, under the open menu.
  useEffect(() => {
    if (!open || phone) return
    const handler = (e: Event) => {
      if (
        panelRef.current?.contains(e.target as Node) ||
        triggerRef.current?.contains(e.target as Node)
      ) return
      setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    document.addEventListener('focusin', handler)
    return () => {
      document.removeEventListener('mousedown', handler)
      document.removeEventListener('focusin', handler)
    }
  }, [open, phone])

  // Escape closes it while it is the top layer (the trigger handles its own).
  // Opening it closes the other menus and popovers, not the one it sits in.
  const layer = useKeyLayer(open && !phone, { kind: 'transient', onClose: () => setOpen(false) })

  // Drop the active option when closed; while open, keep it scrolled into view
  // since focus stays on the trigger.
  useEffect(() => {
    if (!open) setHighlight(-1)
    else if (highlight >= 0) document.getElementById(`${uid}-item-${highlight}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [open, highlight, uid])

  // In select mode: derive display label + inject active+onSelect into items
  const childrenArray = Children.toArray(children)
  const selectedChild = value !== undefined
    ? childrenArray.find((child) => isValidElement<DropdownItemProps>(child) && child.props.value === value)
    : undefined
  const selectedLabel: ReactNode = (isValidElement<DropdownItemProps>(selectedChild) ? selectedChild.props.children : null) ?? trigger
  const displayLabel: ReactNode = renderValue && value !== undefined ? renderValue(value, selectedLabel) : selectedLabel

  /** Per-item keyboard metadata, rebuilt every render so the key handler below
   *  always closes over the current children. */
  const meta: { id: string; disabled: boolean; select: () => void }[] = []
  const items = Children.map(children, (child, i) => {
    if (!isValidElement<DropdownItemProps>(child)) return child
    const id = `${uid}-item-${i}`
    meta.push({
      id,
      disabled: !!child.props.disabled,
      // Selection goes straight through the props rather than the injected
      // onSelect below, so a keyboard select never fires onValueChange twice.
      select: () => {
        if (value !== undefined && child.props.value !== undefined) {
          onValueChange?.(child.props.value)
        }
        child.props.onSelect?.()
      },
    })
    const shared = { id, highlighted: i === highlight }
    if (value !== undefined) {
      return cloneElement(child, {
        ...shared,
        selectMode: true,
        active: child.props.value === value,
        onSelect: () => {
          if (child.props.value !== undefined) onValueChange?.(child.props.value)
          child.props.onSelect?.()
        },
        ...hoverIntent(() => setHighlight(i)),
      })
    }
    return cloneElement(child, { ...shared, ...hoverIntent(() => setHighlight(i)) })
  })

  const sheetTitle = title ?? ariaLabel ?? (typeof trigger === 'string' ? trigger : 'Choose')
  const navigable = meta.map((m, i) => (m.disabled ? -1 : i)).filter((i) => i >= 0)
  /** Where the keyboard starts: the selected option if there is one. */
  const initialIndex = () => {
    const selected = childrenArray.findIndex(
      (child) => isValidElement<DropdownItemProps>(child) && child.props.value === value,
    )
    if (selected >= 0 && !meta[selected]?.disabled) return selected
    return navigable[0] ?? -1
  }
  const step = (from: number, delta: number) => {
    const at = navigable.indexOf(from)
    if (at < 0) return navigable[0] ?? -1
    // Clamped, not wrapping: arrowing past the end is nearly always a
    // mis-press, and silently jumping to the other end hides it.
    const next = Math.min(Math.max(at + delta, 0), navigable.length - 1)
    return navigable[next] ?? from
  }

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return

    if (e.key === 'Escape') {
      if (!open) return // No menu of ours to close: let an outer layer have it.
      e.preventDefault()
      // Keeps an enclosing modal (which listens on document) from closing too.
      e.stopPropagation()
      setOpen(false)
      return
    }

    if (e.key === 'Tab') {
      if (open) setOpen(false)
      return // Never preventDefault: focus must keep moving.
    }

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) {
        setOpen(true)
        reposition()
        setHighlight(initialIndex())
        return
      }
      setHighlight((h) => (h < 0 ? initialIndex() : step(h, e.key === 'ArrowDown' ? 1 : -1)))
      return
    }

    if (open && (e.key === 'Home' || e.key === 'End')) {
      e.preventDefault()
      setHighlight(e.key === 'Home' ? navigable[0] ?? -1 : navigable[navigable.length - 1] ?? -1)
      return
    }

    if (e.key === 'Enter' || e.key === ' ') {
      // preventDefault suppresses the click the browser would synthesise for a
      // focused button, which would otherwise re-toggle what we just set.
      e.preventDefault()
      if (!open) {
        setOpen(true)
        reposition()
        setHighlight(initialIndex())
        return
      }
      const target = meta[highlight]
      const row = target && !target.disabled ? document.getElementById(target.id) : null
      if (row && isBlinking(row)) return
      if (target && row && shouldBlink(row)) {
        blinkThen(row, () => {
          target.select()
          setOpen(false)
        })
        return
      }
      if (target && !target.disabled) target.select()
      setOpen(false)
    }
  }

  return (
    <DropdownContext.Provider value={{ open, setOpen, triggerRef }}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-invalid={ariaInvalid}
        aria-describedby={ariaDescribedby}
        aria-haspopup={value !== undefined ? 'listbox' : 'menu'}
        aria-expanded={open}
        aria-activedescendant={open && highlight >= 0 ? meta[highlight]?.id : undefined}
        data-popup-open={open || undefined}
        className={bare ? className : cn(
          buttonVariants({ variant: 'secondary', size: 'trigger' }),
          'justify-between',
          !dense && 'pointer-coarse:min-h-9',
          open && 'border-(--color-border-strong)',
          // The trigger draws no border, so an invalid one takes a solid 1px
          // error ring (a 20% ring alone was 1.4:1 on the card).
          'aria-invalid:ring-1 aria-invalid:ring-(--color-error)',
          className,
        )}
        onKeyDown={handleTriggerKeyDown}
        onClick={() => {
          const next = !open
          setOpen(next)
          reposition()
          // Seed the active option so arrow keys work after a mouse open.
          if (next) setHighlight(initialIndex())
        }}
      >
        <span className={cn('flex min-w-0 flex-1 items-center gap-2 truncate', bare && 'justify-center')}>{displayLabel}</span>
        <ChevronDown
          size={12}
          className={cn('size-3', 'shrink-0 text-(--color-text-muted) transition-transform duration-(--motion-fast)', open && 'rotate-180')}
          aria-hidden="true"
        />
      </button>

      {phone ? (
        <BottomSheet open={open} onClose={() => setOpen(false)} label={sheetTitle} title={sheetTitle}>
          <div className="flex flex-col px-2 pb-2">
            <div>
              <div
                role={value !== undefined ? 'listbox' : 'menu'}
                aria-label={sheetTitle}
                data-slot="dropdown-sheet"
                className="flex flex-col p-1 pt-0 [&>[role]]:min-h-(--phone-row) [&>[role]]:text-sm"
              >
                {items}
              </div>
            </div>
          </div>
        </BottomSheet>
      ) : panelMounted && createPortal(
        <div
          ref={panelRef}
          role={value !== undefined ? 'listbox' : 'menu'}
          data-slot="dropdown-panel"
          className={cn(
            // The menu layer (ui/menu/context-menu MENU_LAYER_CLASS): above notices.
            'fixed z-70 flex flex-col gap-0.5 overflow-y-auto overflow-x-hidden min-w-(--dropdown-anchor-width) overscroll-contain outline-none',
            MENU_PANEL_CLASS,
            // Grow out of the corner at the trigger (usePresenceMotion: in at
            // ``base`` on ``ease-out``, out at ``fast``, interruptible).
            pos.flipsUp
              ? (align === 'end' ? 'origin-bottom-right' : 'origin-bottom-left')
              : (align === 'end' ? 'origin-top-right' : 'origin-top-left'),
            panelClassName,
          )}
          style={{
            top: pos.top,
            left: pos.left,
            maxHeight: pos.maxHeight,
            '--dropdown-anchor-width': `${pos.width}px`,
          } as React.CSSProperties}
        >
          <KeyLayerScope layer={layer}>{items}</KeyLayerScope>
        </div>,
        document.body,
      )}
    </DropdownContext.Provider>
  )
}

export { Dropdown, DropdownItem }
