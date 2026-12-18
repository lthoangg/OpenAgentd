/**
 * Settings → Appearance: the theme for light and the theme for dark, from
 * the user's theme files and plugins, and the theme's gradient wash (off
 * until turned on). The Light / Dark / System setting above picks which
 * set shows; a theme cannot force one. Kept on this device, like the mode.
 * Each picker opens a list with a filter field: type part of a theme's name
 * or source, then arrows and Enter, or a click, choose it.
 */
import { useId, useState, type KeyboardEvent } from 'react'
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
  const needle = query.trim().toLowerCase()
  const shown = needle
    ? options.filter((o) => o.name.toLowerCase().includes(needle) || o.source.toLowerCase().includes(needle) || o.id.toLowerCase().includes(needle))
    : options
  const optionId = (index: number) => `${listId}-${index}`

  const choose = (index: number) => {
    const option = shown[index]
    if (!option) return
    setOpen(false)
    onChange(option.id)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const last = shown.length - 1
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActive((i) => Math.min(i + 1, last))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((i) => Math.max(i - 1, 0))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      choose(active)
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
        aria-haspopup="listbox"
        aria-label={label}
        className={cn(buttonVariants({ variant: 'secondary', size: 'trigger' }), 'justify-between pointer-coarse:min-h-9')}
      >
        <span className="min-w-0 flex-1 truncate text-left">{valueName}</span>
        <ChevronDown size={12} aria-hidden="true" className={cn('shrink-0 text-(--color-text-muted) transition-transform duration-(--motion-fast)', open && 'rotate-180')} />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(18rem,calc(100vw-1rem))] gap-0 p-1">
        <div className="border-b border-(--color-border-subtle) px-2 pb-1.5 pt-1">
          <input
            autoFocus={hasFinePointer()}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setActive(0)
            }}
            onKeyDown={onKeyDown}
            placeholder="Search themes…"
            aria-label={`Search ${label.toLowerCase()}s`}
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={shown.length > 0 ? optionId(Math.min(active, shown.length - 1)) : undefined}
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            className="h-7 w-full bg-transparent text-xs text-(--color-text) outline-none placeholder:text-(--color-text-muted) pointer-coarse:h-9 phone:h-(--phone-control)"
          />
        </div>
        <div id={listId} role="listbox" aria-label={label} className="max-h-72 scroll-y pt-1">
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
                data-highlighted={index === active ? '' : undefined}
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
  const hasWash = Boolean(choice.light?.wash || choice.dark?.wash)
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
  return (
    <>
      {picker('light', 'Light theme')}
      {picker('dark', 'Dark theme')}
      {hasWash && (
        <PanelRow label="Gradient wash" description="A soft, still gradient from the theme behind the app.">
          <Switch aria-label="Gradient wash" checked={choice.wash} onCheckedChange={(on) => update({ ...choice, wash: on })} />
        </PanelRow>
      )}
    </>
  )
}
