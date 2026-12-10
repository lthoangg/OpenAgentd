/**
 * A new chat whose composer already holds `text`, for the user to read and
 * send: Fix on Settings → Connectors and Skills, and Add on the plugin
 * marketplace. It opens in the last workspace, else Chat, and closes
 * Settings so the draft is what shows.
 */
import { useNavigate } from '@tanstack/react-router'

import { startNewSession } from '@/lib/new-session'
import { useChatWorkspace } from '@/queries/useChatWorkspace'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useUIStore } from '@/stores/useUIStore'
import { loadLastWorkspace } from '@/utils/workspace'

export function useDraftInNewChat(): (text: string) => void {
  const navigate = useNavigate()
  const chat = useChatWorkspace()
  return (text) => {
    useSettingsStore.getState().closeSettings()
    const workspace = loadLastWorkspace()?.path ?? chat?.path ?? null
    if (!workspace) {
      void navigate({ to: '/' })
      return
    }
    useUIStore.getState().requestComposerPrefill(workspace, text)
    startNewSession({ navigate, workspace })
  }
}
