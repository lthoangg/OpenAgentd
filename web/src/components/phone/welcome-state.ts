import { defineMachine } from '@/utils/machine'

/**
 * The new device's first screen and what follows it (``ServersScreen``):
 * once a device that showed its first screen is in the account, the
 * Computers screen says once where its computers are ("You're all set").
 *
 * It follows the screen: ``shown`` while the first screen is up, ``joined``
 * when it has gone and the account is connected. The screen moves it in
 * render when they disagree, so the line is there on the first frame.
 */
export type Welcome = { kind: 'none' } | { kind: 'welcome' } | { kind: 'all_set' }

export type WelcomeEvent = { type: 'shown' } | { type: 'joined' }

export const NO_WELCOME: Welcome = { kind: 'none' }

const welcome = (): Welcome => ({ kind: 'welcome' })

export const welcomeMachine = defineMachine<Welcome, WelcomeEvent>('first screen', {
  none: { shown: welcome },
  welcome: { joined: () => ({ kind: 'all_set' }) },
  // Signed out and back to the first screen: it says so again after the next join.
  all_set: { shown: welcome },
})

export const welcomeStep = (s: Welcome, e: WelcomeEvent): Welcome => welcomeMachine.transition(s, e)

/** The event the first screen's state calls for, or ``null`` when they agree. */
export function welcomeEvent(s: Welcome, showing: boolean, connected: boolean): WelcomeEvent | null {
  if (showing) return s.kind === 'welcome' ? null : { type: 'shown' }
  return s.kind === 'welcome' && connected ? { type: 'joined' } : null
}
