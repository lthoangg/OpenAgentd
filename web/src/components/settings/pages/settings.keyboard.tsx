/**
 * Settings → Keyboard shortcuts: every app shortcut and every plugin
 * command, with the key in use. The key is the button that records another
 * one; Remove shows while it listens, Reset beside a key you changed. The keymap
 * lives on the server (`/settings/keybindings`), so every app connected to
 * it uses the same keys. A key must carry ⌘/Ctrl (or ⌃ on a Mac), so no
 * shortcut ever fires while someone types; copy, paste, undo and quit keys
 * are kept. Nothing can be changed until the keymap has loaded, and each
 * change applies to the keymap the server holds at that moment.
 *
 * The recorder takes keys on its button, which it focuses itself (Safari
 * and WebKit do not focus a clicked button), and its row says what it waits
 * for. A status line tells a screen reader that, and what was saved.
 */
import { useMemo, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { SettingsPage } from '@/components/settings/SettingsPage'
import { SectionCard, SectionCardHeader } from '@/components/ui/section-card'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { SearchBar } from '@/components/ui/search-bar'
import { TEXT } from '@/components/ui/panel-tokens'
import { getPlatform } from '@/hooks/use-platform'
import { isPrimaryModifierOS } from '@/lib/keyboard-shortcut'
import { DEFAULT_APP_SHORTCUTS, shortcutLabel, type AppShortcutName } from '@/lib/app-shortcuts'
import { appCommandId, isReservedKey, parseShortcutKey, shortcutKey } from '@/lib/keyboard/keymap'
import { shortcutHelp } from '@/lib/keyboard/help'
import { useKeyLayer } from '@/lib/keyboard/hooks'
import { focusQuietly } from '@/lib/focus/quiet'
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
  const { data, supported, asking, isLoading, error } = useKeybindingsQuery()
  const keymap = useMemo(() => data ?? { schema_version: 1, bindings: [] }, [data])
  const { data: contributions } = usePluginContributionsQuery()
  const save = useSaveKeybindings()
  const push = useToastStore((s) => s.push)
  const [query, setQuery] = useState('')
  const [recording, setRecording] = useState<string | null>(null)
  const [status, setStatus] = useState('')
  // While it listens, Escape stops the recorder instead of closing Settings.
  useKeyLayer(recording !== null, { kind: 'transient', onClose: () => stopRecording() })

  const groups = useMemo<Group[]>(() => {
    const mine = new Map(keymap.bindings.map((b) => [b.command, b.key]))
    const row = (command: string, text: string, defaultKey: string | null): Row => {
      const has = mine.has(command)
      return { command, label: text, key: has ? mine.get(command) ?? null : defaultKey, defaultKey, mine: has }
    }
    const app: Group[] = shortcutHelp(os, { desktopApp: true })
      .map((group) => ({
        title: group.title,
        rows: group.entries
          .filter((entry) => entry.shortcuts?.length === 1)
          .map((entry) => {
            const name = entry.shortcuts![0] as AppShortcutName
            return row(appCommandId(name), entry.label, shortcutKey(DEFAULT_APP_SHORTCUTS[name]))
          }),
      }))
      .filter((group) => group.rows.length > 0)
    const plugins: Row[] = (contributions?.plugins ?? []).flatMap((c) => {
      const defaults = new Map((c.keybindings ?? []).map((k) => [k.command, k.key]))
      return c.commands.map((cmd) => row(pluginCommandId(c.plugin, cmd.id), `${cmd.title} (${c.plugin})`, defaults.get(cmd.id) ?? null))
    })
    return plugins.length > 0 ? [...app, { title: 'Plugins', rows: plugins }] : app
  }, [contributions, keymap, os])

  const conflicts = useMemo(() => keyConflicts(groups.flatMap((g) => g.rows)), [groups])
  const names = useMemo(() => new Map(groups.flatMap((g) => g.rows).map((r) => [r.command, r.label])), [groups])
  const needle = query.trim().toLowerCase()
  const shown = groups
    .map((g) => ({ ...g, rows: g.rows.filter((r) => !needle || r.label.toLowerCase().includes(needle) || label(r.key, os).toLowerCase().includes(needle)) }))
    .filter((g) => g.rows.length > 0)

  const stopRecording = () => {
    setRecording(null)
    setStatus('')
  }

  const store = (command: string, key: string | null | undefined, done: string) => {
    save.mutate((bindings) => withBinding(bindings, command, key), {
      onSuccess: () => setStatus(done),
      onError: (err) => push(failureToast("Couldn't save the shortcut", err)),
    })
  }

  const startRecording = (row: Row) => (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (recording === row.command) {
      stopRecording()
      return
    }
    focusQuietly(event.currentTarget)
    setRecording(row.command)
    setStatus(`Press the new keys for ${row.label}. Escape cancels.`)
  }

  const onRecordKey = (row: Row) => (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    // Tab goes on to the next control, so a keyboard user is never trapped.
    if (event.key === 'Tab' && !event.metaKey && !event.ctrlKey) return
    // The key belongs to the recorder: no shortcut runs while it listens.
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') {
      stopRecording()
      return
    }
    if (['Meta', 'Control', 'Alt', 'Shift'].includes(event.key)) return
    const key = keyFromEvent(event.nativeEvent, os)
    if (!key) {
      setStatus(`Hold ${isPrimaryModifierOS(os) ? 'Command or Control' : 'Ctrl'} with the key, so the shortcut never fires while you type.`)
      return
    }
    if (isReservedKey(key)) {
      setStatus('That key is kept for copy, paste, undo and quit. Press another key.')
      return
    }
    setRecording(null)
    store(row.command, key, `${row.label}: ${label(key, os)}`)
  }

  if (!supported && !asking) {
    return (
      <SettingsPage title="Keyboard shortcuts" description="OpenAgentd on this computer is older than custom shortcuts. Update it to change them.">
        {null}
      </SettingsPage>
    )
  }

  return (
    <SettingsPage
      title="Keyboard shortcuts"
      description="Every app connected to this computer uses the same keys."
      loading={asking || isLoading}
      error={data ? null : error}
    >
      <div className="flex flex-col gap-4">
        <SearchBar label="Search shortcuts" value={query} onSearch={setQuery} onChange={(e) => setQuery(e.target.value)} />
        <p role="status" className="sr-only">{status}</p>
        {shown.map((group) => (
          <SectionCard key={group.title}>
            <SectionCardHeader>{group.title}</SectionCardHeader>
            <ul className="divide-y divide-(--color-border-subtle)">
              {group.rows.map((row) => {
                const clash = row.key ? conflicts.get(row.key.toLowerCase())?.filter((c) => c !== row.command) : undefined
                const listening = recording === row.command
                return (
                  <li
                    key={row.command}
                    className="flex min-h-(--phone-row) flex-wrap items-center gap-x-2 gap-y-2 px-3 py-2 md:min-h-12 md:px-4"
                    onBlur={(event) => { if (listening && !event.currentTarget.contains(event.relatedTarget)) stopRecording() }}
                  >
                    <div className="min-w-0 flex-1">
                      {/* "workspace/session" has no space to break at: it ran into its key. */}
                      <p className={cn(TEXT.label, '[overflow-wrap:anywhere]')}>{row.label}</p>
                      {listening && <p aria-hidden="true" className={TEXT.hint}>{status.replace(` for ${row.label}`, '')}</p>}
                      {clash && clash.length > 0 && (
                        <p className="text-meta text-(--color-error)">Also used by {clash.map((c) => names.get(c) ?? c).join(', ')}</p>
                      )}
                    </div>
                    {listening && row.key && (
                      <Button
                        type="button"
                        variant="quiet"
                        aria-label={`Remove the shortcut for ${row.label}`}
                        // A mouse press keeps the focus in the row, so the button is still there for its click.
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={(event) => {
                          // It goes away with the recorder: the key's button takes the focus.
                          focusQuietly(event.currentTarget.nextElementSibling as HTMLElement)
                          setRecording(null)
                          store(row.command, null, `${row.label}: no shortcut`)
                        }}
                      >
                        Remove
                      </Button>
                    )}
                    {row.mine && !listening && (
                      <Button type="button" variant="quiet" aria-label={`Reset ${row.label}`} disabled={!data} onClick={() => store(row.command, undefined, `${row.label}: back to its default`)}>Reset</Button>
                    )}
                    <Button
                      type="button"
                      variant={listening ? 'primary' : 'secondary'}
                      aria-label={listening ? `Press the new keys for ${row.label}` : `Change the shortcut for ${row.label}, now ${label(row.key, os) || 'none'}`}
                      disabled={!data}
                      onClick={startRecording(row)}
                      onKeyDown={listening ? onRecordKey(row) : undefined}
                      className="min-w-12 justify-center"
                    >
                      {listening ? 'Press keys' : label(row.key, os) || 'None'}
                    </Button>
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
