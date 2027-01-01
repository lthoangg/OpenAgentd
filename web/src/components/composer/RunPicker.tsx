/**
 * RunPicker — the run chip's model menu: a search over the models, grouped
 * under their provider. The thinking level and the account have menus of
 * their own (RunThinkingMenu, RunAccountMenu) beside it on the chip.
 *
 * A click or Enter picks the model and closes. Tab, or → with the caret at
 * the end of the search (← at its start, Shift+Tab), picks the highlighted
 * model and moves to the next menu (``onStep``), so ``⌘. opus → 5`` sets a
 * model and its level. A pick keeps the level when the new model offers it
 * and stores the agent's own model and level as no override. A refused save
 * puts the previous choice back and says so (setSessionRunSettings).
 *
 * A search matches loosely and ranks the closest model first (fuzzysort, as
 * the palette and Settings' model field do), in one list. Models sit under
 * their provider's display name ("Claude", not `anthropic`) and a row is just
 * the model. Where no heading names the provider (ranked results) its name
 * trails the row. A search still matches the whole ``provider:model`` id, so
 * ``openai:`` lists that provider's models.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import fuzzysort from 'fuzzysort'
import { Check, Search } from 'lucide-react'

import { Kbd, KeyHints, type KeyHint } from '@/components/ui/kbd'
import { MENU_GROUP_CLASS, MENU_GROUP_HEADING_CLASS, MENU_ITEM_CLASS } from '@/components/ui/menu/menu-styles'
import { MODEL_LINE_CLASS, ModelPart } from '@/components/ui/model-name'
import { hoverIntent } from '@/hooks/use-hover-intent'
import { useProvidersQuery } from '@/queries/useProvidersQuery'
import { selectionHapticFeedback } from '@/lib/haptics'
import { splitModelId } from '@/lib/run-settings'
import { pickableThinkingLevels } from '@/lib/thinking-levels'
import { cn } from '@/lib/utils'
import { useAgentStore } from '@/stores/useAgentStore'
import { runMenuStep } from './run-menus'
import type { RunSettings } from './useRunSettings'
import { isImeComposing } from '@/lib/keyboard/chord'

const MAX_LISTED = 60

interface ModelRow {
  id: string
  /** The heading the row sits under (a provider id); ``null`` in ranked search results. */
  group: string | null
}

/** Consecutive rows under one heading, with the index of the first: a provider's models, or a run of ranked results (``group`` null). */
function groupRuns(rows: ModelRow[]): { group: string | null; start: number; items: ModelRow[] }[] {
  const runs: { group: string | null; start: number; items: ModelRow[] }[] = []
  rows.forEach((row, index) => {
    const last = runs.at(-1)
    if (last && last.group === row.group) last.items.push(row)
    else runs.push({ group: row.group, start: index, items: [row] })
  })
  return runs
}

function rowsFor(settings: RunSettings, query: string): ModelRow[] {
  const ids = settings.models.map((m) => m.id)
  // A saved model the registry no longer lists still shows, so the list
  // never misreports what is running.
  if (settings.model && !ids.includes(settings.model)) ids.unshift(settings.model)
  const q = query.trim()
  if (q) {
    // Ranked, so headings would repeat; each row names its provider instead.
    return fuzzysort
      .go(q, ids, { threshold: 0.2, limit: MAX_LISTED })
      .map((result) => ({ id: result.target, group: null }))
  }
  // Grouped by provider only: no Recent group on top (user request).
  return ids.map((id) => ({ id, group: splitModelId(id).provider || 'Models' }))
}

/** What every run menu takes from the chip. */
export interface RunMenuProps {
  settings: RunSettings
  /** Closes the menu: after a pick on desktop, never after one on touch. */
  onDone: () => void
  /** Moves to the next (1) or previous (-1) run menu. */
  onStep: (dir: 1 | -1) => void
  /** Phone sheet: taller rows, no key hints, nothing focused on open, a pick leaves it open. */
  touch?: boolean
}

