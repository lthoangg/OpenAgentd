/**
 * ⌘J (redesign 5.5): the next chat in Needs you, from any project, landing on
 * its question. Pressed again it moves on through the list and wraps.
 */
import { useRouter } from '@tanstack/react-router'

import { openNextNeedsYou } from '@/lib/desktop-commands'
import { appShortcut, useShortcuts } from '@/lib/keyboard/hooks'

export function useNextNeedsYouShortcut(): void {
  const router = useRouter()
  useShortcuts([appShortcut('nextNeedsYou', () => { openNextNeedsYou(router) })])
}
