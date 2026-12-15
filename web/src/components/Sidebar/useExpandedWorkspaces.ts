import { useEffect, useState } from 'react'
import { addExpandedPaths, toggleExpandedPath } from './helpers'

/**
 * Which workspace rows are open. Local UI state: it follows the active
 * workspace, and the person can open or fold any other one independently.
 */
export function useExpandedWorkspaces(activeWorkspace: string | null) {
  const [expandedWorkspaces, setExpandedWorkspaces] = useState<Set<string>>(
    () => new Set(activeWorkspace ? [activeWorkspace] : []),
  )
  useEffect(() => {
    if (!activeWorkspace) return
    setExpandedWorkspaces((current) => addExpandedPaths(current, [activeWorkspace]))
  }, [activeWorkspace])

  const toggleWorkspaceExpanded = (path: string) => {
    setExpandedWorkspaces((current) => toggleExpandedPath(current, path))
  }
  return { expandedWorkspaces, setExpandedWorkspaces, toggleWorkspaceExpanded }
}
