import { defineMachine } from '@/utils/machine'

/**
 * What the account's computer rows are doing (``AccountComputerRows``):
 * starting the built-in server that holds the account (desktop, while it
 * is stopped), or opening a computer, and what went wrong last.
 *
 * One request at a time: the rows' Use and Start are off while one runs,
 * and a second press in the same frame finds it running (the rows hold
 * this in a ref).
 */
export type ComputerRows =
  | { kind: 'idle' }
  | { kind: 'starting' }
  | { kind: 'opening'; deviceId: string }
  | { kind: 'failed'; error: string }

export type ComputerRowsEvent =
  | { type: 'start' }
  | { type: 'started' }
  | { type: 'open'; deviceId: string }
  | { type: 'opened' }
  /** The person backed out of the switching screen: the list is as it was. */
  | { type: 'open_cancelled' }
  | { type: 'failed'; error: string }

export const ROWS_IDLE: ComputerRows = { kind: 'idle' }

const start = (): ComputerRows => ({ kind: 'starting' })
const open = (_s: ComputerRows, e: Extract<ComputerRowsEvent, { type: 'open' }>): ComputerRows => ({ kind: 'opening', deviceId: e.deviceId })
const idle = (): ComputerRows => ROWS_IDLE
const failed = (_s: ComputerRows, e: Extract<ComputerRowsEvent, { type: 'failed' }>): ComputerRows => ({ kind: 'failed', error: e.error })

export const computerRowsMachine = defineMachine<ComputerRows, ComputerRowsEvent>('computer rows', {
  idle: { start, open },
  // A new try clears the last failure.
  failed: { start, open },
  starting: { started: idle, failed },
  opening: { opened: idle, open_cancelled: idle, failed },
})

/** The computer being opened, or ``null``. */
export const openingDevice = (s: ComputerRows): string | null => (s.kind === 'opening' ? s.deviceId : null)

export const rowsError = (s: ComputerRows): string | null => (s.kind === 'failed' ? s.error : null)
