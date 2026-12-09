import { defineMachine } from '@/utils/machine'

/**
 * The page in a Preview tab's frame (``PreviewTabView``), as far as the tab
 * knows it: whether the page's own script answers (its tools, Back and
 * Forward work), and whether a page is on its way.
 *
 * - ``unknown``: no word from the page yet (a frame not loaded, or one that
 *   replaced the relay's page).
 * - ``answering``: the page's script reported ``ready`` at ``readyAt``;
 *   ``down`` when it is the proxy's "Nothing is running" page.
 * - ``noScript``: a load went by without an answer (no preview script, or a
 *   strict Content-Security-Policy blocked it).
 * - ``relayError``: the relay's own page shows instead (it could not reach
 *   the server); it is replaced, never messaged.
 *
 * ``load`` is the frame's load in the first three:
 *
 * - ``idle``: nothing on its way.
 * - ``loading``: a fresh frame, or the page started to leave; the loading
 *   bar shows until the next ``load`` (or gives up at its cap).
 * - ``judging``: loaded at ``loadedAt``; the page has a grace period to
 *   answer ``hello`` before it counts as having no script.
 *
 * A page that answered keeps its tools while a new frame loads, until the
 * new page answers or is judged. Every event is taken in every state: the
 * page and the frame speak whenever they like, and one that changes nothing
 * returns the state as it was.
 */
export type FrameLoad =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'judging'; loadedAt: number }

export type PreviewPage =
  | { kind: 'unknown'; load: FrameLoad }
  | { kind: 'answering'; down: boolean; readyAt: number; load: FrameLoad }
  | { kind: 'noScript'; load: FrameLoad }
  | { kind: 'relayError' }

export type PreviewPageEvent =
  /** A new frame element (a first load, Refresh, a reload, the app coming back). */
  | { type: 'frameStarted' }
  /** The page started to leave (a link, a form). */
  | { type: 'leaving' }
  /** The frame's ``load`` fired at ``at``; the tab says ``hello``. */
  | { type: 'frameLoaded'; at: number }
  /** The page's script reported ``ready`` at ``at``. */
  | { type: 'ready'; down: boolean; at: number }
  /** The grace after the load at ``loadedAt`` ran out. */
  | { type: 'noAnswer'; loadedAt: number }
  /** The loading bar's cap ran out: a link that turned into a download never loads. */
  | { type: 'loadCapped' }
  /** The relay's page reported why it could not reach the server. */
  | { type: 'relayError' }

const IDLE: FrameLoad = { kind: 'idle' }
const LOADING: FrameLoad = { kind: 'loading' }

export const NO_PAGE: PreviewPage = { kind: 'unknown', load: IDLE }
const RELAY_ERROR: PreviewPage = { kind: 'relayError' }

type WithLoad = Exclude<PreviewPage, { kind: 'relayError' }>
const withLoad = <S extends WithLoad>(s: S, load: FrameLoad): S => (s.load === load ? s : { ...s, load })

/** The same moves for every state that has a frame load. */
const framed = <S extends WithLoad>() => ({
  frameStarted: (s: S) => withLoad(s, LOADING),
  leaving: (s: S) => withLoad(s, LOADING),
  frameLoaded: (s: S, e: { at: number }) => withLoad(s, { kind: 'judging', loadedAt: e.at }),
  // An answer ends the judging; one that comes before the load leaves it loading.
  ready: (s: S, e: { down: boolean; at: number }): PreviewPage => ({
    kind: 'answering',
    down: e.down,
    readyAt: e.at,
    load: s.load.kind === 'judging' ? IDLE : s.load,
  }),
  // Only the newest load is judged: an older load's grace changes nothing.
  noAnswer: (s: S, e: { loadedAt: number }): PreviewPage =>
    s.load.kind === 'judging' && s.load.loadedAt === e.loadedAt ? { kind: 'noScript', load: IDLE } : s,
  // A cap that outlived its loading (the page loaded, or left again) changes nothing.
  loadCapped: (s: S) => (s.load.kind === 'loading' ? withLoad(s, IDLE) : s),
  relayError: () => RELAY_ERROR,
})

export const previewPageMachine = defineMachine<PreviewPage, PreviewPageEvent>('preview page', {
  unknown: framed<Extract<PreviewPage, { kind: 'unknown' }>>(),
  answering: framed<Extract<PreviewPage, { kind: 'answering' }>>(),
  noScript: framed<Extract<PreviewPage, { kind: 'noScript' }>>(),
  relayError: {
    // A fresh frame replaces the relay's page: no word from the new one yet.
    frameStarted: () => ({ kind: 'unknown', load: LOADING }),
    ready: (_, e) => ({ kind: 'answering', down: e.down, readyAt: e.at, load: IDLE }),
    // The relay's page has no script: it neither leaves nor answers, and its
    // own load (before or after its reason) is not judged.
    leaving: (s) => s,
    frameLoaded: (s) => s,
    noAnswer: (s) => s,
    loadCapped: (s) => s,
    relayError: (s) => s,
  },
})

/** The page's script answers: Comment, Back and Forward can work. */
export const pageAnswers = (s: PreviewPage): boolean => s.kind === 'answering'

/** The proxy's "Nothing is running" page: the dev server is not up. */
export const isPageDown = (s: PreviewPage): boolean => s.kind === 'answering' && s.down

/** A load went by without an answer from the page. */
export const inspectorMissing = (s: PreviewPage): boolean => s.kind === 'noScript'

/** A page is on its way: the loading bar shows. */
export const pageLoading = (s: PreviewPage): boolean => s.kind !== 'relayError' && s.load.kind === 'loading'

/** The load being judged, if one is. */
export const judgedLoad = (s: PreviewPage): number | null =>
  s.kind !== 'relayError' && s.load.kind === 'judging' ? s.load.loadedAt : null

/** The page answered at or after ``at`` (a ``hello`` sent then got its reply). */
export const answeredSince = (s: PreviewPage, at: number): boolean => s.kind === 'answering' && s.readyAt >= at
