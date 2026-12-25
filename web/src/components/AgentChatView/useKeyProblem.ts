/**
 * A chat whose model's provider is not connected, or refused its saved key,
 * goes to the one strip (``useProblemStripStore``), red:
 * it won't fix itself. Fix in Settings opens Models; Choose model picks
 * another. First-run setup (no provider at all) stays ProviderSetupNotice.
 */
import { useEffect } from 'react'
import { useProblemStripStore } from '@/stores/useProblemStripStore'

export function useKeyProblem(problem: { label: string; model: string; rejected: boolean } | null, { onFix, onChooseModel }: { onFix: () => void; onChooseModel: () => void }) {
  const publish = useProblemStripStore((s) => s.publish)
  const label = problem?.label ?? null
  const model = problem?.model ?? null
  const rejected = problem?.rejected ?? false
  useEffect(() => {
    if (!label || !model) {
      publish('key', null)
      return undefined
    }
    publish('key', {
      severity: 'error',
      text: rejected ? `${label} rejected your saved key, so ${model} can't run.` : `${label} is not connected, so ${model} can't run.`,
      actions: [
        { label: 'Choose model', quiet: true, run: onChooseModel },
        { label: 'Fix in Settings', run: onFix },
      ],
    })
    return () => publish('key', null)
  }, [label, model, rejected, publish, onFix, onChooseModel])
}
