/**
 * UsageDockView: Usage as a canvas tab (redesign 5.4), beside the chat it
 * explains. The overview, or one turn under a bar whose back arrow returns
 * to it; the two crossfade at `fast` when one replaces the other
 * (design/motion.md). The overlay (``TelemetryOverlay``) stays for a window
 * with no workspace, where there is no canvas.
 */
import { useNavigate } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTelemetryStore } from '@/stores/useTelemetryStore'
import { TelemetryView } from './TelemetryView'

export function UsageDockView() {
  const navigate = useNavigate()
  const traceId = useTelemetryStore((s) => s.traceId)
  const spanId = useTelemetryStore((s) => s.spanId)
  const stepBack = useTelemetryStore((s) => s.stepBack)
  const backLabel = spanId ? 'Back to the turn' : 'Back to usage'

  return (
    <div
      key={traceId ? 'turn' : 'overview'}
      data-usage-pane={traceId ? 'turn' : 'overview'}
      className="oa-fade-in-fast flex h-full min-h-0 flex-col"
    >
      {traceId && (
        <div className="flex min-h-(--spacing-toolbar) shrink-0 items-center gap-2 border-b border-(--color-border-subtle) px-2">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button type="button" variant="ghost" size="icon-dense" onClick={() => void stepBack()} aria-label={backLabel}>
                  <ArrowLeft size={14} aria-hidden="true" />
                </Button>
              }
            />
            <TooltipContent>{backLabel}</TooltipContent>
          </Tooltip>
          <span className="text-xs font-medium text-(--color-text)">Turn</span>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <TelemetryView onOpenSession={(sessionId) => void navigate({ to: '/$sessionId', params: { sessionId } })} />
      </div>
    </div>
  )
}
