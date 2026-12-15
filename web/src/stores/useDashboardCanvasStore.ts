/**
 * The Dashboard asking to show one session's canvas (its Plan or Changes)
 * beside it, without leaving the Dashboard.
 *
 * The canvas belongs to the chat that stays mounted under the Dashboard
 * (`routes/cockpit.tsx` keeps the last session there). So the smallest way
 * to show another session's canvas, unchanged, is to make that session the
 * kept one: the cockpit swaps it in while the URL stays /dashboard, and once
 * the chat has loaded it, `DashboardView` opens the asked view through the
 * chat's own handlers and takes the request. Approve, comments and Keep going
 * then work as in the session. Only the store is here: the cockpit (startup
 * code) reads it, the lazy Dashboard writes it.
 */
import { create } from 'zustand'

/** `review`: the canvas's Changes view. */
export type DashboardCanvasView = 'plan' | 'review'

export const useDashboardCanvasStore = create<{ request: { sessionId: string; view: DashboardCanvasView } | null }>(() => ({ request: null }))
