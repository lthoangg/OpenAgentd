/**
 * Settings → Permissions: which tool calls run, ask the user first, or are
 * refused (``appv3_core::runtime_settings::permissions``).
 *
 * Each preset keeps its own list and one is in use: switching changes
 * which list applies and loses nothing, so edited Restricted rules come
 * back when it is picked again. Developer starts empty (every call runs,
 * as before rules existed); Ask first asks before running a command,
 * deleting files or sending anything off the computer; Restricted is the
 * same with the shell off. Reset to defaults brings the list in use back
 * to its start. Every change saves at once. Command rules match text, so
 * the page says plainly they are not a sandbox.
 */
import { useId, useState, type FormEvent } from 'react'
import { MoreHorizontal } from 'lucide-react'

import type { PermissionAction, PermissionPreset, PermissionRule, PermissionSettings } from '@/api/client'
import { SettingsPage } from '@/components/settings/SettingsPage'
import { ActionSheet } from '@/components/ui/action-sheet'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Checkbox } from '@/components/ui/checkbox'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Field } from '@/components/ui/field'
import { Collapsible } from '@/components/ui/collapsible'
import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { DisclosureButton } from '@/components/ui/link-row'
import { TEXT } from '@/components/ui/panel-tokens'
import { PanelRow } from '@/components/ui/panel-row'
import { PanelSection } from '@/components/ui/panel-section'
import { SectionCard } from '@/components/ui/section-card'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { useIsPhone } from '@/hooks/use-is-phone'
import { failureToast } from '@/lib/failure-toast'
import { usePermissionSettingsQuery, useUpdatePermissionSettingsMutation } from '@/queries/usePermissionSettingsQuery'
import { useToastStore } from '@/stores/useToastStore'
import { EMPTY_RULE_FORM, actionOf, ruleFromForm, ruleScope, ruleText, type RuleForm } from './permission-rules'

const PRESETS: readonly { value: PermissionPreset; label: string }[] = [
  { value: 'developer', label: 'Developer' },
  { value: 'ask_first', label: 'Ask first' },
  { value: 'restricted', label: 'Restricted' },
]

const PRESET_DESCRIPTION: Record<PermissionPreset, string> = {
  developer: 'Every tool runs without asking. Add rules to ask about or refuse some calls.',
  ask_first: 'Asks before running a command, deleting or moving files, fetching or searching the web, and every connector or plugin tool call. Edits to files run.',
  restricted: 'Shell is off. Deleting or moving files, fetching or searching the web, and every connector or plugin tool call ask you first.',
}

const ACTIONS: readonly { value: PermissionAction; label: string }[] = [
  { value: 'allow', label: 'Allow' },
  { value: 'ask', label: 'Ask' },
  { value: 'deny', label: 'Deny' },
]

function RuleRow({ rule, index, count, problem, unknownTool, busy, onMove, onDelete }: {
  rule: PermissionRule
  index: number
  count: number
  problem: string | null
  unknownTool: boolean
  busy: boolean
  onMove: (from: number, to: number) => void
  onDelete: (index: number) => void
}) {
  const phone = useIsPhone()
  const [sheetOpen, setSheetOpen] = useState(false)
  const action = actionOf(rule)
  const text = ruleText(rule)
  const scope = ruleScope(rule)
  const note = problem ?? (unknownTool ? 'No such tool: this rule matches nothing.' : null)
  return (
    <li data-permission-rule="" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-(--color-border-subtle) px-3 py-2 first:border-t-0 md:px-4">
      <span className="w-10 shrink-0 text-xs text-(--color-text)">
        {action ? ACTIONS.find((a) => a.value === action)?.label : '?'}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <code className={`font-mono text-xs [overflow-wrap:anywhere] ${note ? 'text-(--color-text-muted)' : 'text-(--color-text)'}`}>{text}</code>
        {(note || scope) && <span className={`text-meta ${note ? 'text-(--color-error)' : 'text-(--color-text-muted)'}`}>{note ?? scope}</span>}
      </span>
      {phone ? (
        <IconButton label={`Actions for ${text}`} aria-haspopup="dialog" disabled={busy} className="-mr-2" onClick={() => setSheetOpen(true)}>
          <MoreHorizontal aria-hidden="true" />
        </IconButton>
      ) : (
        // In a narrow window the controls take their own line, so the rule keeps the row's width.
        <span className="flex shrink-0 items-center justify-end gap-1 max-md:basis-full">
          <Button type="button" size="xs" variant="quiet" disabled={busy || index === 0} aria-label={`Move ${text} up`} onClick={() => onMove(index, index - 1)}>↑</Button>
          <Button type="button" size="xs" variant="quiet" disabled={busy || index === count - 1} aria-label={`Move ${text} down`} onClick={() => onMove(index, index + 1)}>↓</Button>
          <Button type="button" size="xs" variant="quiet" disabled={busy} aria-label={`Delete ${text}`} onClick={() => onDelete(index)}>Delete</Button>
        </span>
      )}
      {phone && (
        <ActionSheet
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          title={text}
          items={[
            { id: 'up', label: 'Move up', disabled: index === 0, run: () => onMove(index, index - 1) },
            { id: 'down', label: 'Move down', disabled: index === count - 1, run: () => onMove(index, index + 1) },
            { id: 'delete', label: 'Delete', danger: true, separatorBefore: true, run: () => onDelete(index) },
          ]}
        />
      )}
    </li>
  )
}

