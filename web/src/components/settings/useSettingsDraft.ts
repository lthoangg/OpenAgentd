/**
 * useSettingsDraft — the save contract for every settings page that waits
 * for the save bar (the rule is in `SaveBar.tsx`).
 *
 * Before this hook, settings pages hand-rolled their own draft state and
 * `dirty` comparison, which meant users could not predict whether an edit had
 * stuck.
 *
 * The rebase rule: a draft follows the server snapshot until the user edits
 * it. Equal snapshots never clobber edits, and changed snapshots update the
 * reset baseline without replacing dirty local values.
 *
 * Usage:
 *   const draft = useSettingsDraft({
 *     data,
 *     initial: DEFAULT_FORM,
 *     normalize,
 *     onSave: (value) => updateMut.mutateAsync(value),
 *     successTitle: 'Settings saved',
 *   })
 *   draft.patch({ enabled: true })
 *   <SettingsPage draft={draft}>…</SettingsPage>
 */
import { failureToast } from '@/lib/failure-toast'
import { useCallback, useMemo, useRef, useState } from 'react'

import { useToastStore } from '@/stores/useToastStore'
import { DRAFT_IDLE, draftSaveMachine, type DraftSaveEvent } from './draft-save-state'

interface UseSettingsDraftOptions<T> {
  /** Latest server snapshot. `undefined` while the query is loading. */
  data: T | undefined
  /** Draft value used before the first snapshot arrives. */
  initial: T
  /** Persists the normalized draft and returns the saved snapshot. */
  onSave: (value: T) => Promise<T>
  /**
   * Canonicalizes a value before both the dirty-compare and the save call.
   * Without this, cosmetic differences (untrimmed strings, `undefined` vs
   * missing keys) register as unsaved changes.
   */
  normalize?: (value: T) => T
  /** Maps a raw server snapshot into draft shape, e.g. merging defaults. */
  hydrate?: (data: T) => T
  /** Toast title shown after a successful save. */
  successTitle: string
}

/**
 * The value-independent half of a draft: everything the save bar needs.
 * Split out so `SettingsPage` and `combineDrafts` can accept drafts of any
 * value type without generic variance fights or casts.
 */
export interface DraftControls {
  /** True when the draft differs from the last saved snapshot. */
  dirty: boolean
  /** True when Save should be enabled. */
  canSave: boolean
  /** True while the save request is in flight. */
  isSaving: boolean
  /** Persists the draft; surfaces success/failure as a toast. */
  save: () => Promise<void>
  /** Discards edits and returns to the last saved snapshot. */
  reset: () => void
}

export interface SettingsDraft<T> extends DraftControls {
  /** Current working value. */
  value: T
  /** Replaces the whole draft. */
  set: (next: T | ((prev: T) => T)) => void
  /** Shallow-merges a partial into the draft. */
  patch: (partial: Partial<T>) => void
}

