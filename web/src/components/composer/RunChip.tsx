/**
 * RunChip — the run deck's "how this message runs" control:
 * ``model · Thinking · Account``, and the run picker it opens. Simple and
 * Full show the same chip: Simple folds the transcript, not the settings
 * the next message runs with.
 *
 * The chip names the model in sans, as a label, not an ID to copy: the
 * ``provider:model`` ID is in mono in the picker, in the chip's accessible
 * name and, from a pointer, in its tooltip. A long name gives up its start
 * and keeps its end (``…sonnet-4-6``), since models differ at the end; a
 * phone shows that end alone. Under 520px the chip stacks into two lines
 * (model, then level and account). Desktop and tablet open the picker as a
 * popover over the chip, phones as a bottom sheet. The sheet is the phone's
 * one place for how a message runs: model, thinking and, under them, the
 * Build / Plan mode (gallery page 5); the deck's mode chip still flips it.
 */
import { useLayoutEffect, useRef } from 'react'
import { ChevronDown } from 'lucide-react'

import type { SessionInteractionMode } from '@/api/types'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import type { SheetDetent } from '@/components/ui/_sheet'
import { ModelPart, splitModelTail } from '@/components/ui/model-name'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIsPhone } from '@/hooks/use-is-phone'
import { useIsMobile } from '@/hooks/use-mobile'
import { usePlatform } from '@/hooks/use-platform'
import { APP_SHORTCUTS, shortcutLabel } from '@/lib/app-shortcuts'
import { lazySurface } from '@/lib/lazy-surface'
import { isUnconfiguredModel } from '@/lib/model-readiness'
import { splitModelId, thinkingLevelLabel, thinkingLevelShortLabel } from '@/lib/run-settings'
import { cn } from '@/lib/utils'
import { useUIStore } from '@/stores/useUIStore'
import { isOverlayOpen, runPickerFocusOf } from '@/stores/overlay-state'
import type { RunSettings } from './useRunSettings'

// The picker (search, model lists, accounts) is not on the first screen: it
// loads while the app is idle after it starts, or on first open.
const RunPicker = lazySurface(() => import('./RunPicker'), 'RunPicker')

/** The phone sheet opens at medium and pulls up to large; a shorter picker just fits its content. */
const SHEET_DETENTS: SheetDetent[] = ['medium', 'large']

/** The message box of the composer the chip sits in. */
function composerInput(): HTMLElement | null {
  let el = document.querySelector('[data-run-chip]')?.parentElement ?? null
  while (el) {
    const input = el.querySelector<HTMLElement>('textarea[aria-label="Message input"]')
    if (input) return input
    el = el.parentElement
  }
  return null
}

/** The session's Build / Plan mode, for the phone sheet; absent where nothing sets it. */
export interface RunChipMode {
  value: SessionInteractionMode
  /** A switch queued behind the running turn. */
  pending: boolean
  disabled: boolean
  onChange: (mode: SessionInteractionMode) => void
}

const MODE_OPTIONS: { value: SessionInteractionMode; label: string }[] = [
  { value: 'code', label: 'Build' },
  { value: 'plan', label: 'Plan' },
]

