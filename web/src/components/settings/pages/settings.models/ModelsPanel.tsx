import { useMemo, useRef, useState } from 'react'
import fuzzysort from 'fuzzysort'
import { ChevronDown, Copy, Loader2 } from 'lucide-react'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Collapsible } from '@/components/ui/collapsible'
import type { ModelCostInfo } from '@/api/client'
import { SearchBar } from '@/components/ui/search-bar'
import { CONTEXT_MENU_ITEM_CLASS, ContextMenu } from '@/components/ui/context-menu'
import { ActionSheet } from '@/components/ui/action-sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIsMobile } from '@/hooks/use-mobile'
import { usePlatform } from '@/hooks/use-platform'
import { isMobileApp } from '@/lib/mobile-app'
import { mediumHapticFeedback } from '@/lib/haptics'
import { useToastStore } from '@/stores/useToastStore'
import { cn } from '@/lib/utils'
import {
  MODEL_LONG_PRESS_MOVE_TOLERANCE,
  MODEL_LONG_PRESS_MS,
  formatModelPriceBadge,
  formatModelPriceTooltip,
  formatTokenPrice,
} from './providerUtils'

export { formatModelPriceBadge, formatModelPriceTooltip, formatTokenPrice }

type IndexedModel = {
  modelId: string
  qualifiedId: string
  cost?: ModelCostInfo
}

/**
 * Rows mounted before "Show all". Each row carries three tooltips and its
 * own hooks, and a provider like OpenRouter lists 300+ models (400 rows took
 * ~95 ms to expand); the scroller shows about ten at a time.
 */
const MODEL_ROWS_SHOWN = 50