export function RunPicker({ settings, onDone, onStep, touch = false }: RunMenuProps) {
  const setRun = useAgentStore((s) => s.setSessionRunSettings)
  const [query, setQuery] = useState('')
  const rows = useMemo(() => rowsFor(settings, query), [settings, query])
  // A provider's display name, from the providers list (its id until that loads).
  const providers = useProvidersQuery().data?.providers
  const providerLabel = (id: string) => providers?.find((p) => p.id === id)?.label ?? id

  // The checked model: the one picked here, until the session says otherwise
  // (a refused save puts the session's back).
  const [picked, setPicked] = useState<string | null>(null)
  const checked = picked ?? settings.model

  // The list opens on the model that runs, as a native pop-up menu opens on
  // its checked item; a search, or the user moving, takes over from there. The
  // highlight follows a model, not a position, so a list that changes (the
  // registry arriving) keeps it on the same row.
  const runningRow = query === '' ? Math.max(0, rows.findIndex((row) => row.id === checked)) : 0
  const [movedTo, setMovedTo] = useState<string | null>(null)
  const movedRow = movedTo === null ? -1 : rows.findIndex((row) => row.id === movedTo)
  const active = movedRow >= 0 ? movedRow : runningRow
  const setActive = (index: number | null) => setMovedTo(index === null ? null : rows[index]?.id ?? null)
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  // The menu opens upward from the chip: while a search narrows the list
  // it keeps the height it had, so the search field stays where the typing is.
  const [searchHeight, setSearchHeight] = useState<number | null>(null)
  const changeQuery = (value: string) => {
    if (value === '') setSearchHeight(null)
    else if (query === '') setSearchHeight(listRef.current?.getBoundingClientRect().height ?? null)
    setQuery(value)
    // A new search starts on its best match (an empty one on the running
    // model). Not ``setActive(0)``: that names the first row of the list
    // before this key, and would hold the highlight on it.
    setActive(null)
  }

  /** The level ``id`` keeps if picked now (``null``: none). */
  const keptLevelFor = (id: string): string | null => {
    const current = settings.thinkingLevel
    if (!current) return null
    // While the list is the placeholder its rows carry no levels, so the
    // level stays as it is rather than being dropped.
    const levels = pickableThinkingLevels(settings.models.find((m) => m.id === id), !settings.modelsLoading)
    if (!settings.modelsLoading && !levels.includes(current)) return null
    // Back on the agent's model its own level applies again: pinning the same
    // value would only mark the session as changed.
    if (id === settings.agentModel && current === settings.agentThinkingLevel) return null
    return current
  }

  /** Saves ``id`` as the session's model, with the level it keeps. */
  const pickModel = (id: string) => {
    selectionHapticFeedback()
    const sameProvider = splitModelId(id).provider === splitModelId(checked ?? '').provider
    setPicked(id)
    void setRun({
      model: id === settings.agentModel ? null : id,
      thinkingLevel: keptLevelFor(id),
      // An account belongs to one provider; another provider starts on its own next account.
      ...(sameProvider ? {} : { credentialId: null }),
    }).then((ok) => {
      if (ok === false) setPicked((now) => (now === id ? null : now))
    })
  }

  /** Picks the highlighted model when it is not the checked one. */
  const pickHighlighted = () => {
    const row = rows[active]
    if (row && row.id !== checked) pickModel(row.id)
  }

  // On open the checked model scrolls into view and the keys go to the
  // search. Touch focuses nothing: the search would raise the keyboard.
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      listRef.current?.querySelector<HTMLElement>('[data-highlighted]')?.scrollIntoView?.({ block: 'nearest' })
      if (!touch) searchRef.current?.focus()
    })
    return () => cancelAnimationFrame(id)
    // Once, on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const step = (dir: 1 | -1) => {
    pickHighlighted()
    onStep(dir)
  }

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.altKey || event.metaKey || event.ctrlKey || isImeComposing(event.nativeEvent)) return
    if (event.key === 'Tab') {
      event.preventDefault()
      step(event.shiftKey ? -1 : 1)
      return
    }
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      // The arrows move the caret until it reaches the end they point at.
      const input = event.currentTarget
      const right = event.key === 'ArrowRight'
      const start = input.selectionStart ?? 0
      const end = input.selectionEnd ?? input.value.length
      if (start !== end || (right ? end < input.value.length : start > 0)) return
      event.preventDefault()
      step(right ? 1 : -1)
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const count = rows.length
      if (count === 0) return
      const next = (active + (event.key === 'ArrowDown' ? 1 : -1) + count) % count
      setActive(next)
      listRef.current?.querySelector(`[data-row="${next}"]`)?.scrollIntoView({ block: 'nearest' })
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (!rows[active]) return
      pickHighlighted()
      if (!touch) onDone()
    }
  }

  // Keyed, as the palette: only the row the keys (or a real pointer move)
  // mark lights, so a pointer parked over the list never lights a second.
  const rowClass = cn(MENU_ITEM_CLASS, 'oa-menu-item-keyed', touch ? 'min-h-(--phone-control) text-sm' : 'min-h-8')

  // The foot names the menu → leads to.
  const next = runMenuStep(settings, 'model', 1)
  const footKeys: KeyHint[] = [
    { keys: ['↵'], label: 'pick' },
    ...(next !== 'model' ? [{ keys: ['→'], label: next }] : []),
    { keys: ['Esc'], label: 'close' },
  ]

  return (
    <div className="flex min-h-0 flex-col" data-run-picker="" data-run-menu="model">
      {/* Borderless, over a hairline, like the palette and the other pickers.
          In the phone sheet it stays on top while the list scrolls under it. */}
      <div className={cn('flex items-center gap-1.5 border-b border-(--color-border-subtle) px-2 pb-1.5', touch && 'sticky top-0 z-10 bg-(--bg-page)')}>
        <Search size={16} aria-hidden="true" className="shrink-0 text-(--color-text-muted)" />
        <input
          ref={searchRef}
          type="search"
          value={query}
          onChange={(e) => changeQuery(e.target.value)}
          onKeyDown={onSearchKeyDown}
          placeholder="Search models…"
          aria-label="Search models"
          aria-controls="run-picker-models"
          aria-activedescendant={rows[active] ? `run-picker-model-${active}` : undefined}
          autoComplete="off"
          spellCheck={false}
          className={cn(
            'min-w-0 flex-1 bg-transparent text-(--color-text) placeholder-(--color-text-muted) outline-none',
            // A touch row's height; the app's maximum-scale=1 keeps iOS
            // from zooming on focus at the phone's 15px (a browser's fields
            // take 16px in index.css). A tablet's popover
            // takes the 36px touch size.
            touch ? 'h-(--phone-control) text-sm' : 'h-8 text-sm pointer-coarse:h-9',
          )}
        />
        {/* The list's keys, where they act. */}
        {!touch && <span data-run-picker-search-hint="" aria-hidden="true" className="flex shrink-0 gap-1 select-none"><Kbd>↑↓</Kbd><Kbd>↵</Kbd></span>}
      </div>

      <div
        ref={listRef}
        id="run-picker-models"
        role="listbox"
        aria-label="Models"
        aria-busy={settings.modelsLoading || undefined}
        // No side padding: the rows line up with the search. No scroll bar
        // either, so the rows keep the full width however long the list
        // is; wheel, trackpad and the arrow keys scroll it. In the sheet the
        // list scrolls with the sheet.
        className={cn('py-1', !touch && 'scrollbar-none max-h-72 overflow-x-hidden overflow-y-auto overscroll-contain')}
        style={searchHeight ? { minHeight: searchHeight } : undefined}
      >
        {settings.modelsLoading && rows.length === 0 ? (
          <p className="px-2 py-3 text-xs text-(--color-text-muted)" role="status">Loading models…</p>
        ) : rows.length === 0 ? (
          <p className="px-2 py-3 text-xs text-(--color-text-muted)">No model matches "{query}".</p>
        ) : groupRuns(rows).map(({ group, start, items }) => {
          const options = items.map((row, offset) => {
            const index = start + offset
            const { provider, model } = splitModelId(row.id)
            const selected = row.id === checked
            // Under a provider's heading the row is just the model; elsewhere
            // (ranked search results) the provider's name trails it.
            const nameProvider = provider !== '' && row.group === null
            return (
              <button
                key={`${row.group}:${row.id}`}
                type="button"
                role="option"
                id={`run-picker-model-${index}`}
                data-row={index}
                aria-selected={selected}
                data-highlighted={index === active ? '' : undefined}
                // Only a real move highlights, as in the palette: a list that
                // opens, filters or scrolls under a parked pointer does not.
                {...hoverIntent(() => { if (active !== index) setActive(index) })}
                // Keep focus in the search: WebKit would drop it on the body.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  if (row.id !== checked) pickModel(row.id)
                  if (!touch) onDone()
                }}
                tabIndex={-1}
                className={rowClass}
              >
                <span className={cn('flex flex-1', MODEL_LINE_CLASS)}>
                  <ModelPart model={model} className="text-(--color-text)" />
                </span>
                {nameProvider && <span className="max-w-[8rem] shrink-0 truncate text-meta font-normal text-(--color-text-muted)">{providerLabel(provider)}</span>}
                {row.id === settings.agentModel && <span className="text-meta font-normal text-(--color-text-muted)">default</span>}
                <Check size={12} aria-hidden="true" className={cn('shrink-0', selected ? 'opacity-100' : 'opacity-0')} />
              </button>
            )
          })
          // A provider's models form a group named after it, so a screen
          // reader tells two same-named models apart; ranked search results
          // name the provider in each row instead.
          if (group === null) return options
          return (
            <div key={`group:${group}:${start}`} role="group" aria-label={providerLabel(group)} className={MENU_GROUP_CLASS}>
              <div aria-hidden="true" className={MENU_GROUP_HEADING_CLASS}>{providerLabel(group)}</div>
              {options}
            </div>
          )
        })}
      </div>

      {!touch && (
        <div data-run-picker-hint="" className="mt-1 border-t border-(--color-border-subtle) px-2 pt-1.5 select-none">
          <KeyHints hints={footKeys} />
        </div>
      )}
    </div>
  )
}
