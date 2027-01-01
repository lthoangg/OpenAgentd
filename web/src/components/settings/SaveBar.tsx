/**
 * SaveBar — the one way a Settings form is saved.
 *
 * A sticky bar that appears only while the draft is dirty: "Unsaved changes"
 * (or why Save is blocked), Discard…, and Save, which says Saved for a moment
 * before the bar leaves. The bar spans the pane; its
 * words and buttons sit in the page column, so Save lines up with the page's
 * right edge. Settings pages (Memory included) get it from `SettingsPage`;
 * the skill and connector editors render it under their form.
 *
 * The rule, one page one model: a page made only of switches and choices
 * applies each change at once and has no bar (General, Desktop, Workspaces,
 * Plugins); a page with anything typed (a field, an editor) waits for this
 * bar for everything on it, its switches included (Sessions, Image and
 * video, the editors). Adding or removing a list item (a computer,
 * a model account, a workspace group) is an action, not a setting.
 */
import { useLayoutEffect, useRef, useState } from 'react'
import { AnimatePresence, m } from 'framer-motion'

import { Button } from '@/components/ui/button'
import { ActionRow } from '@/components/ui/action-row'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Tooltip, TooltipContent, TooltipTrigger, withShortcut } from '@/components/ui/tooltip'
import { PAGE_BODY, TEXT } from '@/components/settings/tokens'
import type { DraftControls } from '@/components/settings/useSettingsDraft'
import { useJustDone } from '@/components/settings/useJustDone'
import { settingsRoot } from '@/components/settings/settings-root'
import { useReducedMotion } from '@/hooks/useReducedMotion'
import { APP_SHORTCUTS, chordOf } from '@/lib/app-shortcuts'
import { useShortcut, useShortcutHint } from '@/lib/keyboard/hooks'
import { DURATIONS_S, EASINGS } from '@/lib/motion'
import { cn } from '@/lib/utils'

export interface SaveBarProps {
  draft: DraftControls
  onSave: () => void
  /** Why Save is disabled while the draft is dirty, shown in place of "Unsaved changes". */
  saveBlockedReason?: string | null
  /** Save button text; "Create skill" on a new item. */
  saveLabel?: string
  /** Said beside Saved, e.g. when the change takes effect. */
  savedNote?: string
}

/** Save-bar enter/exit. Module scope so framer sees a stable target
 *  reference. Reduced motion fades instead of sliding: the global CSS guard in
 *  index.css only covers CSS transitions, not framer's JS-driven transforms. */
const SAVE_BAR_MOTION = {
  initial: { y: '100%' },
  animate: { y: 0 },
  exit: { y: '100%' },
} as const
const SAVE_BAR_MOTION_REDUCED = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
} as const

export function SaveBar({
  draft,
  onSave,
  saveBlockedReason,
  saveLabel = 'Save',
  savedNote = '',
}: SaveBarProps) {
  const prefersReducedMotion = useReducedMotion()
  const shortcut = useShortcutHint()
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const blocked = !draft.canSave && !draft.isSaving ? saveBlockedReason : null
  const slide = prefersReducedMotion ? SAVE_BAR_MOTION_REDUCED : SAVE_BAR_MOTION
  const save = shortcut('save')
  // A save went through when the draft is clean after one; Discard forgets it.
  const [saved, markSaved] = useJustDone()
  const afterSave = useRef(false)
  useLayoutEffect(() => {
    if (draft.isSaving) afterSave.current = true
    else if (afterSave.current && !draft.dirty) {
      afterSave.current = false
      markSaved()
    }
  }, [draft.isSaving, draft.dirty, markSaved])
  const justSaved = saved && !draft.dirty

  // ⌘S / Ctrl+S saves without hunting for the button, inside Settings only.
  useShortcut(chordOf(APP_SHORTCUTS.save), () => {
    if (!draft.dirty || !draft.canSave) return false
    onSave()
  }, { within: settingsRoot })

  return (
    <AnimatePresence>
      {(draft.dirty || justSaved) && (
        <m.div
          initial={slide.initial}
          animate={slide.animate}
          exit={slide.exit}
          transition={{ duration: prefersReducedMotion ? 0 : DURATIONS_S.fast, ease: EASINGS.out }}
          className="sticky bottom-0 z-20 shrink-0 border-t border-(--color-border-subtle) bg-(--bg-sidebar) py-2"
          role="region"
          aria-label={justSaved ? 'Saved' : 'Unsaved changes'}
        >
          <div data-save-bar-column="" className={cn(PAGE_BODY, 'flex items-center gap-3')}>
          <span className={cn('flex-1', TEXT.hint, blocked && 'text-(--color-error)')} aria-live="polite">
            {blocked || (justSaved ? <><span className="sr-only">Saved. </span>{savedNote}</> : 'Unsaved changes')}
          </span>
          <ActionRow align="end" className="shrink-0">
            {!justSaved && (
              <Button
                variant="quiet"
                onClick={() => setConfirmDiscard(true)}
                disabled={draft.isSaving}
              >
                Discard…
              </Button>
            )}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="primary"
                    onClick={onSave}
                    disabled={!draft.canSave}
                    pending={draft.isSaving}
                    aria-keyshortcuts={save.aria}
                  >
                    {draft.isSaving ? 'Saving…' : justSaved ? 'Saved' : saveLabel}
                  </Button>
                }
              />
              <TooltipContent>{withShortcut(saveLabel, save.label)}</TooltipContent>
            </Tooltip>
          </ActionRow>
          <ConfirmDialog
            open={confirmDiscard}
            onOpenChange={setConfirmDiscard}
            title="Discard changes?"
            description="Your unsaved changes will be lost."
            confirmLabel="Discard changes"
            onConfirm={() => { afterSave.current = false; draft.reset() }}
          />
          </div>
        </m.div>
      )}
    </AnimatePresence>
  )
}
