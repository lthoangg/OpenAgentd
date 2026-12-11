/**
 * KeyHintsLine: the muted line of keys under the new session's composer
 * (⌘K search, / commands, @ files, ⌘/ all shortcuts), the one place a
 * newcomer can learn they exist without a tour or starter prompts.
 *
 * Shown on the first ``KEY_HINT_VIEWS`` new-session screens of a device
 * (``useDisplayPrefsStore.keyHintViews``), then never again; opening the
 * command palette or the shortcuts sheet ends it early, since the user has
 * found the keys. Touch screens have no keys to press: nothing shows and
 * nothing is counted. Whether to show is decided when the screen mounts, so
 * counting the view does not hide the line it counts.
 */
import { useEffect, useState } from 'react'

import { KeyHints } from '@/components/ui/kbd'
import { usePlatform } from '@/hooks/use-platform'
import { APP_SHORTCUTS, shortcutLabel } from '@/lib/app-shortcuts'
import { KEY_HINT_VIEWS, useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'
import { useUIStore } from '@/stores/useUIStore'

function isTouchScreen(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
}

export function KeyHintsLine() {
  const { os } = usePlatform()
  const [shown] = useState(() => !isTouchScreen() && useDisplayPrefsStore.getState().keyHintViews < KEY_HINT_VIEWS)
  const overlay = useUIStore((s) => s.uiOverlay.kind)

  useEffect(() => {
    if (shown) useDisplayPrefsStore.getState().countKeyHintView()
  }, [shown])

  useEffect(() => {
    if (shown && (overlay === 'palette' || overlay === 'shortcutsHelp')) useDisplayPrefsStore.getState().endKeyHints()
  }, [shown, overlay])

  if (!shown) return null
  return (
    <KeyHints
      className="justify-center"
      hints={[
        { keys: [shortcutLabel(APP_SHORTCUTS.commandPalette, os)], label: 'search' },
        { keys: ['/'], label: 'commands' },
        { keys: ['@'], label: 'files' },
        { keys: [shortcutLabel(APP_SHORTCUTS.shortcutsHelp, os)], label: 'all shortcuts' },
      ]}
    />
  )
}