function AddRuleForm({ tools, busy, onAdd }: { tools: string[]; busy: boolean; onAdd: (rule: PermissionRule) => Promise<boolean> }) {
  const [form, setForm] = useState<RuleForm>(EMPTY_RULE_FORM)
  const [error, setError] = useState<string | null>(null)
  const ids = { tool: useId(), command: useId(), server: useId(), name: useId(), list: useId() }
  const patch = (next: Partial<RuleForm>) => {
    setForm((f) => ({ ...f, ...next }))
    setError(null)
  }
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const made = ruleFromForm(form)
    if ('error' in made) {
      setError(made.error)
      return
    }
    if (await onAdd(made.rule)) setForm({ ...EMPTY_RULE_FORM, tool: form.tool, action: form.action })
  }
  const tool = form.tool.trim()
  return (
    <form aria-label="Add a rule" onSubmit={(e) => void submit(e)} className="flex flex-col gap-3 p-3 md:px-4">
      <Field label="Tool" htmlFor={ids.tool} hint="A built-in tool's name, such as shell, patch, web or mcp.">
        <Input id={ids.tool} list={ids.list} value={form.tool} autoComplete="off" spellCheck={false} className="font-mono text-xs" onChange={(e) => patch({ tool: e.target.value })} />
        <datalist id={ids.list}>{tools.map((t) => <option key={t} value={t} />)}</datalist>
      </Field>
      {tool === 'shell' && (
        <Field label="Command (optional)" htmlFor={ids.command} hint="* matches any text, e.g. git push *. Empty: every shell command.">
          <Input id={ids.command} value={form.command} autoComplete="off" spellCheck={false} placeholder="git push *" className="font-mono text-xs" onChange={(e) => patch({ command: e.target.value })} />
        </Field>
      )}
      {tool === 'mcp' && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Server (optional)" htmlFor={ids.server} hint="A connector or plugin, or * for any. Empty: every use of mcp.">
            <Input id={ids.server} value={form.server} autoComplete="off" spellCheck={false} placeholder="gmail" className="font-mono text-xs" onChange={(e) => patch({ server: e.target.value })} />
          </Field>
          <Field label="Tool name (optional)" htmlFor={ids.name} hint="* matches any text, e.g. send_*.">
            <Input id={ids.name} value={form.name} autoComplete="off" spellCheck={false} placeholder="send_*" className="font-mono text-xs" onChange={(e) => patch({ name: e.target.value })} />
          </Field>
        </div>
      )}
      {tool === 'patch' && (
        <label className="flex items-center gap-2 text-xs text-(--color-text)">
          <Checkbox checked={form.deletes} onCheckedChange={(deletes) => patch({ deletes })} />
          Only patches that delete or move a file
        </label>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedControl label="Action" value={form.action} onChange={(action) => patch({ action })} options={ACTIONS} />
        <Button type="submit" variant="primary" disabled={busy}>Add rule</Button>
        {error && <span role="alert" className="text-meta text-(--color-error)">{error}</span>}
      </div>
    </form>
  )
}

