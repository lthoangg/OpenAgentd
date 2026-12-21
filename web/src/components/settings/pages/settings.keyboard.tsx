/**
 * Settings → Keyboard shortcuts: every app shortcut and every plugin
 * command, with the key in use, where it comes from (the app, a plugin, or
 * you) and a way to record another or go back to the default. The keymap
 * lives on the server (`/settings/keybindings`), so every app connected to
 * it uses the same keys. A key must carry ⌘/Ctrl (or ⌃ on a Mac), so no
 * shortcut ever fires while someone types; copy, paste, undo and quit keys
 * are kept. Nothing can be changed until the keymap has loaded, and each
 * change applies to the keymap the server holds at that moment.
 *
 * The recorder takes keys on its button, which it focuses itself (Safari
 * and WebKit do not focus a clicked button); a status line says what it
 * waits for and what it saved.
 */
import { useMemo, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { SettingsPage } from '@/components/settings/SettingsPage'
import { SectionCard, SectionCardHeader } from '@/components/ui/section-card'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Kbd } from '@/components/ui/kbd'
import { SearchBar } from '@/components/ui/search-bar'
import { TEXT } from '@/components/ui/panel-tokens'
import { getPlatform } from '@/hooks/use-platform'
import { isPrimaryModifierOS } from '@/lib/keyboard-shortcut'
import { DEFAULT_APP_SHORTCUTS, shortcutLabel, type AppShortcutName } from '@/lib/app-shortcuts'
import { appCommandId, isReservedKey, parseShortcutKey, shortcutKey } from '@/lib/keyboard/keymap'
import { shortcutHelp } from '@/lib/keyboard/help'
import { useKeyLayer } from '@/lib/keyboard/hooks'
import { VIM_KEY_TABLE, keyMatches, leaderKeyFromEvent, vimKeyLabel } from '@/lib/keyboard/vim-key-table'
import { focusQuietly } from '@/lib/focus/quiet'
import { hasFinePointer } from '@/lib/pointer'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'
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

/** The leader shares the page's recorder, so one Escape layer and status line cover both kinds of binding. */
const LEADER_RECORDING = '@vim-leader'

interface VimModeSettingProps {
  recording: boolean
  onToggleLeaderRecording: (event: ReactMouseEvent<HTMLButtonElement>) => void
  onLeaderKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => void
  onLeaderBlur: () => void
}

/**
 * Vim mode: this device only and only with a fine pointer, so a phone never
 * shows it. Its keys are not app shortcuts; they are listed in the shortcuts
 * sheet while the mode is on. The leader row uses the same recorder as the
 * shortcut rows and records one printable key beside the switch.
 */
function VimModeSetting({ recording, onToggleLeaderRecording, onLeaderKeyDown, onLeaderBlur }: VimModeSettingProps) {
  const vimMode = useDisplayPrefsStore((s) => s.vimMode)
  const setVimMode = useDisplayPrefsStore((s) => s.setVimMode)
  const vimLeader = useDisplayPrefsStore((s) => s.vimLeader)
  return (
    <SectionCard>
      <SectionCardHeader>Reading</SectionCardHeader>
      <ul className="divide-y divide-(--color-border-subtle)">
        <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5 md:px-4">
          <div className="min-w-0 flex-1">
            <p className={TEXT.label}>Use Vim keybindings</p>
            <p className={TEXT.hint}>Bare keys never type: j, k, h and l move in the area in front, g g and G go to its first and last, H and L step sessions, g t, g T and g 1 to g 9 pick canvas tabs, r reloads the preview page, i starts a message, and the leader opens the next-keys strip. Stored on this device.</p>
          </div>
          <Switch aria-label="Vim keybindings" checked={vimMode} onCheckedChange={setVimMode} />
        </li>
        {vimMode && (
          <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5 md:px-4">
            <div className="min-w-0 flex-1">
              <p className={TEXT.label}>Leader key</p>
              <p className={TEXT.hint}>Opens the next-keys strip and waits for the next key. Space by default. Stored on this device.</p>
            </div>
            <Kbd>{vimKeyLabel(vimLeader)}</Kbd>
            <Button
              type="button"
              size="sm"
              variant={recording ? 'primary' : 'secondary'}
              aria-label={recording ? 'Press the new key for the leader key' : 'Change the leader key'}
              onClick={onToggleLeaderRecording}
              onKeyDown={recording ? onLeaderKeyDown : undefined}
              onBlur={onLeaderBlur}
            >
              {recording ? 'Press key…' : 'Change'}
            </Button>
          </li>
        )}
      </ul>
    </SectionCard>
  )
}

function label(key: string | null, os: ReturnType<typeof getPlatform>['os']): string {
  const parsed = key ? parseShortcutKey(key) : null
  return parsed ? shortcutLabel(parsed, os) : ''
}

