/**
 * RunChip — the run deck's "how this message runs" control:
 * ``model · Thinking · Account``. Simple and Full show the same chip: Simple
 * folds the transcript, not the settings the next message runs with.
 *
 * The chip names the model in sans, as a label, not an ID to copy: the
 * ``provider:model`` ID is in mono in the model menu, in the part's
 * accessible name and, from a pointer, in its tooltip. A long name gives up
 * its start and keeps its end (``…sonnet-4-6``), since models differ at the
 * end; a phone shows that end alone. Under 520px the chip stacks into two
 * lines (model, then level and account).
 *
 * On desktop and tablet each part is its own target and opens its own menu
 * above it (run-menus.ts): the model (⌘.), the thinking level (⌘⇧.) and the
 * account. The open overlay's focus names the menu that is open, and the
 * arrow keys and Tab move between them, as in a menu bar. The shared popover
 * keeps each menu inside the window. A phone opens one bottom sheet.
 */
import { useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { ChevronDown } from 'lucide-react'

import { BottomSheet } from '@/components/ui/bottom-sheet'
import type { SheetDetent } from '@/components/ui/_sheet'
import { ModelPart, splitModelTail } from '@/components/ui/model-name'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIsPhone } from '@/hooks/use-is-phone'
import { useIsMobile } from '@/hooks/use-mobile'
import { usePlatform } from '@/hooks/use-platform'
import { APP_SHORTCUTS, shortcutLabel } from '@/lib/app-shortcuts'
import { lazySurface } from '@/lib/lazy-surface'
import { splitModelId, thinkingLevelLabel, thinkingLevelShortLabel } from '@/lib/run-settings'
import { cn } from '@/lib/utils'
import { useUIStore } from '@/stores/useUIStore'
import { isOverlayOpen, runPickerFocusOf, type RunPickerFocus } from '@/stores/overlay-state'
import { runMenuFor, runMenuNeighbour, runMenus } from './run-menus'
import type { RunSettings } from './useRunSettings'

// The menus (search, model lists, accounts) are not on the first screen: they
// load while the app is idle after it starts, or on first open.
const RunPicker = lazySurface(() => import('./RunPicker'), 'RunPicker')
const RunThinkingMenu = lazySurface(() => import('./RunThinkingMenu'), 'RunThinkingMenu')
const RunAccountMenu = lazySurface(() => import('./RunAccountMenu'), 'RunAccountMenu')

/** The phone sheet opens at medium and pulls up to large; a shorter picker just fits its content. */
const SHEET_DETENTS: SheetDetent[] = ['medium', 'large']

/** Each menu's width and accessible name. */
const MENU_CONTENT: Record<RunPickerFocus, { className: string; label: string }> = {
  model: { className: 'w-[min(20rem,calc(100vw-1rem))]', label: 'Model' },
  thinking: { className: 'w-52', label: 'Thinking level' },
  account: { className: 'w-[min(19rem,calc(100vw-1rem))]', label: 'Account' },
}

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

