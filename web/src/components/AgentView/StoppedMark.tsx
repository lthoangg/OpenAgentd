/**
 * The line a stopped turn ends on: "Stopped", and on the session's last
 * turn **Resume**, which sends "Continue" as the phone's Stopped toast does.
 * The server marks any cancelled turn (the user's Stop, a lead stopping its
 * subagent, a force stop), so the line does not say who stopped it.
 */
import { Square } from 'lucide-react'
import { deliverFromComposer } from '@/components/AgentChatView/heldMessages'
import { useAgentStore } from '@/stores/useAgentStore'

export function StoppedMark({ resumable }: { resumable: boolean }) {
  const workspace = useAgentStore((s) => s._workspace)
  return (
    <div role="note" aria-label="Stopped" className="flex items-center gap-1.5 text-xs text-(--color-text-muted)">
      <Square size={12} aria-hidden="true" className="shrink-0 fill-current" />
      <span>Stopped</span>
      {resumable && workspace && (
        <>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            onClick={() => { void deliverFromComposer(workspace, null, { content: 'Continue' }) }}
            className="relative touch-hit rounded-control font-semibold text-(--color-text) hover:underline pointer-coarse:min-h-10"
          >
            Resume
          </button>
        </>
      )}
    </div>
  )
}