export function ModelsPanel({
  providerId,
  models,
  modelCosts,
  visibleModels,
  search,
  onSearchChange,
  expanded,
  onToggle,
  onSaveVisibleModels,
  savingVisibleModels,
}: {
  providerId: string
  models: string[]
  modelCosts?: Record<string, ModelCostInfo>
  visibleModels: string[]
  search: string
  onSearchChange: (v: string) => void
  expanded: boolean
  onToggle: () => void
  onSaveVisibleModels: (models: string[]) => Promise<void>
  savingVisibleModels: boolean
}) {
  const push = useToastStore((s) => s.push)
  // Drop visibility selections for models the provider no longer lists: a
  // stale entry would whitelist nothing, hide every remaining model of the
  // provider in pickers, and leave no row behind to un-select it. The model
  // list is the single authority for which ids can be visible.
  const visibleSet = useMemo(() => {
    const inList = new Set(models)
    return new Set(visibleModels.filter((id) => inList.has(id)))
  }, [models, visibleModels])
  const allVisible = visibleSet.size === 0
  // "Only selected" with nothing picked yet still shows every model (the
  // backend treats an empty list as all), so the mode is kept locally until
  // the first pick is saved.
  const [onlySelected, setOnlySelected] = useState(!allVisible)
  if (!allVisible && !onlySelected) setOnlySelected(true)
  const pickerMode: 'all' | 'selected' = onlySelected ? 'selected' : 'all'
  const setPickerMode = (mode: 'all' | 'selected') => {
    setOnlySelected(mode === 'selected')
    if (mode === 'all' && !allVisible) void onSaveVisibleModels([])
  }

  const handleCopy = async (qualifiedId: string) => {
    try {
      await navigator.clipboard.writeText(qualifiedId)
    } catch {
      push({ tone: 'error', title: "Couldn't copy", description: qualifiedId })
    }
  }

  const indexed = useMemo<IndexedModel[]>(
    () =>
      models.map((id) => ({
        modelId: id,
        qualifiedId: `${providerId}:${id}`,
        cost: modelCosts?.[id] ?? modelCosts?.[`${providerId}:${id}`],
      })),
    [models, providerId, modelCosts],
  )

  const visible = useMemo<IndexedModel[]>(() => {
    const q = search.trim()
    if (!q) return indexed
    const results = fuzzysort.go(q, indexed, { key: 'qualifiedId', threshold: 0.2, limit: 200 })
    return results.map((r) => r.obj)
  }, [indexed, search])

  const visibleCount = allVisible ? indexed.length : visibleSet.size

  // A new filter starts capped again.
  const [showAll, setShowAll] = useState(false)
  const [showAllFor, setShowAllFor] = useState(search)
  if (showAllFor !== search) {
    setShowAllFor(search)
    setShowAll(false)
  }
  const shown = showAll ? visible : visible.slice(0, MODEL_ROWS_SHOWN)

  const toggleVisibleModel = (modelId: string) => {
    const next = new Set(visibleSet)
    if (next.has(modelId)) next.delete(modelId)
    else next.add(modelId)
    void onSaveVisibleModels(Array.from(next).sort())
  }

  return (
    // The last row of the open provider, across the card's full width
    // (the body's insets are taken back): a hairline above, no frame of its
    // own (DESIGN.md → Long lists are rows).
    <div className="-mx-3 -mb-4 border-t border-(--color-border-subtle) md:-mx-4">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className={cn(
          'flex min-h-9 w-full items-center justify-between gap-2 px-3 py-2.5 text-left md:min-h-0 md:px-4',
          'text-xs md:text-meta text-(--color-text-muted) transition-colors',
          'hover:bg-(--bg-key)/50 hover:text-(--color-text)',
          'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--focus-ring)',
        )}
      >
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="block truncate text-xs font-medium text-(--color-text)">
            Models <span className="font-normal text-(--color-text-muted) tabular-nums">· {indexed.length} available</span>
          </span>
          <span className="block truncate text-xs md:text-meta text-(--color-text-muted) tabular-nums">
            {allVisible ? 'All shown in pickers' : `${visibleCount} shown in pickers`}
            {search ? ` · ${visible.length} match` : ''}
          </span>
        </span>
        <ChevronDown
          size={12}
          aria-hidden="true"
          className={cn('shrink-0 transition-transform duration-(--motion-fast)', expanded && 'rotate-180')}
        />
      </button>

      {/* Expanded body */}
      <Collapsible open={expanded}>
        <div className="space-y-2 px-3 pt-1.5 pb-3 md:px-4">
          <SearchBar
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Filter models…"
          />

          {/* Phones stack the help text under the control, so it reads as a
              sentence rather than a narrow column beside it. */}
          <div className="flex flex-col items-start gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            <SegmentedControl
              label="Models shown in pickers"
              value={pickerMode}
              onChange={setPickerMode}
              size="sm"
              options={[
                { value: 'all', label: 'All models' },
                { value: 'selected', label: allVisible ? 'Only selected' : `Only selected (${visibleSet.size})` },
              ]}
            />
            <p className="min-w-0 text-xs md:text-meta leading-relaxed text-(--color-text-muted) sm:flex-1">
              {pickerMode === 'all'
                ? 'Every model below appears in model pickers.'
                : allVisible
                  ? 'Pick the models to show. Until you pick one, all of them show.'
                  : 'Only the models marked Shown appear in model pickers.'}
            </p>
          </div>

          {/* Phones: no scroll inside the scrolling sheet; the list is capped
              at MODEL_ROWS_SHOWN rows before "Show all" anyway. */}
          <ul className="-mx-0.5 md:max-h-56 md:overflow-x-hidden md:overflow-y-auto">
            {visible.length === 0 ? (
              <li className="px-2 py-3 text-center text-xs md:text-meta text-(--color-text-muted)">
                No matching models.
              </li>
            ) : (
              shown.map(({ qualifiedId, modelId, cost }) => (
                <ModelRow
                  key={qualifiedId}
                  qualifiedId={qualifiedId}
                  cost={cost}
                  selectable={pickerMode === 'selected'}
                  selected={!allVisible && visibleSet.has(modelId)}
                  savingVisibleModels={savingVisibleModels}
                  onToggleVisible={() => toggleVisibleModel(modelId)}
                  onCopy={handleCopy}
                />
              ))
            )}
            {shown.length < visible.length && (
              <li>
                <button
                  type="button"
                  onClick={() => setShowAll(true)}
                  className="w-full rounded-xs px-2 py-1.5 text-center text-xs md:text-meta text-(--color-text-muted) hover:bg-(--bg-key) hover:text-(--color-text) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring)"
                >
                  Show all {visible.length} {search.trim() ? 'matches' : 'models'}
                </button>
              </li>
            )}
          </ul>
        </div>
      </Collapsible>
    </div>
  )
}

