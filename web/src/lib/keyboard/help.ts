/**
 * What the Keyboard Shortcuts sheet lists: the app table plus the keys that
 * only work in one area, grouped as the Stage lays the app out (gallery page
 * 7): App, Chat, Canvas, Moving around, Terminal, then dialogs and viewers
 * and the desktop app's own keys. Labels come from the same chords the
 * handlers match, per platform. Every APP_SHORTCUTS entry is named by one
 * row (``shortcuts``).
 */
import type { OS } from '@/hooks/use-platform'
import { APP_SHORTCUTS, NEXT_DOCK_TAB_CHORD, PREV_DOCK_TAB_CHORD, chordOf, dockTabStepKeys, promptStepKeys, type AppShortcutName } from '@/lib/app-shortcuts'
import { NEXT_REGION_CHORD, PREV_REGION_CHORD } from '@/lib/focus-regions'
import { isPrimaryModifierOS } from '@/lib/keyboard-shortcut'

import { formatChord, type KeyChord } from './chord'
import { HISTORY_ALT_BACK, HISTORY_ALT_FORWARD, usesAltArrowHistory } from './history-keys'
import { VIM_KEY_TABLE, vimKeyLabel } from './vim-key-table'

interface ShortcutHelpEntry {
  label: string
  keys: string[]
  /** The APP_SHORTCUTS entries this row names. */
  shortcuts?: AppShortcutName[]
}

export interface ShortcutHelpGroup {
  title: string
  entries: ShortcutHelpEntry[]
}

export interface ShortcutHelpOptions {
  /** In the desktop app: browsers keep ⌃Tab and ⌘1–9 for their own tabs. */
  desktopApp?: boolean
  /** Vim mode is on for this device: list its keys. */
  vimMode?: boolean
}

