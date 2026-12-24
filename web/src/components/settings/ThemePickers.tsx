/**
 * Settings → Appearance: the theme for light and the theme for dark, from
 * the user's theme files and plugins (any theme gradient wash applies
 * automatically with the chosen theme). The Light / Dark / System setting above
 * picks which set shows; a theme cannot force one. Kept on this device, like the mode.
 * Each picker opens a list with a filter field: type part of a theme's name
 * or source, then arrows and Enter, or a click, choose it.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { PanelRow } from '@/components/ui/panel-row'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { buttonVariants } from '@/components/ui/button'
import { MENU_ITEM_CLASS } from '@/components/ui/menu/menu-styles'
import { Switch } from '@/components/ui/switch'
import { readCustomTheme, setCustomTheme, type CustomThemeChoice } from '@/lib/custom-theme'
import { useThemesQuery } from '@/queries/useThemesQuery'
import { themeSet, themesFor, type ThemeMode } from '@/components/theme/theme-sets'
import { hasFinePointer } from '@/lib/pointer'
import { isImeComposing } from '@/lib/keyboard/chord'
import { hoverIntent } from '@/hooks/use-hover-intent'
import { cn } from '@/lib/utils'

const PAPER = 'paper'

interface ThemeOption {
  id: string
  name: string
  source: string
}

/** Only the active row is lit, whether the keys or the pointer put it there. */
const ROW_CLASS = cn(MENU_ITEM_CLASS, 'oa-menu-item-keyed gap-2 text-(--color-text-2)')

function revealOption(id: string) {
  document.getElementById(id)?.scrollIntoView?.({ block: 'nearest' })
}

function ThemeSelect({ label, value, valueName, options, onChange }: {
  label: string
  value: string
  /** The chosen theme's name, which a server without it no longer lists. */
  valueName: string
  options: readonly ThemeOption[]
  onChange: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const listId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const focusSearch = useRef(false)
  const needle = query.trim().toLowerCase()
  const shown = needle
    ? options.filter((o) => o.name.toLowerCase().includes(needle) || o.source.toLowerCase().includes(needle) || o.id.toLowerCase().includes(needle))
    : options
  const optionId = (index: number) => `${listId}-${index}`
  const highlighted = Math.min(active, shown.length - 1)

  useEffect(() => {
    if (!open) return
    // PopoverContent is hidden until positioned; WebKit drops focus before that.
    const frame = requestAnimationFrame(() => {
      if (focusSearch.current) searchRef.current?.focus({ preventScroll: true })
      const activeId = searchRef.current?.getAttribute('aria-activedescendant')
      if (activeId) revealOption(activeId)
    })
    return () => cancelAnimationFrame(frame)
  }, [open])

  const choose = (index: number) => {
    const option = shown[index]
    if (!option) return
    setOpen(false)
    onChange(option.id)
  }
  const closeOnTab = (event: KeyboardEvent) => {
    // The list is portalled outside Settings. Don't tab from its DOM position.
    event.preventDefault()
    triggerRef.current?.focus({ preventScroll: true })
    setOpen(false)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(event.nativeEvent)) return
    if (event.key === 'Tab') {
      closeOnTab(event)
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!shown.length) return
      const next = Math.max(0, Math.min(highlighted + (event.key === 'ArrowDown' ? 1 : -1), shown.length - 1))
      setActive(next)
      revealOption(optionId(next))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      choose(highlighted)
    } else if (event.key === 'Escape') {
      // Close the list only, not a dialog around it.
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    }
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          setQuery('')
          setActive(Math.max(0, options.findIndex((o) => o.id === value)))
        }
      }}
    >
      <PopoverTrigger
        ref={triggerRef}
        aria-haspopup="listbox"
        aria-label={label}
        onClickCapture={(event) => { focusSearch.current = event.detail === 0 || hasFinePointer() }}
        onKeyDown={(event) => {
          if (open && event.key === 'Tab' && !isImeComposing(event.nativeEvent)) closeOnTab(event)
        }}
        className={cn(buttonVariants({ variant: 'secondary', size: 'trigger' }), 'justify-between pointer-coarse:min-h-9')}
      >
        <span className="min-w-0 flex-1 truncate text-left">{valueName}</span>
        <ChevronDown size={12} aria-hidden="true" className={cn('shrink-0 text-(--color-text-muted) transition-transform duration-(--motion-fast)', open && 'rotate-180')} />
      </PopoverTrigger>
      <PopoverContent sheet={label} align="end" className="w-[min(18rem,calc(100vw-1rem))] gap-0 p-1">
        <div className="border-b border-(--color-border-subtle) px-2 pb-1.5 pt-1">
          <input
            ref={searchRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setActive(0)
              if (listRef.current) listRef.current.scrollTop = 0
            }}
            onKeyDown={onKeyDown}
            placeholder="Search themes…"
            aria-label={`Search ${label.toLowerCase()}s`}
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={highlighted >= 0 ? optionId(highlighted) : undefined}
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            className="h-7 w-full bg-transparent text-xs text-(--color-text) placeholder:text-(--color-text-muted) pointer-coarse:h-9 phone:h-(--phone-control)"
          />
        </div>
        <div ref={listRef} id={listId} role="listbox" aria-label={label} className="max-h-72 scroll-y pt-1">
          {shown.length === 0 && <p className="px-2 py-1.5 text-xs text-(--color-text-muted)">No theme matches</p>}
          {shown.map((option, index) => {
            const selected = option.id === value
            return (
              <div
                key={option.id}
                id={optionId(index)}
                role="option"
                aria-selected={selected}
                aria-label={`${option.name} · ${option.source}`}
                {...hoverIntent(() => setActive(index))}
                onClick={() => choose(index)}
                data-highlighted={index === highlighted ? '' : undefined}
                className={cn(ROW_CLASS, selected && 'text-(--color-text)')}
              >
                <span className="min-w-0 flex-1 truncate">{option.name}</span>
                <span className="shrink-0 text-(--color-text-muted)">{option.source}</span>
                {selected && <Check size={13} aria-hidden="true" className="shrink-0" />}
              </div>
            )
          })}
        </div>
      </PopoverContent>
    </Popover>
  )
}

