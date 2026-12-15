/**
 * The page's own life (``web/src/AGENTS.md`` → State machines): ``live``, or
 * ``leaving`` once it is on its way out.
 *
 * ``leave`` comes from ``pagehide`` and from the app just before it reloads
 * itself (``lib/backend-switch``). Not from ``beforeunload``: a page with
 * unsaved settings cancels that, and after the person picks Stay the page
 * is still live. ``restore`` is a ``pageshow`` from the back/forward cache;
 * ``shown`` is the page becoming visible, which a page that unloaded never
 * does. ``stay`` is the app's own reload not having unloaded the page after
 * a grace period: an unsaved-settings prompt was answered with Stay, which
 * the page cannot observe. Held in ``stores/page-life.ts``.
 */
import { defineMachine } from '@/utils/machine'

export type PageLife = { kind: 'live' } | { kind: 'leaving' }

export type PageLifeEvent =
  | { type: 'leave' }
  | { type: 'restore' }
  | { type: 'shown' }
  | { type: 'stay' }

export const PAGE_LIVE: PageLife = { kind: 'live' }
const LEAVING: PageLife = { kind: 'leaving' }

export const pageLifeMachine = defineMachine<PageLife, PageLifeEvent>('page life', {
  live: {
    leave: () => LEAVING,
    // A first load's pageshow, or a visibility change of a live page: nothing to undo.
    restore: (s) => s,
    shown: (s) => s,
    stay: (s) => s,
  },
  leaving: {
    // pagehide after the app already said it was reloading.
    leave: (s) => s,
    restore: () => PAGE_LIVE,
    shown: () => PAGE_LIVE,
    stay: () => PAGE_LIVE,
  },
})
