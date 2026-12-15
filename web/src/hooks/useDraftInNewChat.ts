/**
 * Hand the user from Settings to a new chat: Fix on Settings → Connectors and
 * Skills and Add on the plugin marketplace (`useDraftInNewChat`, a composer
 * already holding text to read and send), and Settings → Memory's "Tell the
 * agent about you" (`useOnboardInNewChat`, the `/onboard` form open). The chat
 * opens in the last workspace, else Chat, after Settings closes so the draft
 * is what shows. Settings holding unsaved edits asks first: nothing happens
 * until the user chooses, and the button is pressed again.
 */
import { useNavigate } from '@tanstack/react-router'

import { startNewSession } from '@/lib/new-session'
import { useChatWorkspace } from '@/queries/useChatWorkspace'
import { useOnboardStore } from '@/stores/useOnboardStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useUIStore } from '@/stores/useUIStore'
import { loadLastWorkspace } from '@/utils/workspace'

/** Close Settings, open a draft, and run `then` with its workspace (null: none known). */
function useNewChat(): (then: (workspace: string | null) => void) => void {
  const navigate = useNavigate()
  const chat = useChatWorkspace()
  return (then) => {
    useSettingsStore.getState().closeSettings()
    if (useSettingsStore.getState().open) return
    const workspace = loadLastWorkspace()?.path ?? chat?.path ?? null
    then(workspace)
    if (!workspace) {
      void navigate({ to: '/' })
      return
    }
    startNewSession({ navigate, workspace })
  }
}

export function useDraftInNewChat(): (text: string) => void {
  const newChat = useNewChat()
  return (text) => newChat((workspace) => {
    if (workspace) useUIStore.getState().requestComposerPrefill(workspace, text)
  })
}

export function useOnboardInNewChat(): () => void {
  const newChat = useNewChat()
  return () => newChat(() => useOnboardStore.getState().show())
}