function ModelRow({
  qualifiedId,
  cost,
  selectable,
  selected,
  savingVisibleModels,
  onToggleVisible,
  onCopy,
}: {
  qualifiedId: string
  cost?: ModelCostInfo
  selectable: boolean
  selected: boolean
  savingVisibleModels: boolean
  onToggleVisible: () => void
  onCopy: (qualifiedId: string) => Promise<void>
}) {
  const isMobile = useIsMobile()
  const isTauriMobile = isMobileApp(usePlatform())
  const [actionsPoint, setActionsPoint] = useState<{ x: number; y: number } | null>(null)
  const longPressTimerRef = useRef<number | null>(null)
  const longPressStartRef = useRef<{ x: number; y: number } | null>(null)
  const priceBadge = formatModelPriceBadge(cost)
  const priceTooltip = formatModelPriceTooltip(cost)

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) window.clearTimeout(longPressTimerRef.current)
    longPressTimerRef.current = null
    longPressStartRef.current = null
  }

  return (
    <li
      className="group flex min-h-9 items-center gap-1.5 rounded-xs px-2 py-1 hover:bg-(--bg-key) md:min-h-0"
      onContextMenu={(e) => {
        if (isTauriMobile) return
        e.preventDefault()
        setActionsPoint({ x: e.clientX, y: e.clientY })
      }}
      onPointerDown={(e) => {
        if (!isMobile || !isTauriMobile || e.pointerType === 'mouse') return
        longPressStartRef.current = { x: e.clientX, y: e.clientY }
        longPressTimerRef.current = window.setTimeout(() => {
          longPressTimerRef.current = null
          longPressStartRef.current = null
          mediumHapticFeedback()
          setActionsPoint({ x: e.clientX, y: e.clientY })
        }, MODEL_LONG_PRESS_MS)
      }}
      onPointerMove={(e) => {
        const start = longPressStartRef.current
        if (!start) return
        if (
          Math.abs(e.clientX - start.x) > MODEL_LONG_PRESS_MOVE_TOLERANCE ||
          Math.abs(e.clientY - start.y) > MODEL_LONG_PRESS_MOVE_TOLERANCE
        ) clearLongPress()
      }}
      onPointerUp={clearLongPress}
      onPointerCancel={clearLongPress}
      onPointerLeave={clearLongPress}
    >
      {/* Model ID, then its price per 1M tokens: one line from md, two on a
          phone so the id is never squeezed to a letter by the price. */}
      <span data-model-text="" className="flex min-w-0 flex-1 flex-col items-start gap-0.5 py-0.5 md:flex-row md:items-center md:gap-1.5 md:py-0">
        <Tooltip className="min-w-0 max-w-full md:flex-1">
          <TooltipTrigger
            className="min-w-0 max-w-full md:flex-1"
            render={<span className="block min-w-0 break-all font-mono text-xs md:flex-1 md:truncate md:text-meta text-(--color-text)">{qualifiedId}</span>}
          />
          <TooltipContent>{qualifiedId}</TooltipContent>
        </Tooltip>

        {priceBadge && (
          <Tooltip>
            <TooltipTrigger
              className="shrink-0"
              render={
                <span
                  className={cn(
                    'inline-flex items-center rounded-xs px-1.5 py-0.5 font-mono text-meta tabular-nums select-none',
                    priceBadge.isFree
                      ? 'bg-(--color-success-subtle) text-(--accent-green-text) font-medium'
                      : 'bg-(--bg-key) text-(--color-text-muted)',
                  )}
                >
                  {priceBadge.label}
                </span>
              }
            />
            {priceTooltip && <TooltipContent>{priceTooltip}</TooltipContent>}
          </Tooltip>
        )}
      </span>

      {/* Shown/hidden in pickers: only while choosing "Only selected" */}
      {selectable && (
        <button
          type="button"
          onClick={onToggleVisible}
          disabled={savingVisibleModels}
          aria-pressed={selected}
          aria-label={`${selected ? 'Hide' : 'Show'} ${qualifiedId} ${selected ? 'from' : 'in'} model pickers`}
          // 24px, 36px on touch. Borderless: the word (Shown / Hidden) and the fill carry the state.
          className={cn(
            'flex h-6 min-w-16 shrink-0 items-center justify-center gap-1 rounded-xs px-1.5 pointer-coarse:h-9',
            'text-xs font-medium transition-colors',
            selected
              ? 'bg-(--color-success-subtle) text-(--accent-green-text)'
              : 'bg-(--bg-key) text-(--color-text-muted) hover:bg-(--color-fill-key-hover) hover:text-(--color-text)',
            savingVisibleModels && 'opacity-50 cursor-not-allowed',
          )}
        >
          {savingVisibleModels && <Loader2 size={12} className="animate-spin" aria-hidden="true" />}
          {selected ? 'Shown' : 'Hidden'}
        </button>
      )}

      {/* Copy: shown at rest on every platform (24px, 36px on touch); the
          right-click / long-press menu has it too, but is not the only way. */}
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              onClick={() => void onCopy(qualifiedId)}
              aria-label={`Copy ${qualifiedId}`}
              className="flex size-6 shrink-0 items-center justify-center rounded-xs text-(--color-text-muted) transition-colors hover:bg-(--bg-card) hover:text-(--color-text) pointer-coarse:size-9"
            >
              <Copy size={12} aria-hidden="true" />
            </button>
          }
        />
        <TooltipContent>Copy model ID</TooltipContent>
      </Tooltip>

      {/* Context menu: an action sheet in the phone app, where a long press opens it. */}
      {isTauriMobile ? (
        <ActionSheet
          open={actionsPoint !== null}
          onClose={() => setActionsPoint(null)}
          title={qualifiedId}
          items={[{ id: 'copy', label: 'Copy model ID', icon: Copy, run: () => void onCopy(qualifiedId) }]}
        />
      ) : actionsPoint && (
        <ContextMenu at={actionsPoint} label={`Actions for ${qualifiedId}`} onDismiss={() => setActionsPoint(null)}>
          <button
            type="button"
            role="menuitem"
            className={CONTEXT_MENU_ITEM_CLASS}
            onClick={() => { setActionsPoint(null); void onCopy(qualifiedId) }}
          >
            <Copy size={12} aria-hidden="true" />
            Copy model ID
          </button>
        </ContextMenu>
      )}
    </li>
  )
}
