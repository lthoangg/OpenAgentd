import { useState } from 'react'
import { useActiveSessionsQuery, usePinnedSessionsQuery } from '@/queries/useSessionsQuery'

/**
 * Whether the phone's Sessions page is still on its first load: the
 * workspace tree, Needs you and Running (one query) and Pinned have not all
 * answered. The page holds its sections and groups until they have, behind
 * the tree's placeholder, so the list does not slide down as each one
 * arrives. It turns false once and stays false: a later refresh or a new
 * section changes the list as it always did.
 */
export function usePageSettling(page: boolean, treePending: boolean): boolean {
  const active = useActiveSessionsQuery()
  const pinned = usePinnedSessionsQuery()
  const pending = treePending || active.isPending || pinned.isPending
  const [settled, setSettled] = useState(false)
  if (!pending && !settled) setSettled(true)
  return page && !settled
}
