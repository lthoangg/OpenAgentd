/**
 * The Preview tab's toolbar: Back, Forward, Refresh, the address, the size,
 * Comment, the console and Open in your browser. A desktop shows it over the
 * page; a phone puts it at the bottom in thumb reach, as Safari does, the
 * address as a full-width pill over its tools, the rarer tools in ⋯. While
 * the page scrolls down a phone's bar shrinks to one line (`slim`) that
 * names the page; a tap on it brings the tools back.
 */
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  MessageSquare,
  MoreHorizontal,
  MousePointerClick,
  RefreshCw,
  RotateCw,
  Smartphone,
  SquareTerminal,
} from 'lucide-react'
import { Button, buttonVariants } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { Dropdown, DropdownItem } from '@/components/ui/menu/dropdown'
import { IconButton } from '@/components/ui/icon-button'
import { cn } from '@/lib/utils'
import { DEVICE_PRESETS, type DevicePreset, devicePreset } from './devices'
import { PreviewAddress } from './PreviewAddress'
import { addressParts } from './preview-suggestions'

/** A phone's bar tool: 44px and round, a 20px glyph (forced, or the toolbar size wins). */
const PHONE_TOOL_CLASS = 'size-11! rounded-full! [&_svg]:size-5!'

export interface PreviewToolbarProps {
  phone: boolean
  workspace: string
  /** The address the tab shows. */
  url: string
  loading: boolean
  /** Back and Forward work (the page's script answers and the page is up). */
  canNavigate: boolean
  /** Why Back or Forward cannot go, when they cannot. */
  navReason: (dir: 'back' | 'forward') => string
  onHistory: (dir: -1 | 1) => void
  onReload: () => void
  errorCount: number
  onShowErrors: () => void
  recent: () => string[]
  mentioned: () => string[]
  onSubmit: (raw: string) => void
  onEdit: () => void
  /** The agent's latest command in this page, shown briefly. */
  agentAction: string | null
  deviceId: DevicePreset['id']
  onDevice: (id: DevicePreset['id']) => void
  /** A fixed size is chosen (not Responsive). */
  fixedSize: boolean
  /** The page's size while the panel resizes, said in the size button. */
  resizingCaption: string | null
  rotated: boolean
  onRotate: () => void
  commentLabel: string
  commentDisabled: boolean
  commenting: boolean
  onComment: () => void
  consoleOpen: boolean
  consoleLabel: string
  onToggleConsole: () => void
  openLabel: string
  openDisabled: boolean
  /** Why Open cannot, when the label does not say it. */
  openDisabledReason?: string
  onOpen: () => void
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
        className="order-last flex min-h-8 w-full shrink-0 items-center justify-center gap-1.5 border-t border-(--color-border-subtle) bg-(--bg-page) px-4 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] text-meta text-(--color-text-muted)"
      >
        <span className="min-w-0 truncate">{name}</span>
        {errors > 0 && (
          <span className="shrink-0 text-(--color-error)">· {errors} {errors === 1 ? 'error' : 'errors'}</span>
        )}
      </button>
    )
  }
  // A phone's bottom bar: thumb-sized 44px round tools with 20px glyphs.
  const tool = phone ? PHONE_TOOL_CLASS : undefined
  const preset = devicePreset(props.deviceId)
  return (
    // 40px (44px on touch): the address field is 32px (36px on touch), taller than the 28px tool buttons.
    <div
      data-preview-toolbar={phone ? 'bottom' : 'top'}
      className={cn(
        // @container: the size label and the agent's name give way by the panel's width, not the window's.
        '@container flex min-h-10 shrink-0 items-center gap-0.5 border-(--color-border-subtle) bg-(--bg-page) px-1 py-1',
        // Safari's bottom bar: the address as a full-width pill on top, the
        // tools spread under it in thumb reach.
        phone ? 'order-last flex-wrap justify-around gap-y-1 border-t px-2 pt-2 pb-[max(0.25rem,env(safe-area-inset-bottom))]' : 'border-b',
      )}
    >
      <IconButton className={tool} label="Back" onClick={() => props.onHistory(-1)} disabled={!props.canNavigate} disabledReason={props.navReason('back')}>
        <ArrowLeft size={14} aria-hidden="true" />
      </IconButton>
      <IconButton className={tool} label="Forward" onClick={() => props.onHistory(1)} disabled={!props.canNavigate} disabledReason={props.navReason('forward')}>
        <ArrowRight size={14} aria-hidden="true" />
      </IconButton>
      <IconButton className={tool} label="Refresh" onClick={props.onReload}>
        <RefreshCw size={14} aria-hidden="true" />
      </IconButton>
      <PreviewAddress
        url={props.url}
        workspace={props.workspace}
        phone={phone}
        loading={props.loading}
        errorCount={props.errorCount}
        onShowErrors={props.onShowErrors}
        recent={props.recent}
        mentioned={props.mentioned}
        onSubmit={props.onSubmit}
        onEdit={props.onEdit}
      />
      {props.agentAction && (
        <Chip role="status" title={`The agent is using this page (${props.agentAction})`}>
          Agent
          <span className="sr-only"> is using this page: {props.agentAction}</span>
        </Chip>
      )}
      <Dropdown
        aria-label="Device size"
        value={props.deviceId}
        onValueChange={(value) => props.onDevice(devicePreset(value).id)}
        align="end"
        dense
        // rounded-md: a 28px control's corner, not the form trigger's.
        // dense: 28px on touch too, so it fits the 32px toolbar.
        // A phone's button is plain like the tools beside it, and takes the
        // pressed keycap fill while a fixed size is chosen: the page is then
        // not at the phone's own width.
        className={phone ? cn('h-11! shrink-0 gap-1 rounded-full! px-3 text-meta [&_svg]:size-5', !props.fixedSize && 'bg-transparent! text-(--color-text-muted)!') : 'h-7 shrink-0 gap-1 rounded-md px-1.5 text-meta'}
        trigger={null}
        // The icon always; the size's name once the panel has room for it.
        renderValue={() => (
          <span className="flex items-center gap-1">
            <Smartphone size={12} aria-hidden="true" />
            {/* Never over the page: the size shows here, in the button, while the panel resizes. */}
            {props.resizingCaption ? (
              <span role="status" className="font-mono tabular-nums">{props.resizingCaption}</span>
            ) : (
              <span className="hidden @lg:inline">{preset.label}</span>
            )}
          </span>
        )}
      >
        {DEVICE_PRESETS.map((p) => (
          <DropdownItem key={p.id} value={p.id}>
            {p.width ? `${p.label} · ${p.width}×${p.height}` : p.label}
          </DropdownItem>
        ))}
      </Dropdown>
      {props.fixedSize && (
        <IconButton className={tool} label={phone && props.rotated ? 'Rotate back' : 'Rotate'} onClick={props.onRotate} pressed={phone ? undefined : props.rotated}>
          <RotateCw size={14} aria-hidden="true" />
        </IconButton>
      )}
      {phone ? (
        <>
          {/* A phone has room for the word (unless Rotate shows): a pointer icon alone did not say what it does. */}
          <Button
            type="button"
            variant="quiet"
            aria-label={props.commentLabel}
            aria-pressed={props.commenting}
            onClick={props.onComment}
            disabled={props.commentDisabled}
            className={cn('h-11! gap-1.5 rounded-full! px-3 text-meta [&_svg]:size-5!', props.commenting && 'bg-(--bg-key) text-(--color-text)')}
          >
            <MessageSquare size={14} aria-hidden="true" />
            {/* With Rotate beside it the row has no room for the word. */}
            {!props.fixedSize && 'Comment'}
          </Button>
          {/* The rarer tools share one menu, so the address keeps room. */}
          <Dropdown
            aria-label="More preview actions"
            align="end"
            dense
            trigger={<MoreHorizontal size={14} aria-hidden="true" />}
            className={cn(buttonVariants({ variant: 'quiet', size: 'icon-dense' }), PHONE_TOOL_CLASS, 'p-0! [&>span]:justify-center [&>svg]:hidden')}
            panelClassName="w-56"
          >
            <DropdownItem onSelect={props.onToggleConsole}>{props.consoleOpen ? 'Hide console' : props.consoleLabel}</DropdownItem>
            <DropdownItem disabled={props.openDisabled} onSelect={props.onOpen}>{props.openLabel}</DropdownItem>
          </Dropdown>
        </>
      ) : (
        <>
          <IconButton label={props.consoleLabel} onClick={props.onToggleConsole} pressed={props.consoleOpen}>
            <SquareTerminal size={14} aria-hidden="true" />
          </IconButton>
          <IconButton label={props.commentLabel} onClick={props.onComment} disabled={props.commentDisabled} pressed={props.commenting}>
            <MousePointerClick size={14} aria-hidden="true" />
          </IconButton>
          {/* A relayed page lives on this app's relay, which another browser cannot use. */}
          <IconButton label={props.openLabel} onClick={props.onOpen} disabled={props.openDisabled} disabledReason={props.openDisabledReason}>
            <ExternalLink size={14} aria-hidden="true" />
          </IconButton>
        </>
      )}
    </div>
  )
}
