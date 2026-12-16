/**
 * KeyHintsLine: the muted line of keys under the new session's composer
 * (⌘K search, / commands, @ files, ⌘/ all shortcuts), the one place a
 * newcomer can learn they exist without a tour or starter prompts.
 *
 * Shown on the first ``KEY_HINT_VIEWS`` new-session screens of a device
 * (``useDisplayPrefsStore.keyHintViews``), then never again; opening the
 * command palette or the shortcuts sheet ends it early, since the user has
 * found the keys (``useUIStore``). Touch screens have no keys to press: nothing shows and
 * nothing is counted. Whether to show is decided when the screen mounts, so
 * counting the view does not hide the line it counts.
 */
import { useEffect, useState } from 'react'

import { KeyHints } from '@/components/ui/kbd'
import { useShortcutLabel } from '@/lib/keyboard/hooks'
import { hasFinePointer } from '@/lib/pointer'
import { KEY_HINT_VIEWS, useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'

export function KeyHintsLine() {
  const shortcut = useShortcutLabel()
  const [shown] = useState(() => hasFinePointer() && useDisplayPrefsStore.getState().keyHintViews < KEY_HINT_VIEWS)

  useEffect(() => {
    if (shown) useDisplayPrefsStore.getState().countKeyHintView()
  }, [shown])

  if (!shown) return null
  return (
    <KeyHints
      className="justify-center"
      hints={[
        { keys: [shortcut('commandPalette')], label: 'search' },
        { keys: ['/'], label: 'commands' },
        { keys: ['@'], label: 'files' },
        { keys: [shortcut('shortcutsHelp')], label: 'all shortcuts' },
      ]}
    />
  )
}