export function useSettingsDraft<T>({
  data,
  initial,
  onSave,
  normalize,
  hydrate,
  successTitle,
}: UseSettingsDraftOptions<T>): SettingsDraft<T> {
  const push = useToastStore((s) => s.push)
  // Save on its way (draft-save-state). A ref, so ⌘S twice in one frame saves
  // once; ``saveView`` mirrors it for drawing and for the rebase below.
  const draftSave = useRef(DRAFT_IDLE)
  const [saveView, setSaveView] = useState(DRAFT_IDLE)
  const moveSave = useCallback((event: DraftSaveEvent) => {
    draftSave.current = draftSaveMachine.transition(draftSave.current, event)
    setSaveView(draftSave.current)
  }, [])
  const isSaving = saveView.kind === 'saving'

  // `source` is the snapshot the draft is based on. Keeping it in the same
  // state object as `value` makes the rebase a single atomic update. `sourceKey`
  // is the serialized form used for change detection.
  const [state, setState] = useState<{
    source: T | undefined
    sourceKey: string | undefined
    value: T
  }>({ source: undefined, sourceKey: undefined, value: initial })

  // Rebase onto a new server snapshot. Compared by serialized *value* rather
  // than object reference: callers frequently derive the snapshot inline
  // (`data ? {...data} : undefined`), which produces a new reference on every
  // render. An identity check would then rebase continuously and discard edits
  // mid-typing, so value comparison is what makes this hook safe to call
  // without memoizing the input.
  const dataKey = data === undefined ? undefined : JSON.stringify(data)
  if (data !== undefined && dataKey !== state.sourceKey) {
    const base = state.source === undefined ? initial : hydrate ? hydrate(state.source) : state.source
    const canonical = (value: T) => JSON.stringify(normalize ? normalize(value) : value)
    const edited = state.source !== undefined && canonical(state.value) !== canonical(base)
    setState({
      source: data,
      sourceKey: dataKey,
      value: edited || isSaving ? state.value : hydrate ? hydrate(data) : data,
    })
  }

  const canon = useCallback(
    (value: T) => (normalize ? normalize(value) : value),
    [normalize],
  )

  const dirty = useMemo(() => {
    if (state.source === undefined) return false
    const base = hydrate ? hydrate(state.source) : state.source
    return JSON.stringify(canon(state.value)) !== JSON.stringify(canon(base))
  }, [state.source, state.value, canon, hydrate])

  const set = useCallback((next: T | ((prev: T) => T)) => {
    setState((prev) => ({
      ...prev,
      value: typeof next === 'function' ? (next as (p: T) => T)(prev.value) : next,
    }))
  }, [])

  const patch = useCallback(
    (partial: Partial<T>) => set((prev) => ({ ...prev, ...partial })),
    [set],
  )

  const reset = useCallback(() => {
    setState((prev) => ({
      ...prev,
      value: prev.source === undefined
        ? initial
        : hydrate
          ? hydrate(prev.source)
          : prev.source,
    }))
  }, [initial, hydrate])

  const save = useCallback(async () => {
    if (!draftSaveMachine.can(draftSave.current, { type: 'save' })) return
    moveSave({ type: 'save' })
    try {
      const saved = await onSave(canon(state.value))
      // Adopt the server's echo as the new baseline so the page reflects any
      // server-side coercion (clamped numbers, dropped empty keys).
      setState((current) => ({
        source: saved,
        // Track the query snapshot separately from the save echo. A stale
        // query must not rebase the just-saved draft back to its old value.
        sourceKey: current.sourceKey,
        value: current.value === state.value ? hydrate ? hydrate(saved) : saved : current.value,
      }))
      push({ tone: 'success', title: successTitle })
      moveSave({ type: 'saved' })
    } catch (err) {
      push(failureToast("Couldn't save", err))
      moveSave({ type: 'failed' })
    }
  }, [onSave, canon, state.value, hydrate, push, successTitle, moveSave])

  return {
    value: state.value,
    set,
    patch,
    dirty,
    // Callers that need validation gating narrow this further; see the
    // Media generation page, where the errors derive from the draft value itself.
    canSave: dirty && !isSaving,
    isSaving,
    save,
    reset,
  }
}

/**
 * Presents several independent drafts as one, so a page that groups multiple
 * settings resources can
 * share a single save bar.
 *
 * Only the groups the user actually edited are saved, which keeps a validation
 * error in an untouched group from blocking an unrelated edit.
 *
 * Returns only the save-bar controls; read and write values through the
 * individual drafts.
 */
export function combineDrafts(drafts: readonly DraftControls[]): DraftControls {
  const editable = drafts.filter((d) => d.dirty)
  return {
    dirty: editable.length > 0,
    // Every group with pending edits must be individually savable.
    canSave: editable.length > 0 && editable.every((d) => d.canSave),
    isSaving: drafts.some((d) => d.isSaving),
    save: async () => {
      await Promise.all(editable.map((d) => d.save()))
    },
    reset: () => drafts.forEach((d) => d.reset()),
  }
}
