import { defineMachine } from '@/utils/machine'

/**
 * Paste address, while a connector's sign-in waits in the browser
 * (``McpSignInWaiting``): the field is closed, open (with why the last
 * address was refused), or the address is on its way to the sign-in.
 */
export type PasteAddress =
  | { kind: 'closed' }
  | { kind: 'pasting'; error: string | null }
  | { kind: 'delivering' }

export type PasteAddressEvent =
  | { type: 'open' }
  | { type: 'submit' }
  | { type: 'delivered' }
  | { type: 'failed'; error: string }

export const PASTE_CLOSED: PasteAddress = { kind: 'closed' }

export const pasteAddressMachine = defineMachine<PasteAddress, PasteAddressEvent>('paste address', {
  closed: { open: () => ({ kind: 'pasting', error: null }) },
  pasting: { submit: () => ({ kind: 'delivering' }) },
  delivering: {
    delivered: () => PASTE_CLOSED,
    failed: (_s, e) => ({ kind: 'pasting', error: e.error }),
  },
})
