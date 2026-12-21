/**
 * SettingsPage — the shared shell for every settings section.
 *
 * Owns the page header (title, description, actions), the body column and its
 * rhythm between sections, and the loading / error states, so every section
 * page reads the same.
 *
 * Two layouts: `scroll` (default) scrolls the header with the content;
 * `fill` pins the header and gives children the remaining height, for pages
 * with their own panes (Memory). Both use the same full-width column.
 *
 * It also owns the one save affordance in the product: a sticky action bar
 * (`SaveBar`) that appears only when the draft is dirty, with Discard…, Save,
 * and a Cmd/Ctrl+S binding. Pages pass the `useSettingsDraft` result and stop
 * worrying about it.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { ErrorDetails } from '@/components/ui/error-details'
import { LoadError } from '@/components/ui/load-error'
import { SectionCard } from '@/components/ui/section-card'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { errorMessage } from '@/utils/errors'
import { PAGE_BODY, TEXT } from '@/components/settings/tokens'
import { useUnsavedSettings } from '@/hooks/useUnsavedSettings'
import type { DraftControls } from '@/components/settings/useSettingsDraft'
import { SaveBar } from '@/components/settings/SaveBar'

/** Every text field on the page at the phone's touch step (40px), whatever height the page gave it. */
const PHONE_FIELDS = 'phone:[&_[data-slot=input]]:min-h-(--phone-control)'

interface SettingsPageProps {
  /** Page title (the page's only `h1`). */
  title: string
  /** Short explanation under the title. */
  description?: ReactNode
  /** Controls aligned with the title (New, Refresh, a status count). */
  actions?: ReactNode
  /** `fill` pins the header and lets children take the remaining height. */
  layout?: 'scroll' | 'fill'
  /** Draft state; when present the save bar and Cmd+S binding are wired up. */
  draft?: DraftControls
  /** Renders the loading skeleton instead of children. */
  loading?: boolean
  /** Renders the error state instead of children. */
  error?: unknown
  /** Why Save is disabled while the draft is dirty, shown on the save bar. */
  saveBlockedReason?: string | null
  /** Ask before saving when the save deletes data (e.g. a shorter retention). */
  confirmSave?: { when: boolean; title: string; description: string; confirmLabel: string }
  children: ReactNode
}

export function SettingsPage({
  title,
  description,
  actions,
  layout = 'scroll',
  draft,
  loading = false,
  error,
  saveBlockedReason,
  confirmSave,
  children,
}: SettingsPageProps) {
  const [confirmingSave, setConfirmingSave] = useState(false)
  const confirmSaveRef = useRef(confirmSave)
  confirmSaveRef.current = confirmSave
  const requestSave = () => {
    const current = draftRef.current
    if (!current?.canSave) return
    if (confirmSaveRef.current?.when) setConfirmingSave(true)
    else void current.save()
  }
  useUnsavedSettings(Boolean(draft?.dirty || draft?.isSaving))
  // `requestSave` reads the draft through a ref: `draft.save` and `canSave`
  // both change identity whenever the draft value does.
  const draftRef = useRef(draft)
  useEffect(() => {
    draftRef.current = draft
  }, [draft])

  const saveBar = draft && (
    <>
      {/* The bar owns ⌘S / Ctrl+S, as on every other settings form. */}
      <SaveBar draft={draft} onSave={requestSave} saveBlockedReason={saveBlockedReason} />
      {confirmSave && (
        <ConfirmDialog
          open={confirmingSave}
          onOpenChange={setConfirmingSave}
          title={confirmSave.title}
          description={confirmSave.description}
          confirmLabel={confirmSave.confirmLabel}
          onConfirm={() => draft.save()}
        />
      )}
    </>
  )

  const body = loading ? <SettingsSkeleton /> : error ? <SettingsError error={error} /> : children
  // Pages size their fields for a desktop (``h-9``, 36px); on a phone every
  // field reaches the touch step, as buttons already do (index.css).
  const header = <SettingsPageHeader title={title} description={description} actions={actions} />

  if (layout === 'fill') {
    return (
      <>
        <div data-settings-page="" className={cn('flex min-h-0 flex-1 flex-col bg-(--bg-page)', PHONE_FIELDS)}>
          <div className={cn(PAGE_BODY, 'shrink-0')}>{header}</div>
          <div className={cn(PAGE_BODY, 'flex min-h-0 flex-1 flex-col')}>{body}</div>
        </div>
        {saveBar}
      </>
    )
  }

  return (
    <>
      <div data-settings-page="" className={cn('min-h-0 flex-1 overflow-x-hidden overflow-y-auto bg-(--bg-page)', PHONE_FIELDS)}>
        <div className={cn(PAGE_BODY, 'pb-12')}>
          {header}
          <div className="space-y-6 md:space-y-8">{body}</div>
        </div>
      </div>

      {saveBar}
    </>
  )
}