export function ThemePickers() {
  const { themes, supported } = useThemesQuery()
  const [choice, setChoice] = useState<CustomThemeChoice>(readCustomTheme)
  // A server without themes still shows a kept choice, so Paper stays one pick away.
  if (!supported && !choice.light && !choice.dark) return null
  const update = (next: CustomThemeChoice) => {
    setChoice(next)
    setCustomTheme(next)
  }
  const pick = (mode: ThemeMode) => (id: string) => {
    const entry = themes.find((t) => t.id === id)
    update({ ...choice, [mode]: id === PAPER || !entry ? null : themeSet(entry, mode) })
  }
  const picker = (mode: ThemeMode, label: string) => {
    const options: ThemeOption[] = [
      { id: PAPER, name: 'Paper', source: 'built in' },
      ...themesFor(themes, mode).map((t) => ({ id: t.id, name: t.name ?? t.id, source: t.source })),
    ]
    const current = choice[mode]
    return (
      <PanelRow label={label} description={`Used when the mode is ${mode}.`}>
        <ThemeSelect label={label} value={current?.id ?? PAPER} valueName={current?.name ?? 'Paper'} options={options} onChange={pick(mode)} />
      </PanelRow>
    )
  }
  const hasWash = Boolean(choice.light?.wash || choice.dark?.wash)
  const themeDrifts = Boolean(choice.light?.wash?.drift === true || choice.dark?.wash?.drift === true)
  const driftOn = typeof choice.drift === 'boolean' ? choice.drift : themeDrifts
  const driftSpeedPct = Math.round((choice.driftSpeed ?? 1) * 100)
  return (
    <>
      {picker('light', 'Light theme')}
      {picker('dark', 'Dark theme')}
      {hasWash && (
        <PanelRow label="Breathing wash" description="Gently drift the gradient wash over time. Off under reduced motion.">
          <Switch
            aria-label="Breathing wash"
            checked={driftOn}
            onCheckedChange={(on) => update({ ...choice, drift: on })}
          />
        </PanelRow>
      )}
      {hasWash && driftOn && (
        <PanelRow label="Drift speed" description="Control how fast the gradient wash drifts (25% to 300%).">
          <div className="flex items-center gap-2.5">
            <input
              type="range"
              aria-label="Drift speed"
              aria-valuetext={`${driftSpeedPct}%`}
              min={25}
              max={300}
              step={5}
              value={driftSpeedPct}
              onChange={(event) => update({ ...choice, driftSpeed: Number(event.target.value) / 100 })}
              className="h-1.5 w-28 cursor-pointer accent-(--color-accent) pointer-coarse:h-9 sm:w-32"
            />
            <span className="w-10 text-right font-mono text-xs tabular-nums text-(--color-text-muted)">
              {driftSpeedPct}%
            </span>
          </div>
        </PanelRow>
      )}
    </>
  )
}
