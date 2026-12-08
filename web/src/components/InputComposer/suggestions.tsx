import { useRef, useState, useEffect, useCallback, type CSSProperties, type MutableRefObject } from 'react'
import type { SlashCommand } from './commands'
import type { SuggestionMenu, SuggestionRow } from './suggestionEngine'
import { useIsMobile } from '@/hooks/use-mobile'
import { useIsPhone } from '@/hooks/use-is-phone'
import { usePlatform } from '@/hooks/use-platform'
import { APP_SHORTCUTS, shortcutLabel } from '@/lib/app-shortcuts'
import { MENU_PANEL_CLASS } from '@/components/ui/menu-styles'
import { KeyHints, MenuShortcut } from '@/components/ui/kbd'

/**
 * Render half of the InputComposer suggestion system. The engine
 * (`suggestionEngine.ts`) decides *which* menu is open and what it
 * contains; this component owns positioning (fixed on mobile so the menu
 * escapes `overflow: hidden` ancestors, absolute on desktop) and paints the
 * single open listbox.
 */
export function InputComposerSuggestions({
  menu,
  activeIndex,
  optionRefs,
  onSelect,
  suggestionsBelow,
}: {
  menu: SuggestionMenu | null
  activeIndex: number
  optionRefs: MutableRefObject<(HTMLButtonElement | null)[]>
  onSelect: (row: SuggestionRow) => void
  suggestionsBelow: boolean
}) {
  const isMobile = useIsMobile()
  const isPhone = useIsPhone()
  const { os } = usePlatform()
  const containerRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const lastDesktopDirectionRef = useRef<boolean | null>(null)
  const menuOpen = menu !== null
  const [position, setPosition] = useState<{
    top: number | undefined
    bottom: number | undefined
    left: number
    right: number
    maxHeight: number
    width: number | undefined
    showBelow: boolean
  }>({
    top: undefined,
    bottom: undefined,
    left: 0,
    right: 0,
    maxHeight: 256,
    width: undefined,
    showBelow: false,
  })

  // Scroll arrives for every scroller on the page (capture phase), including
  // the transcript while it streams and this menu's own list, so keep the
  // state when nothing moved instead of re-rendering per event.
  const setPositionIfChanged = useCallback((next: typeof position) => {
    setPosition((prev) =>
      prev.top === next.top &&
      prev.bottom === next.bottom &&
      prev.left === next.left &&
      prev.right === next.right &&
      prev.maxHeight === next.maxHeight &&
      prev.width === next.width &&
      prev.showBelow === next.showBelow
        ? prev
        : next,
    )
  }, [])

  const updatePosition = useCallback(() => {
    const parentEl = containerRef.current?.parentElement
    if (!parentEl) return

    const rect = parentEl.getBoundingClientRect()

    if (isMobile) {
      const spaceAbove = rect.top
      // Use visualViewport height when available so the computation reflects the
      // actual visible region on mobile (where the soft keyboard shrinks the
      // visible area without changing window.innerHeight).
      const viewportHeight = window.visualViewport?.height ?? window.innerHeight
      const viewportWidth = window.visualViewport?.width ?? window.innerWidth
      const spaceBelow = viewportHeight - rect.bottom

      // Threshold (in pixels) below which we prefer to render the menu downwards
      // if there is more space below than above.
      const threshold = 280
      const showBelow = spaceAbove < threshold && spaceBelow > spaceAbove
      const availableSpace = showBelow ? spaceBelow : spaceAbove
      // 12px padding from the screen edge
      const maxHeight = Math.max(80, Math.min(256, availableSpace - 12))

      const menuHeight = Math.min(menuRef.current?.scrollHeight ?? maxHeight, maxHeight)
      const canFlip = !showBelow && spaceBelow > spaceAbove && spaceBelow >= menuHeight + 12
      const resolvedShowBelow = showBelow || canFlip
      const resolvedAvailableSpace = resolvedShowBelow ? spaceBelow : spaceAbove
      const resolvedMaxHeight = Math.max(80, Math.min(256, resolvedAvailableSpace - 12))

      // Use fixed positioning so the menu escapes any overflow:hidden ancestor
      // (e.g. the <main> column which clips overflow on mobile). Coordinates are
      // in the visual-viewport frame (i.e. what fixed-position elements use).
      const GAP = 4 // px gap between menu edge and input bar
      setPositionIfChanged({
        top: resolvedShowBelow ? rect.bottom + GAP : undefined,
        bottom: resolvedShowBelow ? undefined : viewportHeight - rect.top + GAP,
        left: rect.left,
        right: viewportWidth - rect.right,
        maxHeight: resolvedMaxHeight,
        width: undefined,
        showBelow: resolvedShowBelow,
      })
      lastDesktopDirectionRef.current = null
      return
    }

    const spaceAbove = rect.top
    const spaceBelow = window.innerHeight - rect.bottom
    const desiredHeight = Math.min(menuRef.current?.scrollHeight ?? 256, 256)
    const fitsBelow = spaceBelow >= desiredHeight + 12
    const fitsAbove = spaceAbove >= desiredHeight + 12
    const previous = lastDesktopDirectionRef.current
    let showBelow = fitsBelow
      ? (!fitsAbove || suggestionsBelow || spaceBelow >= spaceAbove)
      : !fitsAbove

    if (previous !== null && fitsAbove && fitsBelow) {
      const HYSTERESIS = 24
      if (previous) {
        showBelow = !(spaceAbove > spaceBelow + HYSTERESIS)
      } else {
        showBelow = spaceBelow >= spaceAbove - HYSTERESIS
      }
    }

    const availableSpace = showBelow ? spaceBelow : spaceAbove
    const maxHeight = Math.max(80, Math.min(256, availableSpace - 12))
    const GAP = 4

    setPositionIfChanged({
      top: showBelow ? rect.height + GAP : undefined,
      bottom: showBelow ? undefined : rect.height + GAP,
      left: 0,
      right: 0,
      maxHeight,
      width: rect.width,
      showBelow,
    })
    lastDesktopDirectionRef.current = showBelow
  }, [isMobile, suggestionsBelow, setPositionIfChanged])

  useEffect(() => {
    if (!menuOpen) return

    updatePosition()

    // Scroll fires per frame for every scroller on the page; measure (a
    // forced layout) at most once per frame. Resizes are rare and stay
    // immediate so the menu tracks the soft keyboard without lag.
    let frame = 0
    const scheduleUpdate = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        updatePosition()
      })
    }

    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', scheduleUpdate, { capture: true, passive: true })
    // On mobile the soft keyboard fires visualViewport 'resize' without
    // triggering window 'resize', so subscribe separately when available.
    if (isMobile && typeof window.visualViewport?.addEventListener === 'function') {
      window.visualViewport.addEventListener('resize', updatePosition)
    }

    let resizeObserver: ResizeObserver | null = null
    const parentEl = containerRef.current?.parentElement
    if (parentEl && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        updatePosition()
      })
      resizeObserver.observe(parentEl)
      if (menuRef.current) resizeObserver.observe(menuRef.current)
    }

    return () => {
      if (frame) cancelAnimationFrame(frame)
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', scheduleUpdate, { capture: true })
      if (isMobile && typeof window.visualViewport?.removeEventListener === 'function') {
        window.visualViewport.removeEventListener('resize', updatePosition)
      }
      resizeObserver?.disconnect()
    }
  }, [menuOpen, updatePosition, isMobile])

  if (!menu) return null

  const slashDisplayParts = (cmd: SlashCommand) => {
    const displayName = cmd.displayName ?? cmd.id
    const colon = displayName.indexOf(':')
    return {
      prefix: colon === -1 ? '' : displayName.slice(0, colon + 1),
      suffix: colon === -1 ? displayName : displayName.slice(colon + 1),
    }
  }

  const menuStyle: CSSProperties = isMobile
    ? {
        position: 'fixed',
        top: position.top,
        bottom: position.bottom,
        left: position.left,
        right: position.right,
        maxHeight: position.maxHeight,
        zIndex: 50,
      }
    : {
        position: 'absolute',
        top: position.top,
        bottom: position.bottom,
        left: position.left,
        right: position.right,
        maxHeight: position.maxHeight,
        width: position.width,
        zIndex: 50,
      }

  const menuAriaLabel =
    menu.kind === 'slash' ? 'Slash commands' : menu.kind === 'action' ? `${menu.skill} actions` : menu.kind === 'snippet' ? 'Snippets' : 'Reference workspace file'

  // A phone: 44pt rows in body size, a name over a two-line description (mockup J3).
  const optionClass = (active: boolean) =>
    `flex w-full items-center rounded-control px-2 text-left transition-colors ${isPhone ? 'min-h-11 py-2 text-sm' : 'py-1.5 text-xs'} ${
      active ? 'bg-(--bg-key) text-(--color-text)' : 'text-(--color-text-muted) hover:bg-(--color-fill-hover) hover:text-(--color-text-2)'
    }`

  const categoryBadge = (category?: string) =>
    category ? (
      <span className="shrink-0 rounded-full bg-(--bg-key) px-1.5 py-0.5 font-mono text-xs md:text-meta text-(--color-text-muted)">
        {category}
      </span>
    ) : null

  return (
    <div ref={containerRef} className="contents">
      <div
        ref={menuRef}
        id={menu.id}
        role="listbox"
        aria-label={menuAriaLabel}
        // DESIGN.md → Motion: grows out of the composer edge it sits on, at
        // ``fast`` so typing ``/`` or ``@`` never waits on it. Closing is
        // instant: a pick or Escape should feel immediate.
        // The rows scroll inside; off a phone the key line sits under them,
        // outside the scroller, so nothing reaches past the rows' edges for
        // a scroll into view to shift them sideways.
        className={`flex flex-col overflow-hidden ${MENU_PANEL_CLASS} animate-in fade-in-0 zoom-in-95 animation-duration-(--motion-fast) ease-(--ease-out) ${
          position.showBelow ? 'origin-top' : 'origin-bottom'
        }`}
        style={menuStyle}
      >
        {/* A scroll bar that takes room (a mouse attached) takes it on both
            sides, so the lit row stays centred in the panel. */}
        <div data-menu-scroll="" className="scroll-y min-h-0 flex-1 overscroll-contain [scrollbar-gutter:stable_both-edges]">
          {(menu.kind === 'slash' || menu.kind === 'action') && menu.rows.map((cmd) => {
            if (cmd.isSeparator) {
              return (
                <div key={cmd.id} className="px-2 pt-2.5 pb-1 text-xs text-(--color-text-muted)">{cmd.label}</div>
              )
            }
            const idx = menu.selectable.findIndex((item) => item.id === cmd.id)
            const active = idx === activeIndex
            const { prefix, suffix } = slashDisplayParts(cmd)
            // An action reads as the word typed after ``/<skill> ``.
            const slash = menu.kind === 'slash' ? '/' : ''
            return (
              <button
                key={cmd.id}
                id={`${menu.id}-option-${idx}`}
                ref={(el) => { if (idx >= 0) optionRefs.current[idx] = el }}
                type="button"
                role="option"
                aria-selected={active}
                onMouseDown={(e) => { e.preventDefault(); onSelect(cmd) }}
                className={`${optionClass(active)} gap-3`}
              >
                {isPhone ? (
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono text-code text-(--color-accent)">
                      {slash}
                      {prefix && <span className="text-(--color-text-muted)">{prefix}</span>}
                      <span>{suffix}</span>
                      {cmd.argumentHint && <span className="text-(--color-text-subtle)"> {cmd.argumentHint}</span>}
                    </span>
                    {cmd.description && <span className="line-clamp-2 text-xs text-(--color-text-2)">{cmd.description}</span>}
                  </span>
                ) : (
                  <>
                    <span className="shrink-0 font-mono text-xs text-(--color-accent)">
                      {slash}
                      {prefix && <span className="text-(--color-text-muted)">{prefix}</span>}
                      <span>{suffix}</span>
                      {cmd.argumentHint && <span className="text-(--color-text-subtle)"> {cmd.argumentHint}</span>}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-(--color-text-2)">
                      {cmd.description}
                    </span>
                    {cmd.shortcut && <MenuShortcut>{shortcutLabel(APP_SHORTCUTS[cmd.shortcut], os)}</MenuShortcut>}
                    {categoryBadge(cmd.category)}
                  </>
                )}
              </button>
            )
          })}
          {menu.kind === 'mention' && menu.rows.map((ref, index) => {
            const active = index === activeIndex
            const isDir = ref.type === 'directory'
            const slash = ref.path.lastIndexOf('/')
            const parent = slash === -1 ? '' : ref.path.slice(0, slash + 1)
            const basename = slash === -1 ? ref.path : ref.path.slice(slash + 1)
            return (
              <button
                key={`${ref.type}:${ref.path}`}
                id={`${menu.id}-option-${index}`}
                ref={(el) => { optionRefs.current[index] = el }}
                type="button"
                role="option"
                aria-selected={active}
                // Read whole, as it is inserted: the row draws the name first.
                aria-label={isPhone ? undefined : `${ref.path}${isDir ? '/' : ''}`}
                onMouseDown={(e) => { e.preventDefault(); onSelect(ref) }}
                // Words only, as Quick Open's file rows and every menu: a folder
                // ends in "/".
                className={`${optionClass(active)} gap-2.5`}
              >
                {isPhone ? (
                  // The name first, its folder under it.
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate font-mono text-code ${ref.ignored ? 'text-(--color-text-muted)' : 'text-(--color-text)'}`}>
                      {basename}{isDir && '/'}
                    </span>
                    {parent && <span className="block truncate font-mono text-meta text-(--color-text-muted)">{parent}</span>}
                  </span>
                ) : (
                  // The name first and whole, its folder after: a long folder
                  // gives way, never the name (mockup 3.5).
                  <span className="flex min-w-0 flex-1 items-baseline gap-2 font-mono text-xs">
                    <span
                      data-mention-name=""
                      className={`max-w-full shrink-0 truncate ${ref.ignored ? 'text-(--color-text-muted)' : 'text-(--color-text)'}`}
                    >
                      {basename}{isDir && '/'}
                    </span>
                    {parent && <span data-mention-folder="" className="min-w-0 truncate text-(--color-text-muted)">{parent}</span>}
                  </span>
                )}
              </button>
            )
          })}
          {menu.kind === 'snippet' && menu.rows.map((cmd, index) => {
            const active = index === activeIndex
            return (
              <button
                key={cmd.id}
                id={`${menu.id}-option-${index}`}
                ref={(el) => { optionRefs.current[index] = el }}
                type="button"
                role="option"
                aria-selected={active}
                onMouseDown={(e) => { e.preventDefault(); onSelect(cmd) }}
                className={`${optionClass(active)} gap-3`}
              >
                <span className="shrink-0 font-mono text-xs text-(--color-accent)">#{cmd.label}</span>
                <span className="min-w-0 flex-1 truncate text-(--color-text-2)">{cmd.description}</span>
                {categoryBadge(cmd.category)}
              </button>
            )
          })}
        </div>
        {!isPhone && (
          // The keys that drive the menu; hidden from assistive tech, which
          // announces a listbox's keys itself.
          <div
            aria-hidden="true"
            data-menu-keys=""
            className="-mx-1 -mb-1 mt-1 shrink-0 border-t border-(--color-border-subtle) px-3 py-1.5 pointer-coarse:hidden"
          >
            <KeyHints
              hints={[
                { keys: ['↑↓'], label: 'navigate' },
                { keys: ['↵'], label: menu.kind === 'slash' ? 'run' : menu.kind === 'action' ? 'fill in' : 'insert' },
                { keys: ['Esc'], label: 'close' },
              ]}
            />
          </div>
        )}
      </div>
    </div>
  )
}
