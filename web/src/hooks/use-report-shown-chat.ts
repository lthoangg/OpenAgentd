import { useReportSessionSeen } from '@/hooks/use-report-session-seen'
import { useReportShownSession } from '@/lib/island-setting'
import { useMarkSessionRead } from '@/stores/useUnreadStore'

/**
 * What showing a chat tells the rest of the app. `onScreen` is false while
 * the Dashboard or a phone's list covers it, or while the store still holds
 * the chat just left: it is then neither read nor seen, though the desktop
 * shell is still told which session the window holds.
 */
export function useReportShownChat(sessionId: string | null | undefined, onScreen: boolean): void {
  useMarkSessionRead(onScreen ? sessionId : null)
  useReportSessionSeen(onScreen ? sessionId : null)
  useReportShownSession(sessionId, !onScreen)
}
