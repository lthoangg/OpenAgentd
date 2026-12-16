/**
 * Syncs declarative plugin theme specifications (`ui.setTheme`) from enabled
 * plugins onto the OpenAgentd document root, binds declared Alt+Shift+<Key>
 * shortcuts, and hosts floating plugin popovers (such as Gradient Studio) so
 * theme controls open in one click from anywhere in the app.
 */
import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { usePluginContributionsQuery } from '@/queries/usePluginContributionsQuery'
import { useAgentStore } from '@/stores/useAgentStore'
import type { PluginPanelTabRequest } from '@/stores/usePluginPanelStore'
import { applyPluginTheme, clearPluginTheme, matchPluginThemeShortcut } from '@/lib/plugin-theme'
import { Button } from '@/components/ui/button'
import { PluginIcon } from './plugin-icon'
import { PluginPanelView } from './PluginPanelView'
import { runPluginCommand } from './run-plugin-command'

type FloatingPanel = Omit<PluginPanelTabRequest, 'key'>

export function PluginThemeSync() {
  const { data } = usePluginContributionsQuery()
  const active = (data?.plugins ?? []).find((p) => p.theme != null) ?? null
  const [floating, setFloating] = useState<FloatingPanel | null>(null)

  useEffect(() => {
    applyPluginTheme(active?.theme ?? null)
    return () => {
      clearPluginTheme()
    }
  }, [active])

  useEffect(() => {
    const onFloat = (ev: Event) => {
      const next = (ev as CustomEvent<FloatingPanel>).detail
      if (!next) return
      setFloating((cur) => (cur && cur.plugin === next.plugin && cur.panel === next.panel ? null : next))
    }
    window.addEventListener('oa:plugin-float', onFloat)
    return () => window.removeEventListener('oa:plugin-float', onFloat)
  }, [])

  useEffect(() => {
    if (!active?.theme?.shortcuts && !floating) return undefined
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && floating) {
        setFloating(null)
        return
      }
      if (!active?.theme?.shortcuts) return
      const cmdId = matchPluginThemeShortcut(event, active)
      if (!cmdId) return
      event.preventDefault()
      const state = useAgentStore.getState()
      void runPluginCommand(active, cmdId, {
        workspace: state._workspace,
        sessionId: state.sessionId,
      })
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [active, floating])

  if (!floating) return null

  return (
    <div
      role="dialog"
      aria-label={floating.title}
      data-testid="plugin-floating-panel"
      className="fixed top-12 right-3 z-50 flex h-[min(680px,calc(100dvh-72px))] w-[min(460px,calc(100vw-24px))] flex-col overflow-hidden rounded-xl border border-(--color-border) bg-(--bg-card) shadow-2xl"
    >
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-(--color-border-subtle) px-3">
        <div className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-(--color-text)">
          <PluginIcon name={floating.icon} className="size-3.5 shrink-0" />
          <span className="truncate">{floating.title}</span>
        </div>
        <Button
          type="button"
          variant="quiet"
          size="sm"
          aria-label={`Close ${floating.title}`}
          onClick={() => setFloating(null)}
          className="size-6 p-0 text-(--color-text-muted) hover:text-(--color-text)"
        >
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <PluginPanelView plugin={floating.plugin} panel={floating.panel} title={floating.title} />
      </div>
    </div>
  )
}
