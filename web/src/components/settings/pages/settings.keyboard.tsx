/**
 * Settings → Keyboard shortcuts: every app shortcut and every plugin
 * command, with the key in use, where it comes from (the app, a plugin, or
 * you) and a way to record another or go back to the default. The keymap
 * lives on the server (`/settings/keybindings`), so every app connected to
 * it uses the same keys. A key must carry ⌘/Ctrl (or ⌃ on a Mac), so no
 * shortcut ever fires while someone types.
 */
import { useMemo, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { SettingsPage } from '@/components/settings/SettingsPage'
import { SectionCard, SectionCardHeader } from '@/components/ui/section-card'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { SearchBar } from '@/components/ui/search-bar'
import { TEXT } from '@/components/ui/panel-tokens'
import { getPlatform } from '@/hooks/use-platform'
import { isPrimaryModifierOS } from '@/lib/keyboard-shortcut'
import { DEFAULT_APP_SHORTCUTS, shortcutLabel, type AppShortcutName } from '@/lib/app-shortcuts'
import { appCommandId, parseShortcutKey, shortcutKey } from '@/lib/keyboard/keymap'
import { shortcutHelp } from '@/lib/keyboard/help'
import { useKeyLayer } from '@/lib/keyboard/hooks'
import { useKeybindingsQuery, useSaveKeybindings } from '@/queries/useKeybindingsQuery'
import { usePluginContributionsQuery } from '@/queries/usePluginContributionsQuery'
import { useToastStore } from '@/stores/useToastStore'
import { failureToast } from '@/lib/failure-toast'
import { keyConflicts, keyFromEvent, pluginCommandId, withBinding } from '@/components/keyboard/keymap-model'

interface Row {
  command: string
  label: string
  /** The key in use, spelled Mod+Shift+E; null when nothing is bound. */
  key: string | null
  /** The key it has without the user's binding. */
  defaultKey: string | null
  /** "Default", a plugin's name, or "You". */
  source: string
  mine: boolean
}

interface Group {
  title: string
  rows: Row[]
}

function label(key: string | null, os: ReturnType<typeof getPlatform>['os']): string {
  const parsed = key ? parseShortcutKey(key) : null
  return parsed ? shortcutLabel(parsed, os) : ''
}

export function KeyboardSettingsPage() {
  const os = getPlatform().os
  const { keymap, supported, isLoading } = useKeybindingsQuery()
  const { data: contributions } = usePluginContributionsQuery()
  const save = useSaveKeybindings()
  const push = useToastStore((s) => s.push)
  const [query, setQuery] = useState('')
  const [recording, setRecording] = useState<string | null>(null)
  // While it listens, Escape stops the recorder instead of closing Settings.
  useKeyLayer(recording !== null, { kind: 'transient', onClose: () => setRecording(null) })

  const groups = useMemo<Group[]>(() => {
    const mine = new Map(keymap.bindings.map((b) => [b.command, b.key]))
    const row = (command: string, text: string, defaultKey: string | null, defaultSource: string): Row => {
      const has = mine.has(command)
      return { command, label: text, key: has ? mine.get(command) ?? null : defaultKey, defaultKey, source: has ? 'You' : defaultKey ? defaultSource : 'Not set', mine: has }
    }
    const app: Group[] = shortcutHelp(os, { desktopApp: true })
      .map((group) => ({
        title: group.title,
        rows: group.entries
          .filter((entry) => entry.shortcuts?.length === 1)
          .map((entry) => {
            const name = entry.shortcuts![0] as AppShortcutName
            return row(appCommandId(name), entry.label, shortcutKey(DEFAULT_APP_SHORTCUTS[name]), 'Default')
          }),
      }))
      .filter((group) => group.rows.length > 0)
    const plugins: Row[] = (contributions?.plugins ?? []).flatMap((c) => {
      const defaults = new Map((c.keybindings ?? []).map((k) => [k.command, k.key]))
      return c.commands.map((cmd) => row(pluginCommandId(c.plugin, cmd.id), `${cmd.title} (${c.plugin})`, defaults.get(cmd.id) ?? null, c.plugin))
    })
    return plugins.length > 0 ? [...app, { title: 'Plugins', rows: plugins }] : app
  }, [contributions, keymap, os])

  const conflicts = useMemo(() => keyConflicts(groups.flatMap((g) => g.rows)), [groups])
  const names = useMemo(() => new Map(groups.flatMap((g) => g.rows).map((r) => [r.command, r.label])), [groups])
  const needle = query.trim().toLowerCase()
  const shown = groups
    .map((g) => ({ ...g, rows: g.rows.filter((r) => !needle || r.label.toLowerCase().includes(needle) || label(r.key, os).toLowerCase().includes(needle)) }))
    .filter((g) => g.rows.length > 0)

  const store = (command: string, key: string | null | undefined) => {
    save.mutate(withBinding(keymap.bindings, command, key), { onError: (err) => push(failureToast("Couldn't save the shortcut", err)) })
  }

  const onRecordKey = (command: string) => (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    // The key belongs to the recorder: no shortcut runs while it listens.
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') {
      setRecording(null)
      return
    }
    const key = keyFromEvent(event.nativeEvent, os)
    if (!key) return
    setRecording(null)
    store(command, key)
  }

  if (!supported) {
    return (
      <SettingsPage title="Keyboard shortcuts" description="This server is older than custom shortcuts. Update OpenAgentd on it to change them.">
        {null}
      </SettingsPage>
    )
  }

  return (
    <SettingsPage
      title="Keyboard shortcuts"
      description={`Change any shortcut. Every app connected to this server uses the same keys. A shortcut needs ${isPrimaryModifierOS(os) ? 'the Command or Control key' : 'the Ctrl key'}, so none fires while you type.`}
      loading={isLoading}
    >
      <div className="flex flex-col gap-4">
        <SearchBar label="Search shortcuts" placeholder="Search shortcuts" value={query} onSearch={setQuery} onChange={(e) => setQuery(e.target.value)} />
        {shown.map((group) => (
          <SectionCard key={group.title}>
            <SectionCardHeader>{group.title}</SectionCardHeader>
            <ul className="divide-y divide-(--color-border-subtle)">
              {group.rows.map((row) => {
                const clash = row.key ? conflicts.get(row.key.toLowerCase())?.filter((c) => c !== row.command) : undefined
                const listening = recording === row.command
                return (
                  <li key={row.command} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5 md:px-4">
                    <div className="min-w-0 flex-1">
                      <p className={TEXT.label}>{row.label}</p>
                      <p className={TEXT.hint}>{row.source}</p>
                      {clash && clash.length > 0 && (
                        <p className="text-meta text-(--color-error)">Also used by {clash.map((c) => names.get(c) ?? c).join(', ')}</p>
                      )}
                    </div>
                    {row.key ? <Kbd>{label(row.key, os)}</Kbd> : <span className={TEXT.hint}>None</span>}
                    <Button
                      type="button"
                      size="sm"
                      variant={listening ? 'primary' : 'secondary'}
                      aria-label={listening ? `Press the new keys for ${row.label}` : `Change the shortcut for ${row.label}`}
                      onClick={() => setRecording(listening ? null : row.command)}
                      onKeyDown={listening ? onRecordKey(row.command) : undefined}
                      onBlur={() => listening && setRecording(null)}
                    >
                      {listening ? 'Press keys…' : 'Change'}
                    </Button>
                    {row.mine ? (
                      <Button type="button" size="sm" variant="quiet" aria-label={`Reset ${row.label}`} onClick={() => store(row.command, undefined)}>Reset</Button>
                    ) : row.key ? (
                      <Button type="button" size="sm" variant="quiet" aria-label={`Remove the shortcut for ${row.label}`} onClick={() => store(row.command, null)}>Remove</Button>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          </SectionCard>
        ))}
      </div>
    </SettingsPage>
  )
}
