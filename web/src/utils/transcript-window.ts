/**
 * The transcript's draw window: which rows of a long chat are in the page.
 *
 * Rows near the screen are drawn; rows far from it are replaced by one empty
 * box above and one below, each as tall as the rows it stands for. Every row
 * that is left out once drawn keeps its measured height (``measureStrides``),
 * so scrolling back to it lands where it was. A list that starts afresh (a
 * chat opening) draws only the rows near where the reader is put
 * (``startRange``); the rows it leaves out are boxes of an estimated height
 * until they are first drawn, and the reader's place is held as they are.
 * A row is drawn once it comes within ``keep`` px of the screen and dropped
 * only once it is past ``drop`` px, so a reader scrolling back and forth
 * does not draw and drop the same rows each frame.
 *
 * Heights are *strides*: from a row's top to the next row's top, so the gap
 * between rows is counted once. A box standing for rows ``[a, b)`` is their
 * strides less one gap, since the box gets the gap of the list itself.
 *
 * Pure functions over plain numbers; ``AgentView/useTranscriptWindow`` reads
 * the page and applies the result.
 */

/** The drawn rows, ``[first, last)`` into the row list. */
export interface WindowRange {
  first: number
  last: number
}

/** Where the drawn rows are, in px from the top of the scroller's view. */
export interface WindowView {
  /** Top of each drawn row, in order (``last - first`` entries). */
  tops: readonly number[]
  /** Bottom of the last drawn row. */
  bottom: number
  /** The view's height. */
  height: number
}

export interface WindowMargins {
  /** Rows within this many px of the view are drawn. */
  keep: number
  /** Drawn rows further than this many px from the view are dropped. */
  drop: number
}

/** What the window measured: strides by row key, and the gap between rows. */
export interface WindowMeasures {
  strides: Map<string, number>
  gap: number
  /**
   * The average as of the last range change, which the boxes are drawn with:
   * a box that followed the live average would change height on any render.
   */
  estimate?: number
}

/** A stride for a row never drawn: the measured average, or this before any. */
const FALLBACK_STRIDE = 200

export function averageStride(measures: WindowMeasures): number {
  if (measures.strides.size === 0) return FALLBACK_STRIDE
  let sum = 0
  for (const stride of measures.strides.values()) sum += stride
  return sum / measures.strides.size
}

/**
 * Record the strides of the drawn rows. ``heights`` are their own heights,
 * which give the gap; the last row's stride is its height plus the gap.
 */
export function measureStrides(keys: readonly string[], range: WindowRange, view: WindowView, heights: readonly number[], measures: WindowMeasures): void {
  const count = range.last - range.first
  if (count <= 0 || view.tops.length !== count || heights.length !== count) return
  if (count > 1) {
    const gap = view.tops[1] - view.tops[0] - heights[0]
    if (Number.isFinite(gap) && gap >= 0) measures.gap = gap
  }
  for (let j = 0; j < count; j++) {
    const stride = j + 1 < count ? view.tops[j + 1] - view.tops[j] : heights[j] + measures.gap
    if (Number.isFinite(stride) && stride >= 0) measures.strides.set(keys[range.first + j], stride)
  }
}

/** The height of the box standing for rows ``[from, to)``; 0 when it is empty. */
export function spacerHeight(keys: readonly string[], from: number, to: number, measures: WindowMeasures): number {
  if (to <= from) return 0
  const estimate = measures.estimate ?? averageStride(measures)
  let sum = 0
  for (let i = from; i < to; i++) sum += measures.strides.get(keys[i]) ?? estimate
  return Math.max(0, sum - measures.gap)
}

/**
 * The rows to draw next. Rows are placed from the drawn ones outwards by
 * their strides; those within ``keep`` of the view must be drawn, and drawn
 * rows stay until they are past ``drop``. ``pinEnd`` (following the live end)
 * keeps every row through the last drawn.
 */
