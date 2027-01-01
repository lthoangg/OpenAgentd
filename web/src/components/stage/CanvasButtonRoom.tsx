/**
 * The place the Canvas button (AgentChatView/CanvasButton) takes at the end of
 * the chat header, with its count, or of the canvas's strip: it floats over
 * both, so they leave it room.
 */
import { cn } from '@/lib/utils'

export function CanvasButtonRoom({ counts = false }: { counts?: boolean }) {
  return <span aria-hidden="true" data-canvas-button-room="" className={cn('shrink-0', counts ? 'w-15' : 'w-7')} />
}
