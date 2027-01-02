/**
 * The Preview tab's bar: Back, Refresh, the address (its errors in it),
 * Comment, and ⋯ for the rest. A desktop shows it over the page; a phone at
 * the bottom in thumb reach, as Safari does, the address as a full-width pill
 * over its tools. While the page scrolls down a phone's bar shrinks to one
 * line (`slim`) that names the page; a tap on it brings the tools back.
 */
import { ArrowLeft, RefreshCw } from 'lucide-react'
import type { ActionSheetItem } from '@/components/ui/action-sheet'
import { IconButton } from '@/components/ui/icon-button'
import { cn } from '@/lib/utils'
import { BarMenu } from '../WorkspacePanel/BarMenu'
import { CommentTool } from '../WorkspacePanel/CommentTool'
import { PreviewAddress } from './PreviewAddress'
import { addressParts } from './preview-suggestions'

/** A phone's bar tool: 44px and round, a 20px glyph (forced, or the toolbar size wins). */
const PHONE_TOOL_CLASS = 'size-11! rounded-full! [&_svg]:size-5!'

export interface PreviewToolbarProps {
  phone: boolean
  /** The address the tab shows. */
  url: string
  loading: boolean
  /** Why Back cannot go; null when it can. */
  backBlocked: string | null
  onBack: () => void
  onReload: () => void
  errorCount: number
  onShowErrors: () => void
  recent: () => string[]
  mentioned: () => string[]
  onSubmit: (raw: string) => void
  onEdit: () => void
  commentLabel: string
  commentDisabled: boolean
  commenting: boolean
  onComment: () => void
  /** The rest, in ⋯. */
  menuItems: ActionSheetItem[]
  /** A phone's page scrolled down: one line that names the page. */
  slim?: boolean
  onExpand?: () => void
}

export function PreviewToolbar(props: PreviewToolbarProps) {
  const { phone, slim = false } = props
  if (phone && slim) {
    const name = addressParts(props.url).name
    const errors = props.errorCount
    return (
      <button
        type="button"
        data-preview-toolbar="slim"
        aria-label={`Show the preview tools: ${name}${errors ? `, ${errors} ${errors === 1 ? 'error' : 'errors'}` : ''}`}
        onClick={props.onExpand}
        className="order-last flex min-h-8 w-full shrink-0 items-center justify-center gap-2 border-t border-(--color-border-subtle) bg-(--bg-page) px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] text-meta text-(--color-text-muted)"
      >
        <span className="min-w-0 truncate">{name}</span>
        {errors > 0 && (
          <span className="shrink-0 text-(--color-error)">· {errors} {errors === 1 ? 'error' : 'errors'}</span>
        )}
      </button>
    )
  }
  const tool = phone ? PHONE_TOOL_CLASS : undefined
  return (
    // 40px (44px on touch): the address field is 32px (36px on touch), taller than the 28px tool buttons.
    <div
      data-preview-toolbar={phone ? 'bottom' : 'top'}
      className={cn(
        'flex min-h-10 shrink-0 items-center gap-0.5 border-(--color-border-subtle) bg-(--bg-page) px-1 py-1',
        // Safari's bottom bar: the address as a full-width pill on top, the
        // tools spread under it in thumb reach.
        phone ? 'order-last flex-wrap justify-around gap-y-1 border-t px-2 pt-2 pb-[max(0.25rem,env(safe-area-inset-bottom))]' : 'border-b',
      )}
    >
      <IconButton className={tool} label="Back" onClick={props.onBack} disabled={props.backBlocked !== null} disabledReason={props.backBlocked ?? undefined}>
        <ArrowLeft size={16} aria-hidden="true" />
      </IconButton>
      <IconButton className={tool} label="Refresh" onClick={props.onReload}>
        <RefreshCw size={16} aria-hidden="true" />
      </IconButton>
      <PreviewAddress
        url={props.url}
        phone={phone}
        loading={props.loading}
        errorCount={props.errorCount}
        onShowErrors={props.onShowErrors}
        recent={props.recent}
        mentioned={props.mentioned}
        onSubmit={props.onSubmit}
        onEdit={props.onEdit}
      />
      <CommentTool phone={phone} label={props.commentLabel} active={props.commenting} disabled={props.commentDisabled} onClick={props.onComment} />
      <BarMenu label="More preview actions" items={props.menuItems} className={tool} />
    </div>
  )
}