export function nextRange(
  keys: readonly string[],
  range: WindowRange,
  view: WindowView,
  margins: WindowMargins,
  measures: WindowMeasures,
  pinEnd = false,
): WindowRange {
  const n = keys.length
  const count = range.last - range.first
  if (n === 0) return { first: 0, last: 0 }
  if (count <= 0 || view.tops.length !== count) return range
  const estimate = averageStride(measures)
  const stride = (i: number) => measures.strides.get(keys[i]) ?? estimate
  const top = (i: number): number => {
    if (i >= range.first && i < range.last) return view.tops[i - range.first]
    if (i < range.first) {
      let y = view.tops[0]
      for (let k = range.first - 1; k >= i; k--) y -= stride(k)
      return y
    }
    let y = view.bottom + measures.gap
    for (let k = range.last; k < i; k++) y += stride(k)
    return y
  }
  const keepTop = -margins.keep
  const keepBottom = view.height + margins.keep

  // The rows within ``keep`` of the view, by one walk from the top.
  let lo = -1
  let hi = n
  let y = top(0)
  for (let i = 0; i < n; i++) {
    const end = y + stride(i)
    if (lo < 0 && end > keepTop) lo = i
    if (y >= keepBottom) {
      hi = i
      break
    }
    y = end
  }
  if (lo < 0) lo = n - 1
  hi = Math.max(hi, lo + 1)

  // Grow to what must be drawn; shrink to it only once the drawn rows reach
  // past ``drop``.
  let first = range.first
  if (lo < first) first = lo
  else if (lo > first && view.tops[0] < -margins.drop) first = lo
  let last = range.last
  if (pinEnd) last = n
  else if (hi > last) last = hi
  else if (hi < last && view.bottom > view.height + margins.drop) last = hi
  if (first >= last) return { first: lo, last: hi }
  return { first, last }
}

/** Most rows drawn at once when many land above the first: 80 in one commit cost a 70-80 ms frame. */
const LANDED_ROWS = 16

/**
 * The range after the row list changed: drawn rows stay drawn by key, and
 * rows added at an edge that was drawn are drawn, above it only the nearest
 * ``LANDED_ROWS`` (the rest come in as the reader nears them). A list that starts afresh (it was empty, or none of
 * its drawn rows are left) gets ``start``'s range, by default every row.
 */
export function reconcileRange(
  prev: readonly string[],
  next: readonly string[],
  range: WindowRange,
  start: (n: number) => WindowRange = (n) => ({ first: 0, last: n }),
): WindowRange {
  const n = next.length
  if (n === 0) return { first: 0, last: 0 }
  if (prev.length === 0 || range.last <= range.first) return start(n)
  if (prev === next) return range
  const index = new Map<string, number>()
  next.forEach((key, i) => index.set(key, i))
  let first = -1
  for (let i = range.first; i < range.last && first < 0; i++) first = index.get(prev[i]) ?? -1
  let last = -1
  for (let i = range.last - 1; i >= range.first && last < 0; i--) last = (index.get(prev[i]) ?? -2) + 1
  if (first < 0 || last <= 0) return start(n)
  // Rows that arrived at a drawn edge are drawn with it.
  if (range.first === 0) first = Math.max(0, first - LANDED_ROWS)
  if (range.last === prev.length) last = n
  return first < last ? { first, last } : start(n)
}

/**
 * The rows a fresh list draws first: outwards from row ``near`` (where the
 * reader left off), or up from the end when it is null, until ``px`` of
 * height is drawn each way. Rows never drawn count as the average stride.
 */
export function startRange(keys: readonly string[], measures: WindowMeasures, near: number | null, px: number): WindowRange {
  const n = keys.length
  const from = near !== null && near >= 0 && near < n ? near : n
  const estimate = averageStride(measures)
  const stride = (i: number) => measures.strides.get(keys[i]) ?? estimate
  let first = from
  let last = from === n ? n : from + 1
  for (let sum = 0; first > 0 && sum < px; ) sum += stride(--first)
  if (from < n) for (let sum = 0; last < n && sum < px; ) sum += stride(last++)
  return { first, last }
}
