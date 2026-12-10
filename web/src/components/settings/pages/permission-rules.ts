/**
 * Permission rules as the Settings page reads and writes them: the text a
 * rule shows (the backend's ``Subject`` display,
 * ``appv3/crates/core/src/runtime_settings/permissions.rs``), and the rule
 * a form makes.
 */
import type { PermissionAction, PermissionRule } from '@/api/client'

const ACTIONS: readonly PermissionAction[] = ['allow', 'ask', 'deny']

export function actionOf(rule: PermissionRule): PermissionAction | null {
  return ACTIONS.includes(rule.action as PermissionAction) ? (rule.action as PermissionAction) : null
}

const filled = (s: string | null | undefined): string | null => (s && s.trim() ? s.trim() : null)

/** ``shell``, ``shell: git push *``, ``mcp: gmail/send_*``, ``mcp: github/*``, ``patch: deletes``. */
export function ruleText(rule: PermissionRule): string {
  const tool = filled(rule.tool) ?? '(no tool)'
  const server = filled(rule.server)
  if (tool === 'mcp' && server) return `mcp: ${server}/${filled(rule.name) ?? '*'}`
  const command = filled(rule.command)
  if (tool === 'shell' && command) return `shell: ${command}`
  if (tool === 'patch' && rule.deletes) return 'patch: deletes'
  return tool
}

/** What a rule matches, in a few words for the row's second line. */
export function ruleScope(rule: PermissionRule): string | null {
  const tool = filled(rule.tool)
  if (tool === 'mcp' && filled(rule.server) === '*' && !filled(rule.name)) return 'every MCP and plugin tool call'
  if (tool === 'mcp' && filled(rule.server)) return 'MCP calls to this server or tool'
  if (tool === 'mcp') return 'every use of the mcp tool'
  if (tool === 'patch' && rule.deletes) return 'patches that delete or move a file'
  if (tool === 'shell' && filled(rule.command)) return 'each part of a command, split on && || ; | &'
  return null
}

export type RuleForm = {
  tool: string
  command: string
  server: string
  name: string
  deletes: boolean
  action: PermissionAction
}

export const EMPTY_RULE_FORM: RuleForm = { tool: 'shell', command: '', server: '', name: '', deletes: false, action: 'ask' }

/** The rule a form describes, or why it is not one yet. */
export function ruleFromForm(form: RuleForm): { rule: PermissionRule } | { error: string } {
  const tool = form.tool.trim()
  if (!tool) return { error: 'Name a tool.' }
  const rule: PermissionRule = { tool, action: form.action }
  if (tool === 'shell' && form.command.trim()) rule.command = form.command.trim()
  if (tool === 'mcp') {
    const server = form.server.trim()
    const name = form.name.trim()
    if (name && !server) return { error: 'Name the server the tool belongs to, or * for any.' }
    if (server) rule.server = server
    if (name) rule.name = name
  }
  if (tool === 'patch' && form.deletes) rule.deletes = true
  return { rule }
}
