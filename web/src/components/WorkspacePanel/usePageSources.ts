/**
 * Which open .html files are read as source now; the others show their page.
 * A file opened from a link or a list shows its page again, and a link to one
 * of its lines (`page.html:40`) its source, where the line is.
 */
import { useCallback, useEffect, useState } from 'react'
import { useFileRevealStore } from '@/stores/useFileRevealStore'

export function usePageSources() {
  const [asSource, setAsSource] = useState<ReadonlySet<string>>(new Set())
  const showSource = useCallback((path: string) => setAsSource((prev) => new Set(prev).add(path)), [])
  const showPage = useCallback((path: string) => {
    // Opened for a line that is still to be shown.
    if (useFileRevealStore.getState().request?.path === path) return
    setAsSource((prev) => (prev.has(path) ? new Set([...prev].filter((item) => item !== path)) : prev))
  }, [])
  const revealing = useFileRevealStore((s) => s.request?.path ?? null)
  useEffect(() => {
    if (revealing) showSource(revealing)
  }, [revealing, showSource])
  return { asSource, showPage, showSource }
}
