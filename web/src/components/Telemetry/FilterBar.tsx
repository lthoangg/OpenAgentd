/**
 * FilterBar — time range, workspace, model, and session for the telemetry
 * overview.
 *
 * Options come from the summary's ``facets`` (the whole window, not the
 * current selection), so picking a workspace never hides the others. A
 * selection that is no longer in the window stays listed so the trigger can
 * still show it. Worktrees and subfolders are listed one step in under
 * their repository. Sessions are too many for a picker: one is chosen from the
 * Sessions card or the palette and shows here as a removable chip.
 *
 * A phone, or a bar narrower than `FOLD_BELOW` (Usage in a canvas beside the
 * chat), keeps the range in the bar and folds the rest behind one "Filters"
 * button (a sheet on a phone, a popover elsewhere), so the numbers start
 * under one row of controls.
 */
import { useRef, useState } from 'react'
import { Loader2, X } from 'lucide-react'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useElementWidthSelect } from '@/hooks/use-element-width'
import { useIsPhone } from '@/hooks/use-is-phone'
import { Skeleton } from '@/components/ui/skeleton'
import { Dropdown, DropdownItem } from '@/components/ui/menu/dropdown'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { TELEMETRY_RANGES, type TelemetryRange } from '@/stores/useTelemetryStore'
import { cn } from '@/lib/utils'
import { workspaceOptions } from './model'
import { ModelName } from '@/components/ui/model-name'

const ALL = '__all__'

/** Below this bar width the filters fold behind "Filters"; all of them need about 560px. */
const FOLD_BELOW = 640
const isNarrow = (width: number) => width < FOLD_BELOW

/** Where the filters other than the range go: in the bar, behind a "Filters" popover, or in a phone's sheet. */
export type FilterFold = 'inline' | 'popover' | 'sheet'

export function filterFold({ phone, narrow }: { phone: boolean; narrow: boolean }): FilterFold {
  if (phone) return 'sheet'
  return narrow ? 'popover' : 'inline'
}

const RANGE_LABEL: Record<TelemetryRange, string> = { 1: '24h', 7: '7d', 30: '30d', 90: '90d' }
const RANGE_TITLE: Record<TelemetryRange, string> = {
  1: 'Last 24 hours',
  7: 'Last 7 days',
  30: 'Last 30 days',
  90: 'Last 90 days',
}

export interface FilterBarProps {
  days: TelemetryRange
  onDaysChange: (days: TelemetryRange) => void
  workspace: string | null
  onWorkspaceChange: (workspace: string | null) => void
  model: string | null
  onModelChange: (model: string | null) => void
  session: string | null
  /** Display name for ``session`` (title, or a fallback while loading). */
  sessionLabel: string | null
  onSessionChange: (session: string | null) => void
  /**
   * ``null`` when the backend predates filters: the pickers are hidden and a
   * line says to update it. ``undefined`` while the summary is still loading:
   * nothing is known about the server yet, so nothing is said about it.
   */
  facets: { workspaces: string[]; models: string[]; repositories?: Record<string, string> } | null | undefined
  onClear: () => void
  fetching: boolean
  /** Recent turns show failed turns only. */
  errorsOnly?: boolean
  onErrorsOnlyChange?: (errorsOnly: boolean) => void
}

function withSelection(options: string[], selected: string | null): string[] {
  return selected && !options.includes(selected) ? [selected, ...options] : options
}

