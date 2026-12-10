/**
 * ActionSheet — a phone's long-press (or ⋯) menu: a bottom sheet with an
 * optional title and 44px action rows, as iOS's action sheet. Every phone
 * menu uses it, so they share the row height and the destructive tone. A tap
 * outside or a pull down closes it; there is no Cancel row (user request).
 *
 * A row closes the sheet before it runs, so a confirm it opens is not
 * stacked under the sheet; a toggle that says ``keepOpen`` leaves it up, so
 * several can be set in one visit. Pick-one rows (``role: 'radio'``) and
 * toggles (``role: 'checkbox'``) sit under a ``section`` label, as a menu's
 * groups do, and free content (a segmented control) goes above the rows as
 * ``children``, or right under one row as its ``after`` (a field it
 * reads). Rows are words: a check marks the chosen one, red marks
 * the destructive one (design/redesign.md → menus are text only). The haptic belongs to the gesture that opened
 * it (``LongPressButton`` and friends), not to the sheet.
 */
import { Fragment, type ReactNode } from 'react'
import { Check, type LucideIcon } from 'lucide-react'

import { BottomSheet } from '@/components/ui/bottom-sheet'
import { MENU_LABEL_CLASS, MENU_SEPARATOR_CLASS } from '@/components/ui/menu/menu-styles'
import { DURATIONS_S } from '@/lib/motion'
import { cn } from '@/lib/utils'

export interface ActionSheetItem {
  id: string
  label: string
  icon?: LucideIcon
  /** An icon already drawn (a shared menu's row), shown at 16px; ``icon`` wins. */
  iconNode?: ReactNode
  /** Muted text at the row's end, e.g. a count. */
  detail?: string
  /** One muted line under the label, saying what the row does. */
  hint?: string
  /** A check at the row's end: the choice is already on (an open tab), or the picked radio / the on toggle. */
  checked?: boolean
  /** A pick-one row (``radio``) or a toggle (``checkbox``); ``checked`` is its state. */
  role?: 'radio' | 'checkbox'
  /** Starts a labelled group of rows (a radiogroup when its rows are radios). */
  section?: string
  /** Leave the sheet up after the row runs (a toggle among several). */
  keepOpen?: boolean
  /** Destructive: red, and kept last by the caller. */
  danger?: boolean
  separatorBefore?: boolean
  disabled?: boolean
  /**
   * Opens another sheet: run once this one has slid away, so the two never
   * cross on screen (one leaving while the next rises).
   */
  afterClose?: boolean
  /** Content right under the row, outside its button (a field the row's action reads). */
  after?: ReactNode
  run: () => void
}

/** One 44px row: icon, label; the menu item's fill on press, never on hover. */
export const ACTION_SHEET_ROW_CLASS =
  'oa-menu-item flex min-h-(--phone-control) w-full cursor-pointer items-center gap-3 rounded-control px-3 text-left text-sm text-(--color-text) disabled:cursor-default disabled:opacity-50'

export interface ActionSheetProps {
  open: boolean
  onClose: () => void
  /** The sheet's name and title. */
  title: string
  /** Draw the title as a heading (default); off, it only names the sheet. */
  showTitle?: boolean
  description?: string
  items: ActionSheetItem[]
  /** A Cancel row. Off by default: a tap outside or a pull down closes the sheet. */
  cancel?: boolean
  /** Free content above the rows (a segmented control). */
  children?: ReactNode
}

/** Rows split where a separator or a section starts, so each section is one group. */
function runsOf(items: ActionSheetItem[]): ActionSheetItem[][] {
  const runs: ActionSheetItem[][] = []
  for (const item of items) {
    if (runs.length === 0 || item.separatorBefore || item.section) runs.push([item])
    else runs[runs.length - 1].push(item)
  }
  return runs
}

export function ActionSheet({ open, onClose, title, showTitle = true, description, items, cancel = false, children }: ActionSheetProps) {
  const row = ({ id, label, icon: Icon, iconNode, detail, hint, checked, role, danger, disabled, afterClose, keepOpen, after, run }: ActionSheetItem) => (
    <Fragment key={id}>
      <button
        type="button"
        role={role}
        aria-checked={role ? Boolean(checked) : undefined}
        disabled={disabled}
        data-action-sheet-item={id}
        className={cn(ACTION_SHEET_ROW_CLASS, danger && 'oa-menu-item-danger text-(--color-error)')}
        onClick={() => {
          if (keepOpen) { run(); return }
          onClose()
          if (afterClose) window.setTimeout(run, DURATIONS_S.base * 1000)
          else run()
        }}
      >
        {Icon ? <Icon size={16} aria-hidden="true" className="shrink-0" />
          : iconNode ? <span aria-hidden="true" className="flex shrink-0 [&>svg]:size-4">{iconNode}</span> : null}
        {hint ? (
          <span className="flex min-w-0 flex-1 flex-col py-1.5">
            <span className="truncate">{label}</span>
            <span className="truncate text-xs text-(--color-text-muted)">{hint}</span>
          </span>
        ) : (
          <span className="min-w-0 flex-1 truncate">{label}</span>
        )}
        {detail && <span className="shrink-0 tabular-nums text-(--color-text-muted)">{detail}</span>}
        {checked && (
          <>
            <Check size={16} aria-hidden="true" className="shrink-0 text-(--color-text-muted)" />
            {/* A radio or toggle says its state itself; a plain row says why it is checked. */}
            {!role && <span className="sr-only"> (open)</span>}
          </>
        )}
      </button>
      {after && <div className="px-3 pb-2">{after}</div>}
    </Fragment>
  )
  return (
    <BottomSheet open={open} onClose={onClose} label={title}>
      <div data-action-sheet="" className="flex flex-col gap-2 px-2 pb-2">
        <div className="rounded-menu bg-(--bg-card)">
          {(showTitle || description) && (
            <div className="px-3 pt-1 pb-2">
              {showTitle && <p className="text-sm font-semibold text-(--color-text) [overflow-wrap:anywhere]">{title}</p>}
              {description && <p className={cn('text-xs text-(--color-text-muted)', showTitle && 'mt-0.5')}>{description}</p>}
            </div>
          )}
          {children && <div className={cn('px-2 pb-2', !showTitle && !description && 'pt-2')}>{children}</div>}
          <div className={cn('flex flex-col p-1', Boolean(showTitle || description || children) && 'pt-0')}>
            {runsOf(items).map((run) => {
              const first = run[0]
              const section = first.section
              return (
                <Fragment key={first.id}>
                  {first.separatorBefore && <div className={MENU_SEPARATOR_CLASS} role="separator" />}
                  {section ? (
                    <div role={run.every((item) => item.role === 'radio') ? 'radiogroup' : 'group'} aria-label={section} className="flex flex-col">
                      <div aria-hidden="true" className={cn(MENU_LABEL_CLASS, 'px-3 text-xs')}>{section}</div>
                      {run.map(row)}
                    </div>
                  ) : run.map(row)}
                </Fragment>
              )
            })}
          </div>
        </div>
        {cancel && (
          <button
            type="button"
            data-action-sheet-cancel=""
            onClick={onClose}
            className="oa-menu-item flex min-h-(--phone-control) w-full items-center justify-center rounded-menu bg-(--bg-card) text-sm font-semibold text-(--color-text)"
          >
            Cancel
          </button>
        )}
      </div>
    </BottomSheet>
  )
}