function Rules({ data, busy, save }: { data: PermissionSettings; busy: boolean; save: (body: { rules: PermissionRule[] }) => Promise<boolean> }) {
  const preset = data.presets[data.preset]
  const rules = preset.rules
  const problems = new Map(preset.problems.map((p) => [p.index, p.message]))
  const known = new Set(data.tools)
  const [adding, setAdding] = useState(false)
  const formId = useId()
  const move = (from: number, to: number) => {
    const next = [...rules]
    const [r] = next.splice(from, 1)
    next.splice(to, 0, r)
    void save({ rules: next })
  }
  return (
    <PanelSection
      title={`${PRESETS.find((p) => p.value === data.preset)?.label} rules`}
      // One rule alone has nothing to win against.
      description={rules.length < 2 ? undefined : "The most specific rule that matches a call decides: a tool, then a server, command or file deletion, then a server's tool. On a tie, the rule higher in the list wins; a new rule goes first. No rule: the call runs."}
      flush
    >
      {rules.length === 0 ? (
        <PanelRow label="No rules, so every tool call runs" />
      ) : (
        <ul aria-label="Rules">
          {rules.map((rule, i) => (
            <RuleRow
              // Rules have no id; their place is their identity while the list holds still.
              key={`${i}:${ruleText(rule)}:${rule.action}`}
              rule={rule}
              index={i}
              count={rules.length}
              problem={problems.get(i) ?? null}
              unknownTool={!!rule.tool && !known.has(rule.tool.trim())}
              busy={busy}
              onMove={move}
              onDelete={(index) => void save({ rules: rules.filter((_, j) => j !== index) })}
            />
          ))}
        </ul>
      )}
      {/* Folded until wanted: open, it took most of a phone's screen under every list. */}
      <DisclosureButton open={adding} controls={formId} onClick={() => setAdding((open) => !open)} className="min-h-11 items-center px-3 md:px-4">
        <span className={TEXT.label}>Add a rule</span>
      </DisclosureButton>
      <Collapsible open={adding} id={formId}>
        <AddRuleForm tools={data.tools} busy={busy} onAdd={(rule) => save({ rules: [rule, ...rules] })} />
      </Collapsible>
    </PanelSection>
  )
}

export function PermissionsSettingsPage() {
  const { data, isLoading, error } = usePermissionSettingsQuery()
  const update = useUpdatePermissionSettingsMutation()
  const push = useToastStore((s) => s.push)
  const [confirmReset, setConfirmReset] = useState(false)

  const save = async (body: Parameters<typeof update.mutateAsync>[0]) => {
    try {
      await update.mutateAsync(body)
      return true
    } catch (err) {
      push(failureToast("Couldn't save permissions", err))
      return false
    }
  }
  const label = (value: PermissionPreset) => PRESETS.find((p) => p.value === value)?.label ?? value
  const edited = data ? PRESETS.filter((p) => p.value !== 'developer' && data.presets[p.value].edited) : []
  const inUseEdited = data && data.preset !== 'developer' && data.presets[data.preset].edited

  return (
    <SettingsPage title="Permissions" loading={isLoading} error={error} description="Which tool calls run, ask you first, or are refused, for every agent.">
      {data && (
        <>
          {data.unreadable && (
            <Callout tone="error" title="settings.yaml could not be read">
              The permissions below were the last to load and still apply. Changes can't be saved until the file is fixed. {data.unreadable}
            </Callout>
          )}

          <SectionCard className="divide-y divide-(--color-border-subtle)">
            <PanelRow
              label="Preset"
              description={(
                <>
                  {PRESET_DESCRIPTION[data.preset]}
                  {data.preset === 'developer' && edited.length > 0 && ` Your ${edited.map((p) => p.label).join(' and ')} rules are kept for when you switch back.`}
                </>
              )}
            >
              <SegmentedControl
                label="Preset"
                value={data.preset}
                onChange={(preset) => void save({ preset })}
                options={PRESETS.map((p) => ({ value: p.value, label: p.value !== 'developer' && data.presets[p.value].edited ? `${p.label} (edited)` : p.label }))}
              />
            </PanelRow>
            {inUseEdited && (
              <PanelRow label={`${label(data.preset)}'s defaults`} description={`Put back the rules ${label(data.preset)} starts with. Your edits to its list are dropped.`}>
                <Button type="button" disabled={update.isPending} onClick={() => setConfirmReset(true)}>Reset to defaults…</Button>
              </PanelRow>
            )}
          </SectionCard>

          <p className={TEXT.hint}>
            <span className="text-(--color-text)">Not a sandbox.</span> Command rules help you notice and approve commands. They match the command's text, and a command can be written in ways a rule does not match.
          </p>

          <Rules data={data} busy={update.isPending} save={save} />

          <p className={TEXT.hint}>
            Rules never apply to questions, plan reviews or setup changes you confirm on a card. Automations, goals and sub-agents have nobody to answer, so a call that would ask is refused there.
          </p>
          <ConfirmDialog
            open={confirmReset}
            onOpenChange={setConfirmReset}
            title={`Reset ${label(data.preset)} to its defaults?`}
            description={`Your edits to ${label(data.preset)}'s rules are dropped. The other presets' rules stay as they are.`}
            confirmLabel="Reset rules"
            onConfirm={() => void save({ reset: true })}
          />
        </>
      )}
    </SettingsPage>
  )
}
