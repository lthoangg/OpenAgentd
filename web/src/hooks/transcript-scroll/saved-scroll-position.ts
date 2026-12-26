/**
 * Where each session was left scrolled up: the first block in view, its
 * offset from the viewport top and its height. A session left at the bottom has no entry
 * and keeps following. In memory only, like the rest of the view state.
 */
export interface SavedPosition {
  anchorId: string
  offset: number
  height: number
}
export const savedPositions = new Map<string, SavedPosition>()

/** The block a session was left scrolled up at, if it was: the view returns there. */
export function savedAnchorId(sessionId: string): string | undefined {
  return savedPositions.get(sessionId)?.anchorId
}

export function _resetScrollMemoryForTests(): void {
  savedPositions.clear()
}

/** The first ``[data-block-id]`` whose bottom is below the viewport top. */
export function firstBlockInView(root: HTMLElement): HTMLElement | null {
  const blocks = root.querySelectorAll<HTMLElement>('[data-block-id]')
  const top = root.getBoundingClientRect().top
  // Blocks are in document order, so their bottoms only grow: bisect.
  let lo = 0
  let hi = blocks.length - 1
  let found: HTMLElement | null = null
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (blocks[mid].getBoundingClientRect().bottom > top) {
      found = blocks[mid]
      hi = mid - 1
    } else {
      lo = mid + 1
    }
  }
  return found
}

export function findBlock(root: HTMLElement, id: string): HTMLElement | null {
  for (const el of root.querySelectorAll<HTMLElement>('[data-block-id]')) if (el.dataset.blockId === id) return el
  return null
}
