import { defineMachine } from '@/utils/machine'

/**
 * A settings page's Save (``useSettingsDraft``): idle, or a save on its
 * way. While it saves, a newer server snapshot does not replace the draft
 * being saved, and a second Save (⌘S twice in one frame) is refused.
 */
export type DraftSave = { kind: 'idle' } | { kind: 'saving' }

export type DraftSaveEvent = { type: 'save' } | { type: 'saved' } | { type: 'failed' }

export const DRAFT_IDLE: DraftSave = { kind: 'idle' }

export const draftSaveMachine = defineMachine<DraftSave, DraftSaveEvent>('settings draft save', {
  idle: { save: () => ({ kind: 'saving' }) },
  saving: { saved: () => DRAFT_IDLE, failed: () => DRAFT_IDLE },
})