export function shortcutHelp(os: OS, { desktopApp = false, vimMode = false }: ShortcutHelpOptions = {}): ShortcutHelpGroup[] {
  // A shortcut the user unbound shows with no key.
  const app = (name: AppShortcutName, label: string): ShortcutHelpEntry => ({ label, keys: APP_SHORTCUTS[name].unbound ? [] : [formatChord(chordOf(APP_SHORTCUTS[name]), os)], shortcuts: [name] })
  const keys = (label: string, ...chords: KeyChord[]): ShortcutHelpEntry => ({ label, keys: chords.map((chord) => formatChord(chord, os)) })
  // iPadOS with a keyboard follows macOS: ⌘ is its primary modifier too.
  const mac = isPrimaryModifierOS(os)
  // A desktop browser keeps ⌃Tab and ⌘1–9 for its own tabs; an iPad or a
  // phone with a keyboard hands them to the app.
  const appOnly = (label: string) => (desktopApp || os === 'ios' || os === 'android' ? label : `${label} (desktop app)`)
  const altHistory = usesAltArrowHistory(os)
  const stepKeys = dockTabStepKeys(os)
  const promptKeys = promptStepKeys(os)

  return [
    {
      title: 'App',
      entries: [
        app('commandPalette', 'Command palette'),
        app('newSession', 'New session'),
        app('quickOpen', 'Find file'),
        app('switchWorkspace', 'Switch workspace/session'),
        app('workspaceSessions', 'Sessions in this workspace'),
        app('searchSessions', 'Search sessions'),
        app('sidebar', 'Toggle sidebar'),
        app('openWorkspace', 'Open workspace'),
        app('settings', 'Settings'),
        app('shortcutsHelp', 'Keyboard shortcuts'),
        { ...(altHistory ? keys('Back', chordOf(APP_SHORTCUTS.historyBack), HISTORY_ALT_BACK) : app('historyBack', 'Back')), shortcuts: ['historyBack'] },
        { ...(altHistory ? keys('Forward', chordOf(APP_SHORTCUTS.historyForward), HISTORY_ALT_FORWARD) : app('historyForward', 'Forward')), shortcuts: ['historyForward'] },
      ],
    },
    {
      title: 'Chat',
      entries: [
        keys('Send', { key: 'Enter' }),
        keys('New line', { key: 'Enter', shift: true }),
        // When the composer is a question or a plan (composer/NeedFrame).
        keys('Approve or answer', { key: 'Enter', mod: true }),
        keys('Approve and keep going', { key: 'Enter', mod: true, shift: true }),
        // Named as in the Send menu while a turn runs.
        keys('Stop and send', { key: 'Enter', mod: true }),
        keys('Queue until done', { key: 'Enter', alt: true }),
        keys('Stop the run (press twice)', { key: 'Escape' }),
        app('sessionSettings', 'Model and thinking'),
        app('runThinking', 'Thinking level'),
        app('focusChat', 'Focus the message input'),
        keys('Earlier and later sent messages', { key: 'ArrowUp' }, { key: 'ArrowDown' }),
        keys('Previous prompt', promptKeys.previous),
        keys('Next prompt', promptKeys.next),
        app('findInSession', 'Find in session'),
      ],
    },
    {
      title: 'Canvas',
      entries: [
        app('workspaceFiles', 'Show or hide the canvas'),
        app('maximizeDock', 'Maximize the canvas'),
        app('openGit', 'Open Changes'),
        app('newTab', appOnly('New tab')),
        {
          ...keys(appOnly('Tab 1 to 8, and the last'), chordOf(APP_SHORTCUTS.dockTab1), chordOf(APP_SHORTCUTS.dockTab9)),
          shortcuts: ['dockTab1', 'dockTab2', 'dockTab3', 'dockTab4', 'dockTab5', 'dockTab6', 'dockTab7', 'dockTab8', 'dockTab9'],
        },
        keys(
          appOnly('Next and previous tab'),
          NEXT_DOCK_TAB_CHORD,
          PREV_DOCK_TAB_CHORD,
          stepKeys.next,
          stepKeys.prev,
        ),
        keys('Previous and next tab in the strip', { key: 'ArrowLeft' }, { key: 'ArrowRight' }),
        keys('Move the focused tab', { key: 'ArrowLeft', alt: true, shift: true }, { key: 'ArrowRight', alt: true, shift: true }),
        app('closeTab', 'Close tab'),
        app('reopenTab', appOnly('Reopen closed tab')),
        // The Preview tab's comment mode.
        keys('Comment on an element (toggle)', { key: 'C', code: 'KeyC', alt: true }),
        keys('Stop commenting', { key: 'Escape' }),
      ],
    },
    {
      title: 'Moving around',
      entries: [
        app('nextNeedsYou', 'Next session that needs you'),
        app('dashboardToggle', 'Dashboard and the last session'),
        keys('Next and previous area', NEXT_REGION_CHORD, PREV_REGION_CHORD),
        keys('Next and previous control', { key: 'Tab' }, { key: 'Tab', shift: true }),
        keys('Previous and next sidebar row', { key: 'ArrowUp' }, { key: 'ArrowDown' }),
        keys('First and last sidebar row', { key: 'Home' }, { key: 'End' }),
        keys('Collapse and expand a sidebar workspace', { key: 'ArrowLeft' }, { key: 'ArrowRight' }),
        keys('Enter an open sidebar workspace', { key: 'ArrowRight' }),
        keys('Rename the focused item', { key: 'F2' }),
        keys('Menu for the focused item', { key: 'F10', shift: true }),
      ],
    },
    // The mode's keys are bare characters, spelled as typed; every row is
    // read from the one key table.
    ...(vimMode
      ? [{
          title: 'Vim keybindings',
          entries: VIM_KEY_TABLE.map((entry) => ({ label: entry.label, keys: entry.keys.map(vimKeyLabel) })),
        }]
      : []),
    {
      title: 'Terminal',
      entries: [
        // The terminal's own chords (components/Terminal/terminal-keys.ts).
        // Off macOS plain Ctrl+F, Ctrl+C and Ctrl+V stay with the shell.
        keys('Find in the terminal', mac ? { key: 'F', mod: true } : { key: 'F', mod: true, shift: true }),
        keys('Add the selected text to the chat', { key: 'L', mod: true }),
        ...(mac ? [] : [keys('Copy and paste', { key: 'C', mod: true, shift: true }, { key: 'V', mod: true, shift: true })]),
        // A focused shell keeps Ctrl+W off macOS; the key works from the tab.
        keys(mac ? 'Close the terminal (asks while its shell runs)' : 'Close the terminal from its tab (asks while its shell runs)', { key: 'W', mod: true }),
      ],
    },
    {
      title: 'Dialogs and viewers',
      entries: [
        keys('Close the top dialog, menu or viewer', { key: 'Escape' }),
        keys('Previous and next file', { key: 'ArrowLeft' }, { key: 'ArrowRight' }),
        keys('Open and leave a Command Palette list', { key: 'ArrowRight' }, { key: 'ArrowLeft' }),
        keys('Zoom an image in and out', { key: '+' }, { key: '-' }),
        keys('Reset the image zoom', { key: '0' }),
        app('save', 'Save settings'),
      ],
    },
    // The desktop app's menu keys (desktop/src-tauri/src/menu.rs).
    ...(desktopApp
      ? [{
          title: 'Desktop app',
          entries: [
            keys('New window', { key: 'N', mod: true, shift: true }),
            keys('Zoom the app in and out', { key: '=', mod: true }, { key: '-', mod: true }),
            keys('Actual size', { key: '0', mod: true }),
          ],
        }]
      : []),
    // The desktop app's global shortcuts (desktop/src-tauri/src/global_shortcuts.rs):
    // off until "Global Shortcuts" is ticked in the OpenAgentd menu.
    ...(desktopApp
      ? [{
          title: 'From any app (when Global Shortcuts is on)',
          entries: [
            keys('Show OpenAgentd', { key: 'O', mod: true, alt: true }),
            keys('Next session that needs you', { key: 'J', mod: true, alt: true }),
          ],
        }]
      : []),
  ]
}