export function RunChip({ settings, disabled = false, mode }: { settings: RunSettings; disabled?: boolean; mode?: RunChipMode }) {
  const isMobile = useIsMobile()
  // A phone's deck has room for the model's name only: its distinguishing end
  // (``sonnet-4-6``), at 15px, truncating last. The picker and the label have
  // the whole ID.
  const isPhone = useIsPhone()
  const { os } = usePlatform()
  const open = useUIStore((s) => isOverlayOpen(s, 'runPicker'))
  const focus = useUIStore((s) => runPickerFocusOf(s.uiOverlay))
  // Focus goes back where it was when the picker opened: the message box
  // after ⌘. (so ⇧Tab flips Build/Plan again), the chip when the keyboard
  // reached it first. Opened by a click (focus on the page), the message box.
  const returnTo = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!open) return
    const active = document.activeElement
    returnTo.current = active instanceof HTMLElement && active !== document.body ? active : null
  }, [open])
  const returnFocus = () => {
    const target = returnTo.current
    returnTo.current = null
    if (target?.isConnected && !target.closest('[data-run-picker]')) return target
    return composerInput()
  }
  const setOpen = (next: boolean) => {
    const ui = useUIStore.getState()
    if (next) ui.openRunPicker('model')
    else ui.closeRunPicker()
  }

  // A new install's agent file holds a placeholder until a model is connected.
  const modelId = isUnconfiguredModel(settings.model) ? null : settings.model
  const { model } = modelId ? splitModelId(modelId) : { model: 'No model' }
  const level = settings.thinkingLevel ? thinkingLevelLabel(settings.thinkingLevel) : null
  // With several accounts the chip always names the one in use.
  const account = settings.inUseAccount?.label ?? null
  // The chip is narrow on a phone: it shows the short level name; its label says it whole.
  const meta = [settings.thinkingLevel ? thinkingLevelShortLabel(settings.thinkingLevel) : null, account].filter(Boolean).join(' · ')
  const shortcut = shortcutLabel(APP_SHORTCUTS.sessionSettings, os)
  const label = [
    `Model ${modelId ?? 'not set'}`,
    level ? `thinking ${level}` : null,
    account ? `account ${account}` : null,
  ].filter(Boolean).join(', ')

  const chip = (
    <button
      type="button"
      disabled={disabled}
      // Its name says what runs (the whole ID) and how to change it.
      aria-label={isMobile ? `${label}. Change` : `${label}. Change (${shortcut})`}
      aria-haspopup="dialog"
      data-run-chip=""
      onClick={isMobile ? () => setOpen(!open) : undefined}
      className={cn(
        'relative touch-hit flex h-8 min-w-0 shrink items-center gap-1.5 rounded-full px-2.5 text-xs text-(--color-text-2) transition-colors duration-(--motion-instant)',
        'hover:bg-(--color-fill-hover) hover:text-(--color-text) aria-expanded:bg-(--bg-key) aria-expanded:text-(--color-text)',
        'focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50',
        'md:h-7 pointer-coarse:h-9',
        // Stacked: two lines in a 36px chip, capped so Send keeps its room.
        '@max-[520px]:h-9 @max-[520px]:max-w-[11rem] @max-[520px]:pr-1.5',
        // A 320px phone (Display Zoom) leaves the chip ~50px: it drops the
        // chevron and some padding so the name keeps a few letters.
        'phone:text-subhead phone:@max-[300px]:px-1.5',
      )}
    >
      <span className="flex min-w-0 items-baseline gap-1.5 leading-tight @max-[520px]:flex-col @max-[520px]:items-start @max-[520px]:gap-0">
        {isPhone ? (
          // Sans on a phone: mono is for code, paths and commands (Phone system).
          <span data-run-chip-model="" className="min-w-0 max-w-full truncate">
            {splitModelTail(model).tail || model}
          </span>
        ) : (
          // One line, clipped below: ModelPart drops a squeezed start onto
          // the hidden second line rather than clip a letter (ui/model-name).
          <span data-run-chip-model="" className="flex h-[1lh] min-w-0 max-w-full overflow-y-clip">
            <ModelPart model={model} />
          </span>
        )}
        {meta && (
          <span className="max-w-full shrink-0 truncate whitespace-nowrap text-(--color-text-muted) @max-[520px]:text-meta">
            <span aria-hidden="true" className="mr-1.5 @max-[520px]:hidden">·</span>
            {meta}
          </span>
        )}
      </span>
      <ChevronDown size={12} aria-hidden="true" className="shrink-0 text-(--color-text-muted) phone:@max-[300px]:hidden" />
    </button>
  )

  if (isMobile) {
    return (
      <>
        {chip}
        <BottomSheet open={open} onClose={() => setOpen(false)} label={mode ? 'Model, thinking and mode' : 'Model and thinking'} detents={SHEET_DETENTS}>
          <div className="px-3 pb-3">
            <RunPicker settings={settings} focus={focus} onDone={() => setOpen(false)} touch />
            {mode && (
              // Headed as the picker's groups (Thinking, Account), on their inset.
              <section aria-labelledby="run-sheet-mode" className="mt-3 flex flex-col gap-2 border-t border-(--color-border-subtle) pt-3">
                <h3 id="run-sheet-mode" className="px-3 text-meta text-(--color-text-subtle)">Mode</h3>
                <SegmentedControl label="Mode" value={mode.value} onChange={mode.onChange} options={MODE_OPTIONS} disabled={mode.disabled} fill />
                {mode.pending && <p className="px-3 text-meta text-(--color-text-muted)">Applies when the current turn finishes</p>}
              </section>
            )}
          </div>
        </BottomSheet>
      </>
    )
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {/* The wrappers shrink with the chip, so the model name still truncates. */}
      <Tooltip className="min-w-0 shrink">
        <TooltipTrigger className="min-w-0 shrink" render={<PopoverTrigger render={chip} />} />
        {!open && (
          <TooltipContent side="top">
            <span className="font-mono">{modelId ?? 'No model'}</span> · Change ({shortcut})
          </TooltipContent>
        )}
      </Tooltip>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        role="dialog"
        aria-label="Model and thinking"
        // Wide enough for a long `provider:model` beside "default" and its
        // check, and for six thinking segments beside their label.
        className="w-[min(30rem,calc(100vw-1rem))] gap-0 p-1.5"
        returnFocus={returnFocus}
      >
        <RunPicker settings={settings} focus={focus} onDone={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  )
}
