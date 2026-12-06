/**
 * A chat whose model's provider is not connected (its key was removed or
 * stopped working) goes to the one strip (``useProblemStripStore``), red:
 * it won't fix itself. Fix in Settings opens Models; Choose model picks
 * another. First-run setup (no provider at all) stays ProviderSetupNotice.
 */
import { useEffect } from 'react'
import { useProblemStripStore } from '@/stores/useProblemStripStore'

export function useKeyProblem(missing: { label: string; model: string } | null, { onFix, onChooseModel }: { onFix: () => void; onChooseModel: () => void }) {
  const publish = useProblemStripStore((s) => s.publish)
  const label = missing?.label ?? null
  const model = missing?.model ?? null
  useEffect(() => {
    if (!label || !model) {
      publish('key', null)
      return undefined
    }
    publish('key', {
      severity: 'error',
      text: `${label} is not connected, so ${model} can't run.`,
      actions: [
        { label: 'Choose model', quiet: true, run: onChooseModel },
        { label: 'Fix in Settings', run: onFix },
      ],
    })
    return () => publish('key', null)
  }, [label, model, publish, onFix, onChooseModel])
}
