import { useSettingsStore } from '@/stores/useSettingsStore'
import { TOOL_CHIP_CLASS } from './chipStyles'
import type { MemoryOutcome } from './memoryResult'

/**
 * Open page beside a finished `memory` call: every page the agent saves to
 * can be seen in Settings → Memory, and edited there.
 */
export function MemoryChips({ outcome }: { outcome: MemoryOutcome }) {
  if (outcome.kind === 'refused' || outcome.kind === 'deleted') return null
  const page = outcome.page
  return (
    <button type="button" onClick={() => useSettingsStore.getState().openSettings('memory', page)} className={TOOL_CHIP_CLASS} aria-label={`Open ${page} in Settings`}>
      Open page
    </button>
  )
}