/**
 * Page title, description and actions. Exported for pages that cannot use the
 * full shell (editors with their own sub-header).
 *
 * On phones the overlay header already names the section, so the title is
 * kept for screen readers only there.
 */
function SettingsPageHeader({
  title,
  description,
  actions,
}: {
  title: string
  description?: ReactNode
  actions?: ReactNode
}) {
  return (
    <header className="flex flex-col gap-3 pt-5 pb-6 sm:flex-row sm:items-start sm:gap-6 md:pt-8 md:pb-7">
      <div className="min-w-0 flex-1">
        <h1 className={cn('max-md:sr-only', TEXT.pageTitle)}>{title}</h1>
        {description && (
          <div className={cn('max-w-prose md:mt-1.5', TEXT.body)}>{description}</div>
        )}
      </div>
      {actions && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 select-none">{actions}</div>
      )}
    </header>
  )
}

// ── Loading / error states ────────────────────────────────────────────────

/**
 * Shape-matched skeleton rather than a spinner, so the layout does not shift
 * when the real sections land.
 */
export function SettingsSkeleton({ label = 'Loading settings' }: { label?: string }) {
  return (
    <div className="oa-fade-in-late space-y-6 md:space-y-8" role="status" aria-label={label}>
      {[0, 1].map((i) => (
        <div key={i} className="space-y-3">
          <Skeleton className="h-3 w-32" />
          <div className="overflow-hidden rounded-surface border border-(--color-border-subtle) bg-(--bg-card)">
            <div className="space-y-3 px-4 py-4">
              <Skeleton className="h-3 w-1/3" />
              <Skeleton className="h-9 w-full" />
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}

/** A list still loading (providers, extensions, keys, plugins): its rows, two lines each, in its card. */
export function SettingsListSkeleton({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <SectionCard className="oa-fade-in-late">
      <SettingsListSkeletonRows label={label} rows={rows} />
    </SectionCard>
  )
}

/** The same rows, for a list whose card is already drawn (a `PanelSection`). */
export function SettingsListSkeletonRows({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div role="status" aria-label={label} className="divide-y divide-(--color-border-subtle)">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex min-h-14 flex-col justify-center gap-1.5 px-4 py-3">
          <Skeleton className="h-3.5 w-40" />
          <Skeleton className="h-3 w-64 max-w-full" />
        </div>
      ))}
    </div>
  )
}

/**
 * The one failed load in Settings (DESIGN.md → Rulebook 10): "Couldn't load
 * X." with Retry, and the server's own words behind Details.
 */
export function SettingsLoadError({ message, error, onRetry, retrying }: {
  message: string
  error?: unknown
  /** Defaults to refetching every query on the page. */
  onRetry?: () => void
  retrying?: boolean
}) {
  const raw = error == null ? null : errorMessage(error)
  return (
    <div className="space-y-1.5">
      {onRetry
        ? <LoadError message={message} retrying={retrying} onRetry={onRetry} />
        : <RefetchAllLoadError message={message} />}
      {raw && <ErrorDetails of={message.replace(/^Couldn't load /, '').replace(/\..*$/, '')} error={raw} />}
    </div>
  )
}

/** A failed load whose Retry refetches every query on screen. */
function RefetchAllLoadError({ message }: { message: string }) {
  const queryClient = useQueryClient()
  return <LoadError message={message} onRetry={() => { void queryClient.refetchQueries({ type: 'active' }) }} />
}

function SettingsError({ error }: { error: unknown }) {
  return <SettingsLoadError message="Couldn't load these settings." error={error} />
}
