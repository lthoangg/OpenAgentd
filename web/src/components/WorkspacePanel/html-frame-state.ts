import { defineMachine } from '@/utils/machine'

/**
 * An .html file tab's Rendered view (``HtmlFileFrame``): the workspace's
 * preview listener is opened for the file, then framed.
 *
 * - ``loading``: the listener is on its way (a new file, or Retry).
 * - ``ready``: frame ``src``.
 * - ``failed``: it could not open, with ``message``.
 */
export type HtmlFrame =
  | { kind: 'loading' }
  | { kind: 'ready'; src: string }
  | { kind: 'failed'; message: string }

export type HtmlFrameEvent =
  /** Opening starts: the view's first, another file, or Retry. */
  | { type: 'open' }
  | { type: 'opened'; src: string }
  | { type: 'failed'; message: string }

export const HTML_FRAME_LOADING: HtmlFrame = { kind: 'loading' }

const open = (): HtmlFrame => HTML_FRAME_LOADING

export const htmlFrameMachine = defineMachine<HtmlFrame, HtmlFrameEvent>('html frame', {
  loading: {
    // The view mounts loading and its first open says so again.
    open,
    opened: (_, e) => ({ kind: 'ready', src: e.src }),
    failed: (_, e) => ({ kind: 'failed', message: e.message }),
  },
  ready: { open },
  failed: { open },
})

export const htmlFrameStep = (s: HtmlFrame, e: HtmlFrameEvent): HtmlFrame => htmlFrameMachine.transition(s, e)
