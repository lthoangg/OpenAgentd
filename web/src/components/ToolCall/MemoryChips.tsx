import { useState } from 'react'

import { undoMemoryEdit, ApiValidationError } from '@/api/client'
import { failureToast } from '@/lib/failure-toast'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useToastStore } from '@/stores/useToastStore'
import { TOOL_CHIP_CLASS } from './chipStyles'
import { memoryUndoable, type MemoryOutcome } from './memoryResult'

/**
 * Open page and Undo beside a finished `memory` call: every save the agent
 * makes can be seen in Settings → Memory and taken back from where it
 * shows (an undo works once, while the page is as the save left it).
 */
export function MemoryChips({ outcome, toolCallId }: { outcome: MemoryOutcome; toolCallId: string | undefined }) {
  const push = useToastStore((s) => s.push)
  const [state, setState] = useState<'idle' | 'undoing' | 'undone'>('idle')
  if (outcome.kind === 'refused' || !outcome.page) return null
  const page = outcome.page
  const undo = async () => {
    if (!toolCallId || state !== 'idle') return
    setState('undoing')
    try {
      await undoMemoryEdit(toolCallId)
      setState('undone')
      push({ tone: 'success', title: `Undid the change to ${page}` })
    } catch (err) {
      setState('idle')
      if (err instanceof ApiValidationError && err.status === 404) {
        setState('undone')
        push({ tone: 'info', title: 'Already undone', description: `This change to ${page} was undone before.` })
      } else {
        push(failureToast(`Couldn't undo the change to ${page}`, err))
      }
    }
  }
  return (
    <>
      {outcome.kind !== 'deleted' && (
        <button type="button" onClick={() => useSettingsStore.getState().openSettings('memory', page)} className={TOOL_CHIP_CLASS} aria-label={`Open ${page} in Settings`}>
          Open page
        </button>
      )}
      {memoryUndoable(outcome) && toolCallId && (state === 'undone' ? (
        <span className="ml-2 align-middle text-meta text-(--color-text-muted)" role="status">Undone</span>
      ) : (
        <button type="button" onClick={() => { void undo() }} disabled={state === 'undoing'} className={TOOL_CHIP_CLASS} aria-label={`Undo the change to ${page}`}>
          {state === 'undoing' ? 'Undoing…' : 'Undo'}
        </button>
      ))}
    </>
  )
}
