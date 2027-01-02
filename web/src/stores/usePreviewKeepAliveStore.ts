/**
 * What `PreviewKeepAlive` (app root) needs to hear from elsewhere in the app:
 * the server's list of agent pages changed, and, for a server from before the
 * agent had pages of its own, which previews a Preview tab shows.
 */
import { create } from 'zustand'

interface PreviewKeepAliveState {
  /** Bumped when the server announces a change to its agent pages (`preview_agent_pages`). */
  serverPagesVersion: number
  serverPagesChanged: () => void
  /** The preview id each mounted `PreviewTabView` shows, by a per-instance token. */
  shown: Record<string, string>
  setShown: (token: string, previewId: string | null) => void
  reset: () => void
}

export const usePreviewKeepAliveStore = create<PreviewKeepAliveState>((set) => ({
  serverPagesVersion: 0,
  serverPagesChanged: () => set((state) => ({ serverPagesVersion: state.serverPagesVersion + 1 })),
  shown: {},
  setShown: (token, previewId) =>
    set((state) => {
      const { [token]: _old, ...shown } = state.shown
      return { shown: previewId ? { ...shown, [token]: previewId } : shown }
    }),
  reset: () => set({ serverPagesVersion: 0, shown: {} }),
}))
