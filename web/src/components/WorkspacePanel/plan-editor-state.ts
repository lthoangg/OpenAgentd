import { defineMachine } from '@/utils/machine'

/**
 * The Plan tab's editor (``PlanTabView``): the plan's Markdown, edited here.
 *
 * - ``reading``: the rendered plan shows.
 * - ``editing``: the editor is open on ``draft``. ``baseRevision`` is the
 *   revision it opened on; a newer one on the server is a conflict until the
 *   editor is reopened on it. ``saveError`` is the last save's message.
 * - ``saving``: the save is on its way; Save and Cancel wait for it.
 *
 * The half-written comment is not here: it lives with the review's draft
 * (``plan-comments``), its one owner.
 */
export type PlanEditor =
  | { kind: 'reading' }
  | { kind: 'editing'; draft: string; baseRevision: number; saveError: string | null }
  | { kind: 'saving'; draft: string; baseRevision: number }

export type PlanEditorEvent =
  /** Edit plan: open on the plan's content and revision. */
  | { type: 'edit'; content: string; revision: number }
  | { type: 'type'; draft: string }
  | { type: 'cancel' }
  | { type: 'save' }
  /** The save went through. */
  | { type: 'saved' }
  /** The save failed with a message to show. */
  | { type: 'failed'; message: string }
  /** The plan moved on under the editor (409): the draft stays, with no message of its own (a toast says it). */
  | { type: 'conflict' }

export const READING: PlanEditor = { kind: 'reading' }

export const planEditorMachine = defineMachine<PlanEditor, PlanEditorEvent>('plan editor', {
  reading: {
    edit: (_, e) => ({ kind: 'editing', draft: e.content, baseRevision: e.revision, saveError: null }),
  },
  editing: {
    type: (s, e) => ({ ...s, draft: e.draft }),
    cancel: () => READING,
    save: (s) => ({ kind: 'saving', draft: s.draft, baseRevision: s.baseRevision }),
  },
  saving: {
    // The text box stays live while the save runs; what is typed now is what stays if it fails.
    type: (s, e) => ({ ...s, draft: e.draft }),
    saved: () => READING,
    failed: (s, e) => ({ kind: 'editing', draft: s.draft, baseRevision: s.baseRevision, saveError: e.message }),
    conflict: (s) => ({ kind: 'editing', draft: s.draft, baseRevision: s.baseRevision, saveError: null }),
  },
})

export const planEditorStep = (s: PlanEditor, e: PlanEditorEvent): PlanEditor => planEditorMachine.transition(s, e)

/** The editor is open (editing or saving). */
export const isEditing = (s: PlanEditor): boolean => s.kind !== 'reading'

/** The text in the editor, or ``''`` while the plan is only read. */
export const editorDraft = (s: PlanEditor): string => (s.kind === 'reading' ? '' : s.draft)

/** The last save's message, shown under the editor. */
export const editorError = (s: PlanEditor): string | null => (s.kind === 'editing' ? s.saveError : null)

/** Edits that differ from the plan as it is. */
export const hasUnsavedEdits = (s: PlanEditor, content: string): boolean => isEditing(s) && editorDraft(s) !== content
