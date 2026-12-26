/** Where transcript rows are in the page, for the view hold and prompt jumps. */
import { firstBlockInView, savedAnchorId } from '@/hooks/transcript-scroll/saved-scroll-position'
import type { TurnItem } from '@/utils/turns'

/** ``el``'s top in the scroller's content, which scrolling does not change. */
export function contentTop(root: HTMLElement, el: HTMLElement): number {
  return el.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop
}

/**
 * The first thing the reader can see from its top: the block at the top of
 * the view when it starts there, else the first part of it that does (a
 * paragraph under an image that is scrolled away). With no such part, the
 * innermost one across the top edge.
 */
export function readingElement(root: HTMLElement): { el: HTMLElement; block: HTMLElement } | null {
  const block = firstBlockInView(root)
  if (!block) return null
  const viewTop = root.getBoundingClientRect().top
  let el = block
  for (let depth = 0; depth < 12 && el.getBoundingClientRect().top < viewTop; depth++) {
    const inner = Array.from(el.children).find((child): child is HTMLElement => {
      if (!(child instanceof HTMLElement)) return false
      const box = child.getBoundingClientRect()
      return box.height > 0 && box.bottom > viewTop
    })
    if (!inner) break
    el = inner
  }
  return { el, block }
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
