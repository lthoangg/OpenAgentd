/**
 * New tab (⌘T): a request for the canvas strip's "Open in canvas" menu.
 *
 * The shell asks (and shows the canvas); the strip opens the menu and takes
 * the request, whether it was on screen or mounts because the canvas was
 * hidden. Taking it on mount is what keeps one ⌘T from opening the menu on
 * every later mount.
 */
import { create } from 'zustand'

export const useDockAddMenuRequest = create<{ pending: boolean }>(() => ({ pending: false }))

export function requestDockAddMenu(): void {
  useDockAddMenuRequest.setState({ pending: true })
}

export function takeDockAddMenuRequest(): void {
  useDockAddMenuRequest.setState({ pending: false })
}
