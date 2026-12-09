/** Where transcript rows are in the page, for the view hold and prompt jumps. */
import { savedAnchorId } from '@/hooks/useAutoFollowScroll'
import type { TurnItem } from '@/utils/turns'

/** ``el``'s top in the scroller's content, which scrolling does not change. */
export function contentTop(root: HTMLElement, el: HTMLElement): number {
  return el.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop
}

export function blockElement(root: HTMLElement, id: string): HTMLElement | undefined {
  // Block ids are uuids/hex, safe inside a quoted attribute selector; anything
  // else takes the scan instead of needing CSS.escape.
  if (/^[\w-]+$/.test(id)) return root.querySelector<HTMLElement>(`[data-block-id="${id}"]`) ?? undefined
  return Array.from(root.querySelectorAll<HTMLElement>('[data-block-id]')).find((el) => el.dataset.blockId === id)
}

/** A turn's identity across renders: its first block. */
export function turnKey(item: TurnItem): string {
  return item.kind === 'assistant' ? item.blocks[0]?.id ?? `@${item.startIndex}` : item.block.id
}

/**
 * The turn a session was left scrolled up at (``useAutoFollowScroll`` puts
 * the view back on its block), or null when it follows the end: where the
 * transcript window starts drawing as the chat opens.
 */
export function savedTurnIndex(sessionId: string | undefined, items: readonly TurnItem[]): number | null {
  const id = sessionId ? savedAnchorId(sessionId) : undefined
  if (!id) return null
  const index = items.findIndex((item) => (item.kind === 'assistant' ? item.blocks.some((b) => b.id === id) : item.block.id === id))
  return index >= 0 ? index : null
}
