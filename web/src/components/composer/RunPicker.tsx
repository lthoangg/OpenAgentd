/**
 * RunPicker — how the next message runs: model, thinking level, account.
 *
 * One pane, opened from the run chip under the composer (⌘., ``/model``,
 * ``/think``, or the palette): the model search and list, then a band titled
 * "For <model>" with that model's thinking levels (a segmented control at
 * full size, every level named in full) and, when its provider has several
 * accounts, the account in use. The band is for the checked model, or the
 * row the keys move to (never the pointer, which crosses the list on its way
 * down to the band); a level picked for another model picks it first. The
 * account list opens beside the panel, so the panel never changes height.
 * Nothing hides behind a second page.
 * Every pick is saved on the session; a refused save puts the previous
 * choice back and says so.
 *
 * In the phone sheet: a "Model" title, the accounts as a group under the
 * models, and Thinking pinned at the foot, naming the model it sets.
 *
 * Keyboard only, as quick as a mouse:
 * - In the search: type to filter, ↑/↓ move, Enter picks the highlighted
 *   model and closes. ⌥←/⌥→ (Alt elsewhere) step the thinking level of the
 *   highlighted model, picking it first; Enter then closes with both saved.
 * - Tab moves into the footer: Thinking is a radio group (←/→, Home/End, and
 *   0–9 pick by position), then Account. Enter there closes. Esc closes the
 *   account list when it is open, else the picker (the popover or sheet).
 * - ``/think`` opens with focus on Thinking.
 * A level picked with the arrows saves once the arrows rest (a short wait),
 * so stepping past Low and Medium on the way to High sends one save; closing
 * sends any level still waiting.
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
import { SegmentedControl } from '@/components/ui/segmented-control'
import { hoverIntent } from '@/hooks/use-hover-intent'
import { usePlatform } from '@/hooks/use-platform'
import { useProvidersQuery } from '@/queries/useProvidersQuery'
import { selectionHapticFeedback } from '@/lib/haptics'
import { accountChoices, splitModelId, thinkingLevelLabel } from '@/lib/run-settings'
import { pickableThinkingLevels } from '@/lib/thinking-levels'
import { cn } from '@/lib/utils'
import { useAgentStore } from '@/stores/useAgentStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import type { RunPickerFocus } from '@/stores/useUIStore'
import { AccountRow } from './RunPickerAccounts'
import type { RunSettings } from './useRunSettings'

const MAX_LISTED = 60

/** How long the thinking level waits after the last arrow press before it saves. */
export const LEVEL_SAVE_DELAY_MS = 300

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

export interface RunPickerProps {
  settings: RunSettings
  /** ``thinking`` opens with focus on the Thinking control. */
  focus: RunPickerFocus
  /** Closes the picker. */
  onDone: () => void
  /** Phone sheet: taller rows. */
  touch?: boolean
}

/** The "Default" level's value: no level set, the model's own applies. */
const DEFAULT_LEVEL = ''

type PendingLevel = { timer: ReturnType<typeof setTimeout>; send: () => void }

/** Sends a level still waiting for the arrows to rest, now. */
function flushPending(ref: { current: PendingLevel | null }): void {
  const pending = ref.current
  if (!pending) return
  clearTimeout(pending.timer)
  ref.current = null
  pending.send()
}

/** A level picked here and not (yet) reflected by the session: shown at once, saved after the arrows rest. */
interface StagedLevel {
  model: string
  level: string
}