export function KeyboardSettingsPage() {
  const os = getPlatform().os
  const { data, supported, isLoading, error } = useKeybindingsQuery()
  const keymap = useMemo(() => data ?? { schema_version: 1, bindings: [] }, [data])
  const { data: contributions } = usePluginContributionsQuery()
  const save = useSaveKeybindings()
  const setVimLeader = useDisplayPrefsStore((s) => s.setVimLeader)
  const push = useToastStore((s) => s.push)
  const [query, setQuery] = useState('')
  const [recording, setRecording] = useState<string | null>(null)
  const [status, setStatus] = useState('')
  // While it listens, Escape stops the recorder instead of closing Settings.
  useKeyLayer(recording !== null, { kind: 'transient', onClose: () => stopRecording() })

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

  const stopRecording = () => {
    setRecording(null)
    setStatus('')
  }

  const leaderListening = recording === LEADER_RECORDING

  const startLeaderRecording = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (leaderListening) {
      stopRecording()
      return
    }
    focusQuietly(event.currentTarget)
    setRecording(LEADER_RECORDING)
    setStatus('Press the new key for the leader, or Escape to cancel.')
  }

  const onRecordLeaderKey = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    // Tab leaves the recorder, so a keyboard user is never trapped in it.
    if (event.key === 'Tab' && !event.metaKey && !event.ctrlKey) {
      stopRecording()
      return
    }
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') {
      stopRecording()
      return
    }
    if (['Meta', 'Control', 'Alt', 'Shift'].includes(event.key)) return
    const key = leaderKeyFromEvent(event.nativeEvent)
    if (!key) {
      setStatus(`The leader is one printable key with no ${isPrimaryModifierOS(os) ? 'Command or Control' : 'Ctrl'} or Alt. Press another, or Escape to cancel.`)
      return
    }
    const conflict = VIM_KEY_TABLE.find(
      (entry) => entry.id !== 'leader' && entry.keys.length === 1 && keyMatches(entry.keys[0], event.nativeEvent),
    )
    if (conflict) {
      setStatus(`That key is already used for ${conflict.label}. Press another, or Escape to cancel.`)
      return
    }
    setRecording(null)
    setVimLeader(key)
    setStatus(`Leader key: ${vimKeyLabel(key)}`)
  }

  const vimSetting = (recordingLeader: boolean) => (
    <VimModeSetting
      recording={recordingLeader}
      onToggleLeaderRecording={startLeaderRecording}
      onLeaderKeyDown={onRecordLeaderKey}
      onLeaderBlur={() => recordingLeader && stopRecording()}
    />
  )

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
    setStatus(`Press the new keys for ${row.label}, or Escape to cancel.`)
  }

  const onRecordKey = (row: Row) => (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    // Tab leaves the recorder, so a keyboard user is never trapped in it.
    if (event.key === 'Tab' && !event.metaKey && !event.ctrlKey) {
      stopRecording()
      return
    }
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

  if (!supported) {
    return (
      <SettingsPage title="Keyboard shortcuts" description="This server is older than custom shortcuts. Update OpenAgentd on it to change them.">
        {hasFinePointer() ? vimSetting(leaderListening) : null}
      </SettingsPage>
    )
  }

  return (
    <SettingsPage
      title="Keyboard shortcuts"
      description={`Change any shortcut. Every app connected to this server uses the same keys. A shortcut needs ${isPrimaryModifierOS(os) ? 'the Command or Control key' : 'the Ctrl key'}, so none fires while you type.`}
      loading={isLoading}
      error={data ? null : error}
    >
      <div className="flex flex-col gap-4">
        {hasFinePointer() && vimSetting(leaderListening)}
        <SearchBar label="Search shortcuts" placeholder="Search shortcuts" value={query} onSearch={setQuery} onChange={(e) => setQuery(e.target.value)} />
        <p role="status" className={status ? TEXT.hint : 'sr-only'}>{status}</p>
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
                      disabled={!data}
                      onClick={startRecording(row)}
                      onKeyDown={listening ? onRecordKey(row) : undefined}
                      onBlur={() => listening && stopRecording()}
                    >
                      {listening ? 'Press keys…' : 'Change'}
                    </Button>
                    {row.mine ? (
                      <Button type="button" size="sm" variant="quiet" aria-label={`Reset ${row.label}`} disabled={!data} onClick={() => store(row.command, undefined, `${row.label}: back to its default`)}>Reset</Button>
                    ) : row.key ? (
                      <Button type="button" size="sm" variant="quiet" aria-label={`Remove the shortcut for ${row.label}`} disabled={!data} onClick={() => store(row.command, null, `${row.label}: no shortcut`)}>Remove</Button>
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