export function RunChip({ settings, disabled = false }: { settings: RunSettings; disabled?: boolean }) {
  const isMobile = useIsMobile()
  // A phone's deck has room for the model's name only: its distinguishing end
  // (``sonnet-4-6``), at 15px, truncating last. The menus and the label have
  // the whole ID.
  const isPhone = useIsPhone()
  const { os } = usePlatform()
  const open = useUIStore((s) => isOverlayOpen(s, 'runPicker'))
  const focus = useUIStore((s) => runPickerFocusOf(s.uiOverlay))
  // The way the keys last stepped between the menus: a step from the model
  // menu may change the model, and with it which menus the run has, so the
  // menu it lands on is resolved here, from the run as it now is.
  const [stepDir, setStepDir] = useState<1 | -1 | null>(null)
  if (!open && stepDir !== null) setStepDir(null)
  const openMenu = open ? runMenuFor(settings, focus, stepDir) : null
  // Focus goes back where it was when the menus opened: the message box
  // after ⌘., the chip when the keyboard reached it first. Opened by a
  // click (focus on the page), the message box.
  const returnTo = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!open) return
    const active = document.activeElement
    returnTo.current = active instanceof HTMLElement && active !== document.body ? active : null
  }, [open])
  const returnFocus = () => {
    const target = returnTo.current
    // Moving to another run menu is not a close: that menu takes the keys.
    if (isOverlayOpen(useUIStore.getState(), 'runPicker')) return null
    returnTo.current = null
    if (target?.isConnected && !target.closest('[data-run-picker]')) return target
    return composerInput()
  }
  const close = () => useUIStore.getState().closeRunPicker()

  const modelId = settings.model?.trim() ? settings.model : null
  const { model } = modelId ? splitModelId(modelId) : { model: 'No model' }
  const menus = runMenus(settings)
  const level = settings.thinkingLevel ? thinkingLevelLabel(settings.thinkingLevel) : null
  // With several accounts the chip always names the one in use.
  const account = settings.inUseAccount?.label ?? null
  const shortcut = shortcutLabel(APP_SHORTCUTS.sessionSettings, os)
  const thinkingShortcut = shortcutLabel(APP_SHORTCUTS.runThinking, os)

  if (isMobile) {
    // The chip is narrow on a phone: it shows the short level name; its label says it whole.
    const meta = [settings.thinkingLevel ? thinkingLevelShortLabel(settings.thinkingLevel) : null, account].filter(Boolean).join(' · ')
    const label = [
      `Model ${modelId ?? 'not set'}`,
      level ? `thinking ${level}` : null,
      account ? `account ${account}` : null,
    ].filter(Boolean).join(', ')
    const ui = useUIStore.getState
    return (
      <>
        <button
          type="button"
          disabled={disabled}
          aria-label={`${label}. Change`}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-run-chip=""
          onClick={() => (open ? close() : ui().openRunPicker('model'))}
          className={cn(
            'relative touch-hit flex h-8 min-w-0 shrink items-center gap-1.5 rounded-full px-2.5 text-xs text-(--color-text-2) transition-colors duration-(--motion-instant)',
            'hover:bg-(--color-fill-hover) hover:text-(--color-text) aria-expanded:bg-(--bg-key) aria-expanded:text-(--color-text)',
            'disabled:cursor-not-allowed disabled:opacity-50',
            'pointer-coarse:h-9',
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
        <BottomSheet open={open} onClose={close} label="Model and thinking" detents={SHEET_DETENTS}>
          <div className="flex flex-col gap-1 px-3 pb-3">
            <h2 className="px-2 pb-2 text-title font-semibold text-(--color-text)">Model</h2>
            <RunPicker settings={settings} onDone={close} onStep={() => {}} touch />
            {menus.includes('thinking') && (
              <div className="border-t border-(--color-border-subtle) pt-1">
                <RunThinkingMenu settings={settings} onDone={close} onStep={() => {}} touch />
              </div>
            )}
            {menus.includes('account') && (
              <div className="border-t border-(--color-border-subtle) pt-1">
                <RunAccountMenu settings={settings} onDone={close} onStep={() => {}} touch />
              </div>
            )}
          </div>
        </BottomSheet>
      </>
    )
  }

  // A part opens its menu; closing it closes the run menus only while it is the one open
  // (moving to another menu closes this popover too, and must not close that one).
  const onOpenChange = (part: RunPickerFocus) => (next: boolean) => {
    const ui = useUIStore.getState()
    if (next) {
      setStepDir(null)
      ui.openRunPicker(part)
    } else if (openMenu === part) ui.closeRunPicker()
  }
  const stepFrom = (part: RunPickerFocus) => (dir: 1 | -1) => {
    setStepDir(dir)
    useUIStore.getState().openRunPicker(runMenuNeighbour(part, dir))
  }

  const partClass = cn(
    // The deck's steps (deck-sizes test): 32px, 28px from md, 36px on touch.
    'relative touch-hit flex h-8 min-w-0 items-center gap-1 rounded-full px-2 transition-colors duration-(--motion-instant) md:h-7 pointer-coarse:h-9',
    'hover:bg-(--color-fill-hover) hover:text-(--color-text) aria-expanded:bg-(--bg-key) aria-expanded:text-(--color-text)',
    'disabled:cursor-not-allowed disabled:opacity-50',
    // Stacked: each line is a target of its own, two in a 36px chip.
    '@max-[520px]:h-4.5 @max-[520px]:px-1.5',
  )
  const showThinking = menus.includes('thinking') || level !== null
  const showAccount = account !== null
  const last: RunPickerFocus = showAccount ? 'account' : showThinking ? 'thinking' : 'model'
  const chevron = <ChevronDown size={12} aria-hidden="true" className="shrink-0 text-(--color-text-muted)" />
  const separator = <span aria-hidden="true" className="px-0.5 text-(--color-text-muted)">·</span>

  const menu = (part: RunPickerFocus, trigger: ReactElement, tooltip?: ReactElement) => (
    <Popover open={openMenu === part} onOpenChange={onOpenChange(part)}>
      {tooltip ? (
        // The wrappers shrink with the part, so the model name still truncates.
        <Tooltip className="min-w-0 shrink">
          <TooltipTrigger className="min-w-0 shrink" render={<PopoverTrigger render={trigger} />} />
          {!open && <TooltipContent side="top">{tooltip}</TooltipContent>}
        </Tooltip>
      ) : <PopoverTrigger render={trigger} />}
      <PopoverContent
        side="top"
        // The chip sits at the right end of the composer: a menu grows left
        // from its part, and the popover keeps it inside the window.
        align="end"
        sideOffset={8}
        role="dialog"
        aria-label={MENU_CONTENT[part].label}
        className={cn(MENU_CONTENT[part].className, 'gap-0 p-1.5')}
        returnFocus={returnFocus}
      >
        {part === 'model' && <RunPicker settings={settings} onDone={close} onStep={stepFrom('model')} />}
        {part === 'thinking' && <RunThinkingMenu settings={settings} onDone={close} onStep={stepFrom('thinking')} />}
        {part === 'account' && <RunAccountMenu settings={settings} onDone={close} onStep={stepFrom('account')} />}
      </PopoverContent>
    </Popover>
  )

  return (
    <div
      data-run-chip=""
      className={cn(
        'flex min-w-0 shrink items-center text-xs text-(--color-text-2) phone:text-subhead',
        '@max-[520px]:max-w-[11rem] @max-[520px]:flex-col @max-[520px]:items-start @max-[520px]:leading-tight',
      )}
    >
      {menu(
        'model',
        <button
          type="button"
          disabled={disabled}
          data-run-chip-part="model"
          aria-label={`Model ${modelId ?? 'not set'}. Change (${shortcut})`}
          aria-haspopup="dialog"
          className={cn(partClass, 'max-w-full')}
        >
          {/* One line, clipped below: ModelPart drops a squeezed start onto
              the hidden second line rather than clip a letter (ui/model-name). */}
          <span data-run-chip-model="" className="flex h-[1lh] min-w-0 max-w-full overflow-y-clip">
            <ModelPart model={model} />
          </span>
          {last === 'model' && chevron}
        </button>,
        <><span className="font-mono">{modelId ?? 'No model'}</span> · Change ({shortcut})</>,
      )}
      {(showThinking || showAccount) && (
        <span className="flex min-w-0 shrink-0 items-center text-(--color-text-muted) @max-[520px]:text-meta">
          <span className="@max-[520px]:hidden">{separator}</span>
          {showThinking && menu(
            'thinking',
            <button
              type="button"
              disabled={disabled}
              data-run-chip-part="thinking"
              aria-label={`Thinking ${level ?? 'Auto'}. Change (${thinkingShortcut})`}
              aria-haspopup="dialog"
              className={partClass}
            >
              <span className="whitespace-nowrap">{level ?? 'Auto'}</span>
              {last === 'thinking' && chevron}
            </button>,
          )}
          {showThinking && showAccount && separator}
          {showAccount && menu(
            'account',
            <button
              type="button"
              disabled={disabled}
              data-run-chip-part="account"
              aria-label={`Account ${account}. Change`}
              aria-haspopup="dialog"
              className={partClass}
            >
              <span className="max-w-[9rem] truncate whitespace-nowrap">{account}</span>
              {chevron}
            </button>,
          )}
        </span>
      )}
    </div>
  )
}