export function RunPicker({ settings, focus, onDone, touch = false }: RunPickerProps) {
  const setRun = useAgentStore((s) => s.setSessionRunSettings)
  const { os } = usePlatform()
  const [query, setQuery] = useState('')
  const rows = useMemo(() => rowsFor(settings, query), [settings, query])
  // A provider's display name, from the providers list (its id until that loads).
  const providers = useProvidersQuery().data?.providers
  const providerLabel = (id: string) => providers?.find((p) => p.id === id)?.label ?? id

  // What a model offers: its levels, and its provider's accounts.
  const levelsOf = (id: string) => pickableThinkingLevels(settings.models.find((m) => m.id === id), !settings.modelsLoading)
  const accountsOf = (id: string) => {
    const { provider } = splitModelId(id)
    return provider === settings.provider ? settings.accounts : accountChoices(providers?.find((p) => p.id === provider))
  }
  const hasMore = (id: string) => levelsOf(id).length > 0 || accountsOf(id) !== null

  // The checked model: the one picked here, until the session says otherwise
  // (a refused save puts the session's back).
  const [picked, setPicked] = useState<string | null>(null)
  const checked = picked ?? settings.model
  const [staged, setStaged] = useState<StagedLevel | null>(null)
  const [announcement, setAnnouncement] = useState('')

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
  const rootRef = useRef<HTMLDivElement>(null)
  // The row the keys moved to: the band follows it. Not the pointer's row,
  // which the pointer crosses on its way down to the band.
  const [keyedTo, setKeyedTo] = useState<string | null>(null)
  // The picker opens upward from the chip: while a search narrows the list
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
    setKeyedTo(null)
  }

  // A failed save puts the previous choice back and says so in a toast with
  // Retry (setSessionRunSettings).
  const save = (patch: Parameters<typeof setRun>[0]) => setRun(patch)

  // ── Thinking: shown at once, saved once the arrows rest ──────────────────
  const pendingLevel = useRef<PendingLevel | null>(null)
  const flushLevel = () => flushPending(pendingLevel)
  const cancelLevel = () => {
    if (pendingLevel.current) clearTimeout(pendingLevel.current.timer)
    pendingLevel.current = null
  }
  // Closing (or the picker going away) sends a level still waiting.
  useEffect(() => () => flushPending(pendingLevel), [])
  const done = () => {
    flushLevel()
    onDone()
  }

  /** The agent's own level on its model: there it is the default, so it saves as no override. */
  const agentDefaultFor = (id: string | null) => (id !== null && id === settings.agentModel ? settings.agentThinkingLevel : null)
  const levelInEffect = (id: string | null) => {
    if (id !== null && staged?.model === id) return staged.level
    return settings.thinkingLevel ?? agentDefaultFor(id) ?? DEFAULT_LEVEL
  }
  const levelOptions = (id: string) => {
    const agentDefault = agentDefaultFor(id)
    return [
      ...(agentDefault ? [] : [DEFAULT_LEVEL]),
      ...levelsOf(id),
    ]
  }
  const pickLevel = (model: string, value: string, delay: number) => {
    selectionHapticFeedback()
    setStaged({ model, level: value })
    cancelLevel()
    const agentDefault = agentDefaultFor(model)
    const send = () => {
      // The default level is stored as none, so the session is back on its defaults.
      void save({ thinkingLevel: value === DEFAULT_LEVEL || value === agentDefault ? null : value }).then((ok) => {
        // Only this pick's own undo: a newer pick stays.
        if (ok === false) setStaged((now) => (now?.model === model && now.level === value ? null : now))
      })
    }
    if (delay <= 0) send()
    else pendingLevel.current = { timer: setTimeout(() => { pendingLevel.current = null; send() }, delay), send }
  }

  // ── Models ────────────────────────────────────────────────────────────────
  /** The level ``id`` would keep if picked now: the one to save (``null``: none) and the one shown. */
  const keptLevelFor = (id: string): { keep: string | null; shown: string } => {
    const levels = levelsOf(id)
    const current = levelInEffect(checked)
    // While the list is the placeholder its rows carry no levels, so the
    // level stays as it is rather than being dropped.
    const supported = settings.modelsLoading || levels.includes(current)
    let keep = current && current !== DEFAULT_LEVEL && supported ? current : null
    // Back on the agent's model its own level applies again: pinning the same
    // value would only mark the session as changed.
    if (id === settings.agentModel && keep === settings.agentThinkingLevel) keep = null
    return { keep, shown: keep ?? agentDefaultFor(id) ?? DEFAULT_LEVEL }
  }

  /** Saves ``id`` as the session's model; returns the level it keeps (``DEFAULT_LEVEL`` for none). */
  const pickModel = (id: string): string => {
    selectionHapticFeedback()
    cancelLevel()
    const { keep: keepLevel, shown } = keptLevelFor(id)
    const toAgentModel = id === settings.agentModel
    const sameProvider = splitModelId(id).provider === splitModelId(checked ?? '').provider
    setPicked(id)
    void save({
      model: toAgentModel ? null : id,
      thinkingLevel: keepLevel,
      // An account belongs to one provider; another provider starts on its own account in use.
      ...(sameProvider ? {} : { credentialId: null }),
    }).then((ok) => {
      if (ok === false) setPicked((now) => (now === id ? null : now))
    })
    setStaged({ model: id, level: shown })
    return shown
  }

  /** A click or a tap on a model: picks it; the picker stays open while there is more to choose for it. */
  const clickModel = (id: string) => {
    setKeyedTo(null)
    pickModel(id)
    if (!hasMore(id)) done()
  }

  // ── The band: the checked model, or the row the keys moved to ────────────
  const bandModel = keyedTo !== null && rows.some((row) => row.id === keyedTo)
    ? keyedTo
    : query !== '' ? rows[active]?.id ?? checked : checked
  const bandLevel = (id: string) => (id === checked || staged?.model === id ? levelInEffect(id) : keptLevelFor(id).shown)
  /** A level clicked in the band: for another model than the checked one, that model is picked first. */
  const pickBandLevel = (id: string, value: string) => {
    if (id !== checked) pickModel(id)
    pickLevel(id, value, LEVEL_SAVE_DELAY_MS)
  }

  /** ⌥←/⌥→: the highlighted model's level, one step, picking the model first. */
  const stepLevel = (direction: 1 | -1) => {
    const row = rows[active]
    if (!row || levelsOf(row.id).length === 0) return
    setKeyedTo(row.id)
    const from = row.id === checked ? levelInEffect(row.id) : pickModel(row.id)
    const options = levelOptions(row.id)
    const at = Math.max(0, options.indexOf(from))
    const next = options[Math.min(options.length - 1, Math.max(0, at + direction))]
    if (next === undefined || next === from) return
    pickLevel(row.id, next, LEVEL_SAVE_DELAY_MS)
    // Focus stays in the search, so nothing else tells a screen reader.
    setAnnouncement(`Thinking: ${next === DEFAULT_LEVEL ? 'Default' : thinkingLevelLabel(next)}`)
  }

  // On open: the highlighted model scrolls into view, and the keys go to the
  // search, or to Thinking from ``/think``. Touch focuses nothing: the search
  // would raise the keyboard.
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      listRef.current?.querySelector<HTMLElement>('[data-highlighted]')?.scrollIntoView?.({ block: 'nearest' })
      if (touch) return
      const thinking = focus === 'thinking'
        ? rootRef.current?.querySelector<HTMLElement>('[data-run-thinking] [role="radio"][aria-checked="true"]')
        : null
      ;(thinking ?? searchRef.current)?.focus()
    })
    return () => cancelAnimationFrame(id)
    // Once, on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.altKey && !event.metaKey && !event.ctrlKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault()
      stepLevel(event.key === 'ArrowRight' ? 1 : -1)
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const count = rows.length
      if (count === 0) return
      const next = (active + (event.key === 'ArrowDown' ? 1 : -1) + count) % count
      setActive(next)
      setKeyedTo(rows[next]?.id ?? null)
      listRef.current?.querySelector(`[data-row="${next}"]`)?.scrollIntoView({ block: 'nearest' })
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const row = rows[active]
      if (!row) return
      // A level already set for this model (⌥←/→) stays; only another model is picked again.
      if (row.id !== checked) pickModel(row.id)
      done()
    }
  }

  // Keyed, as the palette: only the row the keys (or a real pointer move)
  // mark lights, so a pointer parked over the list never lights a second.
  const rowClass = cn(MENU_ITEM_CLASS, 'oa-menu-item-keyed', touch ? 'min-h-(--phone-control) text-sm' : 'min-h-8')

  // The band: its model's levels, and that provider's accounts.
  const bandLevels = bandModel ? levelsOf(bandModel) : []
  const showAccounts = bandModel !== null
    && splitModelId(bandModel).provider === settings.provider
    && settings.accounts !== null
    && settings.providerInfo !== undefined
  const alt = os === 'macos' ? '⌥' : 'Alt+'
  // The keys the foot names. Tab also reaches Thinking, but ⌥←→ already
  // names that, so ⇥ is named only for the account it leads on to.
  const footKeys: KeyHint[] = [
    ...(bandLevels.length > 0 ? [{ keys: [`${alt}←→`], label: 'thinking' }] : []),
    ...(showAccounts ? [{ keys: ['⇥'], label: 'account' }] : []),
    { keys: ['Esc'], label: 'close' },
  ]

  const accounts = showAccounts && (
    <AccountRow
      shape={touch ? 'group' : 'menu'}
      providerId={settings.providerInfo!.id}
      providerLabel={settings.providerInfo!.label}
      accounts={settings.accounts!}
      usage={settings.providerInfo!.supports_credential_usage === true}
      locked={settings.pinnedAccount}
      inUse={settings.inUseAccount}
      onPick={(id) => {
        selectionHapticFeedback()
        void save({ credentialId: id })
      }}
      onPickAndClose={(id) => {
        selectionHapticFeedback()
        void save({ credentialId: id })
        done()
      }}
      onReconnect={() => {
        done()
        useSettingsStore.getState().openSettings('models')
      }}
    />
  )

  const list = (
    <div
      ref={listRef}
      id="run-picker-models"
      role="listbox"
      aria-label="Models"
      aria-busy={settings.modelsLoading || undefined}
      // No side padding: the rows line up with the band below. No scroll
      // bar either, so the rows keep the full width however long the list
      // is; wheel, trackpad and the arrow keys scroll it. In the sheet the
      // list scrolls with the accounts.
      className={cn('py-1', !touch && 'scrollbar-none max-h-64 overflow-x-hidden overflow-y-auto overscroll-contain')}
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
              onClick={() => clickModel(row.id)}
              tabIndex={-1}
              className={rowClass}
            >
              <span className={cn('flex flex-1', MODEL_LINE_CLASS)}>
                <ModelPart model={model} className="text-(--color-text)" />
              </span>
              {nameProvider && <span className="max-w-[8rem] shrink-0 truncate text-meta font-normal text-(--color-text-muted)">{providerLabel(provider)}</span>}
              {row.id === settings.agentModel && <span className="text-meta font-normal text-(--color-text-muted)">default</span>}
              <Check size={13} aria-hidden="true" className={cn('shrink-0', selected ? 'opacity-100' : 'opacity-0')} />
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
  )

  const thinking = bandModel && bandLevels.length > 0 && (
    <ThinkingRow
      model={bandModel}
      options={levelOptions(bandModel)}
      agentDefault={agentDefaultFor(bandModel)}
      value={bandLevel(bandModel)}
      onChange={(value) => pickBandLevel(bandModel, value)}
      onEnter={done}
      labelled={!touch}
    />
  )

  return (
    <div ref={rootRef} className="flex min-h-0 flex-col" data-run-picker="">
      {touch && <h2 className="px-2 pb-2 text-title font-semibold text-(--color-text)">Model</h2>}
      {/* Borderless, over a hairline, like the palette and the other pickers. */}
      <div className="flex items-center gap-1.5 border-b border-(--color-border-subtle) px-2 pb-1.5">
        <Search size={13} aria-hidden="true" className="shrink-0 text-(--color-text-muted)" />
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

      {touch ? (
        // The sheet scrolls the models and the accounts together; Thinking stays at the foot.
        <div className="scroll-y max-h-[44dvh] overscroll-contain">
          {list}
          {accounts && <div className="mt-1 border-t border-(--color-border-subtle) pt-1">{accounts}</div>}
        </div>
      ) : list}

      {touch ? (
        thinking && (
          <div data-run-picker-footer="" className="mt-1 flex flex-col gap-2 border-t border-(--color-border-subtle) px-2 pt-2.5">
            <p className="flex min-w-0 items-baseline gap-1.5 text-meta text-(--color-text-muted)">
              <span className="shrink-0">Thinking for</span>
              <span className="min-w-0 truncate font-mono text-(--color-text)">{bandModel}</span>
            </p>
            {thinking}
          </div>
        )
      ) : bandModel && (thinking || accounts) && (
        // The band: its model's settings, under the list. ``relative`` places the account menu beside the picker.
        <div data-run-picker-footer="" className="relative mt-1 flex flex-col gap-2 border-t border-(--color-border-subtle) px-2 pt-2">
          <p className="flex min-w-0 items-baseline gap-1.5 text-meta text-(--color-text-muted)">
            <span className="shrink-0">For</span>
            <span className="min-w-0 truncate font-mono text-(--color-text)">{bandModel}</span>
          </p>
          {thinking}
          {accounts}
        </div>
      )}

      {!touch && (
        <div data-run-picker-hint="" className="mt-1.5 border-t border-(--color-border-subtle) px-2 pt-1.5 select-none">
          <KeyHints hints={footKeys} />
        </div>
      )}
      <span role="status" className="sr-only">{announcement}</span>
    </div>
  )
}

