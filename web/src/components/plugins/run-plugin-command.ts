/**
 * Runs a plugin's palette command and does what it asked for, in order: a
 * toast, one of its own panels in the Review dock, or text in the composer
 * (never sent: the user reviews and sends it).
 */
import { runPluginCommand as runOnServer, type PluginCommandAction, type PluginContribution } from '@/api/client'
import { failureToast } from '@/lib/failure-toast'
import { requestComposerInsert } from '@/lib/composer/composer-insert'
import { openPluginPanel } from './open-plugin-panel'
import { useToastStore } from '@/stores/useToastStore'

export interface PluginCommandContext {
  workspace: string | null
  sessionId: string | null
}

export async function runPluginCommand(contribution: PluginContribution, commandId: string, context: PluginCommandContext): Promise<void> {
  const toast = useToastStore.getState().push
  const title = contribution.commands.find((c) => c.id === commandId)?.title ?? commandId
  let actions: PluginCommandAction[]
  try {
    actions = (await runOnServer(contribution.plugin, commandId, { workspace: context.workspace, session_id: context.sessionId })).actions
  } catch (err) {
    toast(failureToast(`${title} failed`, err))
    return
  }
  for (const action of actions) {
    if (action.type === 'toast') {
      toast({ tone: action.kind, title: action.message })
    } else if (action.type === 'open_panel') {
      // A plugin opens its own panels only.
      const panel = contribution.panels.find((p) => p.id === action.panel)
      if (!panel) continue
      if (contribution.theme != null) {
        openPluginPanel({ plugin: contribution.plugin, panel: panel.id, title: panel.title, icon: panel.icon, placement: panel.placement }, true)
        continue
      }
      if (!context.workspace) {
        toast({ tone: 'info', title: `Open a workspace to see ${panel.title}` })
        continue
      }
      openPluginPanel({ plugin: contribution.plugin, panel: panel.id, title: panel.title, icon: panel.icon })
    } else if (action.type === 'compose_message') {
      requestComposerInsert(action.text)
    }
  }
}
