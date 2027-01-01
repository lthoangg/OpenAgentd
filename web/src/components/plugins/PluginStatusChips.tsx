/**
 * Compact status chips contributed by enabled plugins (`contributes.statusItems`).
 * Renders nothing when no plugin declares status items (`DESIGN.md` → Empty things take no room).
 */
import { usePluginContributionsQuery } from '@/queries/usePluginContributionsQuery'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { PluginIcon } from './plugin-icon'
import { openPluginPanel } from './open-plugin-panel'
import { runPluginCommand } from './run-plugin-command'

export interface PluginStatusChipsProps {
  workspace: string | null
  sessionId: string | null
}

function toneDotClass(tone: string | null): string | null {
  if (tone === 'ok' || tone === 'success') return 'bg-(--accent-green-text)'
  if (tone === 'warn' || tone === 'warning') return 'bg-(--accent-orange-text)'
  if (tone === 'error') return 'bg-(--color-error)'
  if (tone === 'info') return 'bg-(--color-text-muted)'
  return null
}

export function PluginStatusChips({ workspace, sessionId }: PluginStatusChipsProps) {
  const { data } = usePluginContributionsQuery()
  const plugins = data?.plugins ?? []
  const entries = plugins.flatMap((contribution) =>
    (contribution.status_items ?? []).map((item) => ({ contribution, item })),
  )
  if (entries.length === 0) return null

  return (
    <div className="flex items-center gap-1" data-testid="plugin-status-chips">
      {entries.map(({ contribution, item }) => {
        const dot = toneDotClass(item.tone)
        const clickable = Boolean(item.command || item.panel)
        const label = item.label ?? item.title
        const handleClick = () => {
          if (item.command) {
            void runPluginCommand(contribution, item.command, { workspace, sessionId })
          } else if (item.panel) {
            const panel = contribution.panels.find((p) => p.id === item.panel)
            if (panel) {
              openPluginPanel({ plugin: contribution.plugin, panel: panel.id, title: panel.title, icon: panel.icon, placement: panel.placement })
            }
          }
        }
        return (
          <Button
            key={`${contribution.plugin}:${item.id}`}
            type="button"
            variant="quiet"
            size="sm"
            disabled={!clickable}
            onClick={clickable ? handleClick : undefined}
            title={item.tooltip ?? label}
            className={cn(
              'h-6 gap-1.5 rounded-full px-2 text-xs text-(--color-text-muted) hover:text-(--color-text)',
              !clickable && 'cursor-default opacity-100',
            )}
          >
            {dot && <span className={cn('size-1.5 shrink-0 rounded-full', dot)} aria-hidden="true" />}
            {item.icon && <PluginIcon name={item.icon} className="size-3 shrink-0" />}
            <span className="max-w-28 truncate">{label}</span>
          </Button>
        )
      })}
    </div>
  )
}