/**
 * Thinking for the band's model: a radio group. ←/→, Home and End move and
 * pick (the segmented control's keys), 0–9 pick by position, Enter closes.
 * Every level by its whole name ("Extra high"), on the control's full size
 * (the phone's control height in the sheet). On a desktop a "Thinking"
 * label sits on its own line above; the sheet names it in the line above.
 */
function ThinkingRow({ model, options, agentDefault, value, onChange, onEnter, labelled }: {
  model: string
  options: string[]
  agentDefault: string | null
  value: string
  onChange: (value: string) => void
  onEnter: () => void
  labelled: boolean
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.metaKey || event.ctrlKey) return
    if (event.key === 'Enter') {
      event.preventDefault()
      onEnter()
      return
    }
    if (/^[0-9]$/.test(event.key)) {
      const option = options[Number(event.key)]
      if (option === undefined) return
      event.preventDefault()
      onChange(option)
      // The keys stay on the group: focus follows the pick.
      requestAnimationFrame(() => {
        event.currentTarget?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus()
      })
    }
  }
  return (
    <div data-run-thinking="" className="flex min-w-0 flex-col gap-1" onKeyDown={onKeyDown}>
      {labelled && <span aria-hidden="true" className="text-meta text-(--color-text-muted)">Thinking</span>}
      <SegmentedControl
        label={`Thinking for ${model}`}
        fill
        className="min-w-0"
        value={value}
        onChange={onChange}
        options={options.map((level) => {
          const name = level === DEFAULT_LEVEL ? 'Default' : thinkingLevelLabel(level)
          const note = level === DEFAULT_LEVEL ? "the model's own level" : level === agentDefault ? 'the agent\'s default' : null
          return {
            value: level,
            label: name,
            ariaLabel: note ? `${name}, ${note}` : name,
            tooltip: note ? `${name}: ${note}` : undefined,
          }
        })}
      />
    </div>
  )
}
