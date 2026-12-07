import { followsInput } from '@/lib/recent-input'

/**
 * Whether this render follows the person's tap or key press (within a
 * second), so a transition it starts may play; a change data causes snaps.
 *
 * A hook, not a plain call, because the React Compiler keeps a plain call's
 * result from the first render (it has no reactive inputs); a hook's return
 * value is read on every render.
 */
export function useRecentInput(): boolean {
  return followsInput()
}
