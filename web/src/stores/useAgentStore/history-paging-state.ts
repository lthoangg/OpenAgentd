/**
 * Paging older history in (``web/src/AGENTS.md`` → State machines): where the
 * next older page starts, and whether one is on its way.
 *
 * ``cursor`` is the server's ``next_cursor``, or ``null`` once the oldest row
 * is loaded. ``epoch`` names the first page the loaded history hangs from:
 * a reset (a switch to another session) or a newly installed first page (a
 * reload of the same one) moves it on. A page request remembers the epoch
 * and cursor it was sent with, and its answer is applied only while both
 * still hold, so a page fetched for one session never lands in another and
 * a page fetched before a reload never lands above the fresh first page.
 */
import { defineMachine } from '@/utils/machine'
import type { AgentStore } from './types'

export type HistoryPaging =
  | { kind: 'idle'; cursor: string | null; epoch: number }
  | { kind: 'loading'; cursor: string; epoch: number }

export type HistoryPagingEvent =
  /** A switch to another session, or a draft: nothing older to page in yet. */
  | { type: 'reset' }
  /** A first page was installed; ``cursor`` is where its older history starts. */
  | { type: 'installed'; cursor: string | null }
  /** An older page was asked for from the current cursor. */
  | { type: 'request' }
  /** The pages asked for from ``from`` landed; ``cursor`` is where the next one starts. */
  | { type: 'landed'; epoch: number; from: string; cursor: string | null }
  /** The request from ``from`` failed and brought nothing. */
  | { type: 'failed'; epoch: number; from: string }

export const HISTORY_PAGING_START: HistoryPaging = { kind: 'idle', cursor: null, epoch: 0 }

/** The cursor a page asked with only lands while it is still the one being loaded. */
export function isCurrentPage(paging: HistoryPaging, epoch: number, from: string): boolean {
  return paging.kind === 'loading' && paging.epoch === epoch && paging.cursor === from
}

const reset = (s: HistoryPaging): HistoryPaging => ({ kind: 'idle', cursor: null, epoch: s.epoch + 1 })
const installed = (s: HistoryPaging, e: { cursor: string | null }): HistoryPaging => ({ kind: 'idle', cursor: e.cursor, epoch: s.epoch + 1 })

export const historyPagingMachine = defineMachine<HistoryPaging, HistoryPagingEvent>('history paging', {
  idle: {
    reset,
    installed,
    request: (s) => (s.cursor === null ? s : { kind: 'loading', cursor: s.cursor, epoch: s.epoch }),
    // The answer to a request a reset or a reload has since replaced.
    landed: (s) => s,
    failed: (s) => s,
  },
  loading: {
    reset,
    // A reload's first page wins over the older page still on its way.
    installed,
    landed: (s, e) => (isCurrentPage(s, e.epoch, e.from) ? { kind: 'idle', cursor: e.cursor, epoch: s.epoch } : s),
    failed: (s, e) => (isCurrentPage(s, e.epoch, e.from) ? { kind: 'idle', cursor: s.cursor, epoch: s.epoch } : s),
  },
})

/** Older history the server still holds. */
export function hasOlderHistory(paging: HistoryPaging): boolean {
  return paging.cursor !== null
}

/** An older page is on its way in. */
export function isLoadingOlder(paging: HistoryPaging): boolean {
  return paging.kind === 'loading'
}

/** A page may be asked for now: there is older history and none is on its way. */
export function canRequestOlder(paging: HistoryPaging): boolean {
  return paging.kind === 'idle' && paging.cursor !== null
}

export function applyHistoryPaging(draft: Pick<AgentStore, 'historyPaging'>, event: HistoryPagingEvent): void {
  draft.historyPaging = historyPagingMachine.transition(draft.historyPaging, event)
}