export function FilterBar({
  days,
  onDaysChange,
  workspace,
  onWorkspaceChange,
  model,
  onModelChange,
  session,
  sessionLabel,
  onSessionChange,
  facets,
  onClear,
  fetching,
  errorsOnly = false,
  onErrorsOnlyChange,
}: FilterBarProps) {
  const workspaces = facets ? workspaceOptions(withSelection(facets.workspaces, workspace), facets.repositories) : []
  const models = facets ? withSelection(facets.models, model) : []
  const filtered = workspace !== null || model !== null || session !== null || errorsOnly
  const activeCount = [workspace, model, session].filter((value) => value !== null).length + (errorsOnly ? 1 : 0)
  const barRef = useRef<HTMLDivElement>(null)
  const phone = useIsPhone()
  const narrow = useElementWidthSelect(barRef, isNarrow)
  const fold = filterFold({ phone, narrow })
  const [sheetOpen, setSheetOpen] = useState(false)
  const filtersLabel = activeCount > 0 ? `Filters · ${activeCount}` : 'Filters'

  // One set of filters, drawn in the bar on a wide screen and in a sheet on a phone.
  const filters = (
    <>
      {facets === null ? (
        <span className="text-meta text-(--color-text-subtle)">Update the server to filter by workspace or model.</span>
      ) : null}

      {workspaces.length > 0 && (
        <Dropdown
          aria-label="Workspace"
          value={workspace ?? ALL}
          onValueChange={(value) => onWorkspaceChange(value === ALL ? null : value)}
          renderValue={(value, label) => (
            <>
              <span className="text-(--color-text-muted)">Workspace:</span>
              <span className="min-w-0 truncate">{value === ALL ? 'All' : label}</span>
            </>
          )}
          trigger="All workspaces"
          className="h-7 max-w-60 shrink-0 text-xs pointer-coarse:min-h-9"
        >
          <DropdownItem value={ALL}>All workspaces</DropdownItem>
          {workspaces.map(({ path, label, depth }) => (
            // A worktree or subfolder sits one step in under its repository.
            <DropdownItem key={path} value={path} title={path} className={depth === 1 ? 'pl-6' : undefined}>
              {label}
            </DropdownItem>
          ))}
        </Dropdown>
      )}

      {models.length > 0 && (
        <Dropdown
          aria-label="Model"
          value={model ?? ALL}
          onValueChange={(value) => onModelChange(value === ALL ? null : value)}
          renderValue={(value, label) => (
            <>
              <span className="text-(--color-text-muted)">Model:</span>
              <span className="min-w-0 truncate">{value === ALL ? 'All' : label}</span>
            </>
          )}
          trigger="All models"
          className="h-7 max-w-64 shrink-0 text-xs pointer-coarse:min-h-9"
        >
          <DropdownItem value={ALL}>All models</DropdownItem>
          {models.map((pm) => (
            <DropdownItem key={pm} value={pm} title={pm}>
              <ModelName id={pm} />
            </DropdownItem>
          ))}
        </Dropdown>
      )}

      {session !== null && (
        <span className="flex h-7 max-w-64 shrink-0 items-center gap-1 rounded-control bg-(--bg-key) pr-0.5 pl-2 text-xs text-(--color-text) pointer-coarse:min-h-9">
          <span className="text-(--color-text-muted)">Session</span>
          {sessionLabel ? <span className="min-w-0 truncate">{sessionLabel}</span> : <Skeleton role="status" aria-label="Loading the session's title" tone="filled" className="h-3 w-20" />}
          <IconButton label="Remove session filter" size="xs" onClick={() => onSessionChange(null)}>
            <X aria-hidden="true" />
          </IconButton>
        </span>
      )}

      {onErrorsOnlyChange && (
        // A toggle among pickers: it wears their wash at rest and the
        // selection fill when on, so it never reads as a bare label.
        <Button
          size="sm"
          variant="secondary"
          aria-pressed={errorsOnly}
          onClick={() => onErrorsOnlyChange(!errorsOnly)}
          className={cn('h-7 shrink-0 pointer-coarse:min-h-9', errorsOnly && 'bg-(--color-fill-selected) hover:bg-(--color-fill-selected)')}
        >
          Failed only
        </Button>
      )}

      {filtered && (
        <Button size="sm" variant="quiet" onClick={onClear} className="h-7 shrink-0 pointer-coarse:min-h-9">
          Clear filters
        </Button>
      )}
    </>
  )

  return (
    <div ref={barRef} className="flex shrink-0 flex-wrap items-center gap-2 border-b border-(--color-border-subtle) px-3 py-2 sm:px-4">
      <span className="text-meta text-(--color-text-subtle) max-sm:sr-only" aria-hidden="true">Range</span>
      <SegmentedControl
        label="Time range"
        size={phone ? 'default' : 'sm'}
        value={String(days)}
        onChange={(next) => onDaysChange(Number(next) as TelemetryRange)}
        tooltipSide="bottom"
        options={TELEMETRY_RANGES.map((range) => ({
          value: String(range),
          label: RANGE_LABEL[range],
          tooltip: RANGE_TITLE[range],
        }))}
      />

      {fold === 'sheet' ? (
        // A phone keeps the range in the bar and gathers the rest in a sheet (mockup J9).
        <>
          <Button
            size="sm"
            variant={filtered ? 'secondary' : 'quiet'}
            onClick={() => setSheetOpen(true)}
            aria-haspopup="dialog"
            className="shrink-0"
          >
            {filtersLabel}
          </Button>
          <BottomSheet open={sheetOpen} onClose={() => setSheetOpen(false)} label="Usage filters" title="Filters">
            <div data-usage-filters="" className="flex flex-col items-start gap-3 px-4 pb-4">
              {filters}
            </div>
          </BottomSheet>
        </>
      ) : fold === 'popover' ? (
        <Popover>
          <PopoverTrigger
            render={(
              <Button size="sm" variant={filtered ? 'secondary' : 'quiet'} className="h-7 shrink-0">
                {filtersLabel}
              </Button>
            )}
          />
          <PopoverContent align="start" sideOffset={6} role="dialog" aria-label="Usage filters" className="w-56 p-2">
            <div data-usage-filters="" className="flex flex-col items-start gap-2">
              {filters}
            </div>
          </PopoverContent>
        </Popover>
      ) : (
        filters
      )}

      <div className="ml-auto flex h-7 w-7 shrink-0 items-center justify-center" aria-live="polite">
        {fetching && (
          <>
            <Loader2 size={13} className="animate-spin text-(--color-text-subtle)" aria-hidden="true" />
            <span className="sr-only">Updating</span>
          </>
        )}
      </div>
    </div>
  )
}
