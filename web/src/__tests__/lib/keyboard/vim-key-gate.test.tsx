/**
 * The Vim mode key gate: one key table, the bare-key matrix over every
 * area, the pending-prefix machine, motion keys pressed into each area,
 * the quiet write strip, and the guards that keep fields, IME, modifier
 * chords, widget handlers and dialogs as they were.
 */
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, render, screen } from '@testing-library/react'
import type { RefObject } from 'react'

import { getPlatform } from '@/hooks/use-platform'
import { useAutoFollowScroll } from '@/hooks/useAutoFollowScroll'
import { _resetKeyboardForTests, registerShortcut } from '@/lib/keyboard/dispatcher'
import { pushLayer, removeLayer } from '@/lib/keyboard/layers'
import { installVimModeBindings } from '@/lib/keyboard/vim-bindings'
import { hideVimWriteHint, vimWriteHintElement } from '@/lib/keyboard/vim-hint'
import {
  VIM_KEY_TABLE,
  entriesExtending,
  isModifierKey,
  keyMatches,
  singleKeyEntry,
  vimKeyLabel,
} from '@/lib/keyboard/vim-key-table'
import {
  beginVimPrefix,
  completeVimPrefix,
  endVimPrefix,
  pendingVimPrefix,
  repeatVimPrefix,
  resetVimPrefix,
} from '@/lib/keyboard/vim-prefix'
import { VIM_PREFIX_IDLE, vimPrefixMachine } from '@/lib/keyboard/vim-prefix-state'
import { setVimPreviewTarget } from '@/lib/keyboard/vim-preview'
import { FRAME_KEYS_NS, useFrameKeys } from '@/lib/keyboard/frames'
import { useFocusRegions } from '@/hooks/use-focus-regions'
import { walkSidebarRows } from '@/components/Sidebar/rowKeys'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'
import { IllegalTransition } from '@/utils/machine'

const mac = getPlatform().os === 'macos'
const MOD = mac ? { metaKey: true } : { ctrlKey: true }

let dispose: (() => void) | null = null

function press(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

/** A native browser press (trusted), which Vim's synthetic motion keys are not. */
function nativePress(target: EventTarget, key: string) {
  let event!: KeyboardEvent
  act(() => {
    event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    Object.defineProperty(event, 'isTrusted', { value: true })
    target.dispatchEvent(event)
  })
  return event
}

/** A press that may update a hook's React state. */
function actPress(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  let event!: KeyboardEvent
  act(() => { event = press(target, key, init) })
  return event
}

function renderMode(on = true) {
  useDisplayPrefsStore.getState().setVimMode(on)
  if (on) dispose = installVimModeBindings()
}

/** The printable keys a keyboard can produce: ASCII 32–126 plus non-Latin letters and emoji. */
const PRINTABLE_ASCII = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i))
const PRINTABLE_EXTRA = ['é', 'ñ', 'п', '中', '😀', '👍🏽']
const PRINTABLE_KEYS = [...PRINTABLE_ASCII, ...PRINTABLE_EXTRA]

function initFor(key: string): KeyboardEventInit {
  return { key, shiftKey: /^[A-Z]$/.test(key) }
}

/** The areas a bare key can land in: sidebar, transcript, dock viewer, page body. */
function areas() {
  const sidebarRegion = document.createElement('div')
  sidebarRegion.setAttribute('data-focus-region', 'sidebar')
  const row = document.createElement('button')
  row.textContent = 'Session'
  sidebarRegion.appendChild(row)
  document.body.appendChild(sidebarRegion)

  const transcript = document.createElement('div')
  transcript.setAttribute('data-focus-region', 'transcript')
  transcript.setAttribute('data-region-self', '')
  transcript.tabIndex = -1
  transcript.style.lineHeight = '20px'
  document.body.appendChild(transcript)

  const dock = document.createElement('div')
  dock.setAttribute('data-focus-region', 'dock')
  const viewer = document.createElement('div')
  viewer.setAttribute('data-scroll-capture', '')
  viewer.tabIndex = -1
  const viewerChild = document.createElement('p')
  viewerChild.textContent = 'diff'
  viewer.appendChild(viewerChild)
  dock.appendChild(viewer)
  document.body.appendChild(dock)
  return { sidebarRegion, row, transcript, dock, viewer, viewerChild }
}

let hook: ReturnType<typeof useAutoFollowScroll> | null = null

function TranscriptHarness() {
  hook = useAutoFollowScroll({ totalLen: 1, isEmpty: false })
  return (
    <div
      ref={hook.scrollRef}
      data-testid="transcript"
      data-focus-region="transcript"
      data-region-self=""
      tabIndex={-1}
      style={{ lineHeight: '20px' }}
    >
      <div ref={hook.contentRef}>turn</div>
    </div>
  )
}

function layOut(el: HTMLElement, { height = 1000, viewport = 100, top = 0 } = {}) {
  el.style.lineHeight = '20px'
  Object.defineProperty(el, 'scrollHeight', { value: height, configurable: true, writable: true })
  Object.defineProperty(el, 'clientHeight', { value: viewport, configurable: true, writable: true })
  el.scrollTop = top
}

function renderTranscript() {
  render(<TranscriptHarness />)
  const el = screen.getByTestId('transcript')
  layOut(el)
  return el
}

function SidebarHarness() {
  return (
    <div data-focus-region="sidebar" onKeyDown={walkSidebarRows}>
      <div data-sidebar-workspace-group="">
        <button data-sidebar-workspace="" tabIndex={0}>Workspace</button>
        <button data-sidebar-session="" tabIndex={0}>One</button>
        <button data-sidebar-session="" tabIndex={0}>Two</button>
      </div>
    </div>
  )
}

beforeEach(() => {
  _resetKeyboardForTests()
  resetVimPrefix()
  hideVimWriteHint()
  useDisplayPrefsStore.setState({ vimMode: false })
})

afterEach(() => {
  dispose?.()
  dispose = null
  _resetKeyboardForTests()
  resetVimPrefix()
  hideVimWriteHint()
  setVimPreviewTarget(null)
  useDisplayPrefsStore.setState({ vimMode: false })
  document.body.innerHTML = ''
  hook = null
})

describe('Vim mode — the one key table', () => {
  it('has every mode key once, with its label, group, keys and handler', () => {
    const expected: Record<string, { label: string; group: string; keys: string[]; opensLevel?: true }> = {
      'prefix-g': { label: 'Go to…', group: 'Moving', keys: ['g'], opensLevel: true },
      'move-first': { label: 'Go to the first item', group: 'Moving', keys: ['g', 'g'] },
      'move-last': { label: 'Go to the last item', group: 'Moving', keys: ['G'] },
      'tab-next': { label: 'Go to the next canvas tab', group: 'Moving', keys: ['g', 't'] },
      'tab-prev': { label: 'Go to the previous canvas tab', group: 'Moving', keys: ['g', 'T'] },
      'tab-1': { label: 'Open canvas tab 1', group: 'Moving', keys: ['g', '1'] },
      'tab-2': { label: 'Open canvas tab 2', group: 'Moving', keys: ['g', '2'] },
      'tab-3': { label: 'Open canvas tab 3', group: 'Moving', keys: ['g', '3'] },
      'tab-4': { label: 'Open canvas tab 4', group: 'Moving', keys: ['g', '4'] },
      'tab-5': { label: 'Open canvas tab 5', group: 'Moving', keys: ['g', '5'] },
      'tab-6': { label: 'Open canvas tab 6', group: 'Moving', keys: ['g', '6'] },
      'tab-7': { label: 'Open canvas tab 7', group: 'Moving', keys: ['g', '7'] },
      'tab-8': { label: 'Open canvas tab 8', group: 'Moving', keys: ['g', '8'] },
      'tab-9': { label: 'Open the last canvas tab', group: 'Moving', keys: ['g', '9'] },
      'move-left': { label: 'Move left', group: 'Moving', keys: ['h'] },
      'move-down': { label: 'Move down', group: 'Moving', keys: ['j'] },
      'move-up': { label: 'Move up', group: 'Moving', keys: ['k'] },
      'move-right': { label: 'Move right', group: 'Moving', keys: ['l'] },
      'session-prev': { label: 'Go to the previous session', group: 'Moving', keys: ['H'] },
      'session-next': { label: 'Go to the next session', group: 'Moving', keys: ['L'] },
      'prefix-w': { label: 'Move to another area…', group: 'Moving', keys: ['w'], opensLevel: true },
      'leader': { label: 'Leader key', group: 'Moving', keys: [' '] },
      'reload-preview': { label: 'Reload the preview page', group: 'Reading', keys: ['r'] },
      'write': { label: 'Write a message', group: 'Writing', keys: ['i'] },
    }
    expect(VIM_KEY_TABLE.map((entry) => entry.id).sort()).toEqual(Object.keys(expected).sort())
    for (const entry of VIM_KEY_TABLE) {
      const want = expected[entry.id]
      expect(Object.keys(entry).sort()).toEqual(['group', 'handler', 'id', 'keys', 'label', ...(want.opensLevel ? ['opensLevel'] : [])].sort())
      expect([entry.id, entry.label, entry.group, entry.keys, entry.opensLevel]).toEqual([entry.id, want.label, want.group, want.keys, want.opensLevel])
      expect(typeof entry.handler).toBe('function')
    }
  })

  it('has no Ctrl+d, Ctrl+u or z entry and leaves PageUp and PageDown native', () => {
    expect(VIM_KEY_TABLE.flatMap((entry) => entry.keys)).not.toContain('z')
    expect(VIM_KEY_TABLE.flatMap((entry) => entry.keys)).not.toContain('d')
    expect(VIM_KEY_TABLE.flatMap((entry) => entry.keys)).not.toContain('u')
    const transcript = document.createElement('div')
    transcript.setAttribute('data-focus-region', 'transcript')
    transcript.tabIndex = -1
    document.body.appendChild(transcript)
    renderMode()
    for (const key of ['d', 'u']) {
      const chord = press(transcript, key, { ctrlKey: true })
      expect([key, chord.defaultPrevented]).toEqual([key, false])
    }
    const z = actPress(transcript, 'z')
    expect(z.defaultPrevented).toBe(true)
    expect(vimWriteHintElement()).not.toBeNull()
    hideVimWriteHint()
    for (const key of ['PageUp', 'PageDown']) {
      const event = actPress(transcript, key)
      expect([key, event.defaultPrevented]).toEqual([key, false])
    }
    expect(pendingVimPrefix()).toBeNull()
  })

  it('shares no place: no two entries have the same keys, and only a wait opener may start a longer entry', () => {
    const places = VIM_KEY_TABLE.map((entry) => JSON.stringify(entry.keys))
    expect(new Set(places).size).toBe(VIM_KEY_TABLE.length)
    const opensLonger = (entry: (typeof VIM_KEY_TABLE)[number]) =>
      entry.keys.length === 1 && VIM_KEY_TABLE.some((other) => other.keys.length > 1 && other.keys[0] === entry.keys[0])
    for (const entry of VIM_KEY_TABLE) {
      expect(entry.keys.length).toBeGreaterThan(0)
      for (const other of VIM_KEY_TABLE) {
        if (entry === other) continue
        const shared = entry.keys.length >= other.keys.length
          && other.keys.every((key, index) => entry.keys[index] === key)
        if (!shared || entry.keys.length === other.keys.length) continue
        // The shorter opening of a longer entry must be its single-key wait opener, never a command.
        expect([other.id, opensLonger(other)]).toEqual([other.id, true])
        expect(entry.keys.length).toBeGreaterThan(other.keys.length)
      }
    }
    // Every single key is owned by exactly one entry.
    for (const entry of VIM_KEY_TABLE) {
      if (entry.keys.length !== 1) continue
      const same = VIM_KEY_TABLE.filter((other) => other.keys.length === 1 && other.keys[0] === entry.keys[0])
      expect([entry.id, same.length]).toEqual([entry.id, 1])
    }
  })

  it('matches case, Space, and the physical key on a layout without Latin letters', () => {
    const event = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init)
    expect(singleKeyEntry(event({ key: 'g' }))?.id).toBe('prefix-g')
    expect(singleKeyEntry(event({ key: 'G', shiftKey: true }))?.id).toBe('move-last')
    expect(singleKeyEntry(event({ key: 'g', shiftKey: true }))).toBeUndefined()
    expect(singleKeyEntry(event({ key: ' ' }))?.id).toBe('leader')
    expect(singleKeyEntry(event({ key: 'п', code: 'KeyG' }))?.id).toBe('prefix-g')
    expect(singleKeyEntry(event({ key: 'П', code: 'KeyG', shiftKey: true }))?.id).toBe('move-last')
    expect(keyMatches('G', event({ key: 'п', code: 'KeyG', shiftKey: true }))).toBe(true)
    expect(entriesExtending(['g'], event({ key: 'п', code: 'KeyG' }))[0]?.id).toBe('move-first')
    expect(isModifierKey('Shift')).toBe(true)
    expect(isModifierKey('j')).toBe(false)
  })

  it('labels the sheet\u2019s keys from the table', () => {
    expect(vimKeyLabel(' ')).toBe('Space')
    expect(vimKeyLabel('g')).toBe('g')
  })
})

describe('Vim mode — the pending prefix machine', () => {
  it('lists exactly these moves', () => {
    expect(vimPrefixMachine.moves()).toEqual([
      ['idle', 'begin'],
      ['idle', 'reset'],
      ['pending', 'open'],
      ['pending', 'back'],
      ['pending', 'complete'],
      ['pending', 'end'],
      ['pending', 'repeat'],
      ['pending', 'reset'],
    ])
  })

  it('rejects every move its table does not list', () => {
    const listed = new Set(vimPrefixMachine.moves().map(([state, event]) => `${state}/${event}`))
    for (const state of [VIM_PREFIX_IDLE, { kind: 'pending', first: 'g', path: [] } as const]) {
      for (const event of [{ type: 'begin', first: 'g' } as const, { type: 'complete' } as const, { type: 'end' } as const, { type: 'repeat' } as const, { type: 'reset' } as const]) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => vimPrefixMachine.transition(state, event)).toThrow(IllegalTransition)
      }
    }
  })

  it('moves only through the holder functions', () => {
    expect(pendingVimPrefix()).toBeNull()
    beginVimPrefix('g')
    expect(pendingVimPrefix()).toBe('g')
    repeatVimPrefix()
    expect(pendingVimPrefix()).toBe('g')
    completeVimPrefix()
    expect(pendingVimPrefix()).toBeNull()
    beginVimPrefix('w')
    endVimPrefix()
    expect(pendingVimPrefix()).toBeNull()
    beginVimPrefix(' ')
    expect(pendingVimPrefix()).toBe(' ')
    resetVimPrefix()
    expect(pendingVimPrefix()).toBeNull()
  })

  it('waits with no timer until a key ends or completes it', () => {
    const transcript = document.createElement('div')
    transcript.setAttribute('data-focus-region', 'transcript')
    document.body.appendChild(transcript)
    renderMode()
    const original = globalThis.setTimeout
    const timers: unknown[] = []
    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
      timers.push(args[0])
      return original(...args)
    }) as typeof setTimeout
    try {
      press(transcript, 'g')
    } finally {
      globalThis.setTimeout = original
    }
    expect(timers).toEqual([])
    expect(pendingVimPrefix()).toBe('g')
  })

  it('ends a wait on any other key and lets that key act as itself', () => {
    const transcript = renderTranscript()
    renderMode()
    actPress(transcript, 'g')
    expect(pendingVimPrefix()).toBe('g')
    actPress(transcript, 'j')
    expect(pendingVimPrefix()).toBeNull()
    expect(transcript.scrollTop).toBe(60)

    actPress(transcript, 'g')
    actPress(transcript, 'w')
    expect(pendingVimPrefix()).toBe('w')
    resetVimPrefix()

    actPress(transcript, ' ')
    expect(pendingVimPrefix()).toBe(' ')
    actPress(transcript, 'k')
    expect(pendingVimPrefix()).toBeNull()
    expect(transcript.scrollTop).toBe(0)
  })

  it('completes g g and G at the transcript ends', () => {
    const transcript = renderTranscript()
    transcript.scrollTop = 300
    renderMode()
    actPress(transcript, 'g')
    actPress(transcript, 'g')
    expect(transcript.scrollTop).toBe(0)
    expect(pendingVimPrefix()).toBeNull()
    actPress(transcript, 'G', { shiftKey: true })
    expect(transcript.scrollTop).toBe(900)
    expect(pendingVimPrefix()).toBeNull()
  })

  it('keeps waiting when the first key is held down', () => {
    const transcript = document.createElement('div')
    transcript.setAttribute('data-focus-region', 'transcript')
    document.body.appendChild(transcript)
    let moves = 0
    transcript.addEventListener('keydown', (event) => { if (event.key.length > 1) moves++ })
    renderMode()
    press(transcript, 'g')
    press(transcript, 'g', { repeat: true })
    expect(pendingVimPrefix()).toBe('g')
    expect(moves).toBe(0)
    press(transcript, 'g')
    expect(pendingVimPrefix()).toBeNull()
    expect(moves).toBe(1)
  })

  it('ends a wait on Escape without closing anything else', () => {
    const transcript = document.createElement('div')
    transcript.setAttribute('data-focus-region', 'transcript')
    document.body.appendChild(transcript)
    const shortcut = mock(() => {})
    registerShortcut({ key: 'Escape' }, shortcut)
    renderMode()
    press(transcript, 'g')
    expect(pendingVimPrefix()).toBe('g')
    const away = press(transcript, 'Escape')
    expect(pendingVimPrefix()).toBeNull()
    expect(away.defaultPrevented).toBe(true)
    expect(shortcut).not.toHaveBeenCalled()
  })

  it('ends a wait on a non-printable key and lets it act as itself', () => {
    const transcript = renderTranscript()
    renderMode()
    actPress(transcript, 'g')
    actPress(transcript, 'ArrowDown')
    expect(pendingVimPrefix()).toBeNull()
    // The transcript's own arrow handling ran (three lines, not one j step).
    expect(transcript.scrollTop).toBe(60)
  })

  it('ends a wait when the focused widget handles the next key', () => {
    const region = document.createElement('div')
    region.setAttribute('data-focus-region', 'transcript')
    const button = document.createElement('button')
    region.appendChild(button)
    document.body.appendChild(region)
    let handled = 0
    button.addEventListener('keydown', (event) => {
      handled += 1
      event.preventDefault()
    })
    renderMode()
    press(region, 'g')
    expect(pendingVimPrefix()).toBe('g')
    press(button, 'x')
    expect(handled).toBe(1)
    expect(pendingVimPrefix()).toBeNull()
    expect(vimWriteHintElement()).toBeNull()
  })
})

describe('Vim mode — Space activates focused controls and leads elsewhere', () => {
  it('leaves Space to native and ARIA controls that Space activates', () => {
    const button = document.createElement('button')
    const span = document.createElement('span')
    button.appendChild(span)
    const details = document.createElement('details')
    const summary = document.createElement('summary')
    details.appendChild(summary)
    const link = document.createElement('a')
    link.href = '#here'
    document.body.append(button, details, link)
    const controls: Array<[string, HTMLElement]> = [
      ['button', button],
      ['button child', span],
      ['summary', summary],
      ['link', link],
    ]
    for (const role of ['button', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'checkbox', 'radio', 'option', 'link']) {
      const el = document.createElement('div')
      el.setAttribute('role', role)
      el.tabIndex = 0
      document.body.appendChild(el)
      controls.push([`role ${role}`, el])
    }
    renderMode()
    for (const [name, target] of controls) {
      const event = press(target, ' ')
      expect([name, event.defaultPrevented, pendingVimPrefix()]).toEqual([name, false, null])
      expect(vimWriteHintElement()).toBeNull()
    }
  })

  it('keeps Space as the leader off controls and ends a wait on a control', () => {
    const transcript = renderTranscript()
    const button = document.createElement('button')
    transcript.appendChild(button)
    renderMode()
    const leader = actPress(transcript, ' ')
    expect(leader.defaultPrevented).toBe(true)
    expect(pendingVimPrefix()).toBe(' ')
    const onButton = actPress(button, ' ')
    expect(onButton.defaultPrevented).toBe(false)
    expect(pendingVimPrefix()).toBeNull()
    press(transcript, 'g')
    expect(pendingVimPrefix()).toBe('g')
    const afterG = actPress(button, ' ')
    expect(afterG.defaultPrevented).toBe(false)
    expect(pendingVimPrefix()).toBeNull()
  })
})

describe('Vim mode — every printable key in every area', () => {
  it('types nothing in the sidebar, the transcript, a scroll-capture viewer or the page', () => {
    const { row, transcript, viewer } = areas()
    renderMode()
    const targets: Array<{ name: string; target: Element; focusOn?: HTMLElement }> = [
      { name: 'sidebar', target: row, focusOn: row },
      { name: 'transcript', target: transcript, focusOn: transcript },
      { name: 'dock viewer', target: viewer, focusOn: viewer },
      { name: 'page body', target: document.body },
    ]
    for (const area of targets) {
      if (area.focusOn) area.focusOn.focus()
      else (document.activeElement as HTMLElement | null)?.blur?.()
      for (const key of PRINTABLE_KEYS) {
        const event = press(area.target, key, initFor(key))
        // Space on a focused button belongs to the button, not the leader.
        const controlSpace = area.name === 'sidebar' && key === ' '
        expect([area.name, key, event.defaultPrevented]).toEqual([area.name, key, !controlSpace])
        resetVimPrefix()
        hideVimWriteHint()
      }
    }
  })
})

describe('Vim mode — text fields keep every key', () => {
  it('leaves input, textarea, select and contenteditable presses alone', () => {
    const viewer = document.createElement('div')
    viewer.setAttribute('data-scroll-capture', '')
    const viewerField = document.createElement('input')
    viewer.appendChild(viewerField)
    document.body.appendChild(viewer)
    const content = document.createElement('div')
    content.setAttribute('contenteditable', 'true')
    const inner = document.createElement('span')
    content.appendChild(inner)
    document.body.appendChild(content)
    const fields: Array<[string, Element]> = [
      ['input', document.body.appendChild(document.createElement('input'))],
      ['textarea', document.body.appendChild(document.createElement('textarea'))],
      ['select', document.body.appendChild(document.createElement('select'))],
      ['contenteditable', inner],
      ['viewer input', viewerField],
    ]
    renderMode()
    for (const [name, field] of fields) {
      for (const key of ['h', 'j', 'k', 'l', 'g', 'G', 'r', 'i', 'x', ' ', '?']) {
        const event = press(field, key, initFor(key))
        expect([name, key, event.defaultPrevented]).toEqual([name, key, false])
      }
    }
    expect(pendingVimPrefix()).toBeNull()
    expect(vimWriteHintElement()).toBeNull()
  })
})

describe('Vim mode — modifiers, IME and widget handlers', () => {
  it('leaves modifier chords to the app', () => {
    const transcript = document.createElement('div')
    transcript.setAttribute('data-focus-region', 'transcript')
    document.body.appendChild(transcript)
    const mod = mock(() => {})
    const alt = mock(() => {})
    registerShortcut({ key: 'K', mod: true }, mod)
    registerShortcut({ key: 'X', alt: true }, alt)
    renderMode()
    const chord = press(transcript, 'k', MOD)
    expect(mod).toHaveBeenCalledTimes(1)
    expect(chord.defaultPrevented).toBe(true)
    const altChord = press(transcript, 'x', { altKey: true })
    expect(alt).toHaveBeenCalledTimes(1)
    expect(altChord.defaultPrevented).toBe(true)
    const altJ = press(transcript, 'j', { altKey: true })
    expect(altJ.defaultPrevented).toBe(false)
    const ctrlJ = press(transcript, 'j', { ctrlKey: true, metaKey: true })
    expect(ctrlJ.defaultPrevented).toBe(false)
    expect(pendingVimPrefix()).toBeNull()
    expect(vimWriteHintElement()).toBeNull()
  })

  it('ends a pending wait on a modifier chord and lets the chord act as itself', () => {
    const transcript = renderTranscript()
    transcript.scrollTop = 300
    const mod = mock(() => {})
    registerShortcut({ key: 'G', mod: true }, mod)
    renderMode()
    press(transcript, 'g')
    expect(pendingVimPrefix()).toBe('g')
    const chord = press(transcript, 'g', MOD)
    expect(mod).toHaveBeenCalledTimes(1)
    expect(chord.defaultPrevented).toBe(true)
    expect(transcript.scrollTop).toBe(300)
    expect(pendingVimPrefix()).toBeNull()
  })

  it('ends a pending wait on Cmd, Ctrl or Alt without running go-first', () => {
    const transcript = renderTranscript()
    transcript.scrollTop = 300
    renderMode()
    for (const chord of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }]) {
      press(transcript, 'g')
      expect(pendingVimPrefix()).toBe('g')
      const event = press(transcript, 'g', chord)
      expect([chord, event.defaultPrevented]).toEqual([chord, false])
      expect(transcript.scrollTop).toBe(300)
      expect(pendingVimPrefix()).toBeNull()
    }
  })

  it('ignores keys during IME composition', () => {
    const transcript = document.createElement('div')
    transcript.setAttribute('data-focus-region', 'transcript')
    document.body.appendChild(transcript)
    renderMode()
    const composing = press(transcript, 'j', { isComposing: true })
    expect(composing.defaultPrevented).toBe(false)
    const process = press(transcript, 'j', { keyCode: 229 } as KeyboardEventInit)
    expect(process.defaultPrevented).toBe(false)
    expect(pendingVimPrefix()).toBeNull()
    expect(vimWriteHintElement()).toBeNull()
  })

  it('runs after the focused widget’s own handlers', () => {
    const region = document.createElement('div')
    region.setAttribute('data-focus-region', 'transcript')
    const button = document.createElement('button')
    region.appendChild(button)
    document.body.appendChild(region)
    let handled = 0
    button.addEventListener('keydown', (event) => {
      handled += 1
      event.preventDefault()
    })
    const stopped = document.createElement('button')
    stopped.addEventListener('keydown', (event) => { event.stopPropagation() })
    region.appendChild(stopped)
    renderMode()
    const event = press(button, 'h')
    expect(handled).toBe(1)
    expect(event.defaultPrevented).toBe(true)
    expect(vimWriteHintElement()).toBeNull()
    const swallowed = press(stopped, 'h')
    expect(swallowed.defaultPrevented).toBe(false)
    expect(vimWriteHintElement()).toBeNull()
    expect(pendingVimPrefix()).toBeNull()
  })

  it('stays out from behind a dialog', () => {
    const transcript = renderTranscript()
    renderMode()
    pushLayer({ kind: 'dialog', close: () => {} })
    actPress(transcript, 'j')
    expect(transcript.scrollTop).toBe(0)
    expect(pendingVimPrefix()).toBeNull()
    expect(vimWriteHintElement()).toBeNull()
  })

  it('ends a pending wait on the next key behind a dialog without acting or consuming Escape', () => {
    const transcript = renderTranscript()
    transcript.scrollTop = 300
    let closed = 0
    renderMode()
    press(transcript, 'g')
    const first = pushLayer({ kind: 'dialog', close: () => { closed += 1 } })
    actPress(transcript, 'g')
    expect(transcript.scrollTop).toBe(300)
    expect(pendingVimPrefix()).toBeNull()
    removeLayer(first)
    press(transcript, 'g')
    pushLayer({ kind: 'dialog', close: () => { closed += 1 } })
    const escape = actPress(transcript, 'Escape')
    expect(closed).toBe(1)
    expect(escape.defaultPrevented).toBe(true)
    expect(pendingVimPrefix()).toBeNull()
  })
})

describe('Vim mode — file and diff viewers stop counting as typing', () => {
  it('moves and swallows keys in a scroll-capture viewer while the mode is on', () => {
    const { viewer } = areas()
    const seen: string[] = []
    viewer.addEventListener('keydown', (event) => { if (event.key.startsWith('Arrow')) seen.push(event.key) })
    viewer.focus()
    renderMode()
    const unknown = press(viewer, 'x')
    expect(unknown.defaultPrevented).toBe(true)
    expect(vimWriteHintElement()).not.toBeNull()
    const down = press(viewer, 'j')
    expect(down.defaultPrevented).toBe(true)
    expect(seen).toEqual(['ArrowDown'])
    const left = press(viewer, 'h')
    expect(left.defaultPrevented).toBe(true)
    expect(seen).toEqual(['ArrowDown', 'ArrowLeft'])
  })

  it('keeps the viewer’s keys with the mode off', () => {
    const { viewer } = areas()
    viewer.focus()
    renderMode(false)
    const event = press(viewer, 'h')
    expect(event.defaultPrevented).toBe(false)
    expect(vimWriteHintElement()).toBeNull()
  })
})

describe('Vim mode — preview frames and the terminal', () => {
  function PreviewFrameHost({ frameRef }: { frameRef: RefObject<HTMLIFrameElement | null> }) {
    useFrameKeys(frameRef)
    return <iframe ref={frameRef} title="Preview page" />
  }

  function TerminalRegionHarness() {
    useFocusRegions(true)
    return (
      <>
        <div data-focus-region="sidebar"><button id="side-row" type="button">Row</button></div>
        <div data-focus-region="transcript" data-region-self="" tabIndex={-1} />
        <div data-focus-region="composer"><textarea id="composer-input" aria-label="Composer" /></div>
        <div data-focus-region="dock"><textarea id="xterm-input" aria-label="Terminal input" /></div>
      </>
    )
  }

  it('replays a bare key forwarded from a focused preview frame and runs its table entry', async () => {
    const scrolls: number[] = []
    const frameRef = { current: null as HTMLIFrameElement | null }
    setVimPreviewTarget({ scrollByLines: (lines) => scrolls.push(lines), scrollToEdge: () => {}, reload: () => {} })
    render(<div data-focus-region="dock"><PreviewFrameHost frameRef={frameRef} /></div>)
    const frame = frameRef.current!
    renderMode()
    frame.focus()
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        data: { ns: FRAME_KEYS_NS, v: 1, type: 'key', key: 'j' },
        source: frame.contentWindow,
      }))
    })
    expect(scrolls).toEqual([3])
  })

  it('keeps every key for the terminal and F6 still leaves it', async () => {
    render(<TerminalRegionHarness />)
    const input = document.getElementById('xterm-input') as HTMLTextAreaElement
    const seen: string[] = []
    input.addEventListener('keydown', (event) => seen.push((event as KeyboardEvent).key))
    let composerRequests = 0
    const onComposer = () => { composerRequests += 1 }
    window.addEventListener('focus-chat-input', onComposer)
    try {
      renderMode()
      input.focus()
      for (const key of ['j', 'k', 'h', 'l', 'g', 'G', 'i', 'Enter', ' ']) {
        const init = key === 'G' ? { shiftKey: true } : {}
        const event = await actPress(input, key, init)
        expect([key, event.defaultPrevented]).toEqual([key, false])
      }
      expect(seen).toEqual(['j', 'k', 'h', 'l', 'g', 'G', 'i', 'Enter', ' '])
      expect(document.activeElement).toBe(input)
      expect(composerRequests).toBe(0)
      expect(vimWriteHintElement()).toBeNull()

      // F6 leaves the dock for the next area in the real order (sidebar, wrapping past status).
      await actPress(input, 'F6')
      expect(document.activeElement?.id).toBe('side-row')
      // Shift+F6 returns to the terminal surface.
      await actPress(document.getElementById('side-row')!, 'F6', { shiftKey: true })
      expect(document.activeElement).toBe(input)
    } finally {
      window.removeEventListener('focus-chat-input', onComposer)
    }
  })
})

describe('Vim mode — the quiet write strip', () => {
  it('shows i for an unbound bare key and goes on the next key or press', () => {
    const transcript = document.createElement('div')
    transcript.setAttribute('data-focus-region', 'transcript')
    document.body.appendChild(transcript)
    renderMode()
    const unknown = press(transcript, 'x')
    expect(unknown.defaultPrevented).toBe(true)
    const hint = vimWriteHintElement()
    expect(hint).not.toBeNull()
    expect(hint?.getAttribute('role')).toBe('status')
    expect(hint?.getAttribute('aria-live')).toBe('polite')
    expect(hint?.textContent).toBe('Press i to write')
    expect(hint?.className).toContain('pointer-events-none')
    expect(hint?.hasAttribute('tabindex')).toBe(false)
    press(transcript, 'j')
    expect(vimWriteHintElement()).toBeNull()
    press(transcript, 'x')
    expect(vimWriteHintElement()).not.toBeNull()
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(vimWriteHintElement()).toBeNull()
  })

  it('ends a pending prefix and hides the strip when focus enters a field', () => {
    const transcript = document.createElement('div')
    transcript.setAttribute('data-focus-region', 'transcript')
    document.body.appendChild(transcript)
    const field = document.createElement('textarea')
    document.body.appendChild(field)
    renderMode()
    press(transcript, 'x')
    press(transcript, 'g')
    expect(pendingVimPrefix()).toBe('g')
    field.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    expect(pendingVimPrefix()).toBeNull()
    expect(vimWriteHintElement()).toBeNull()
  })

  it('goes away when the mode is disposed', () => {
    const transcript = document.createElement('div')
    transcript.setAttribute('data-focus-region', 'transcript')
    document.body.appendChild(transcript)
    renderMode()
    press(transcript, 'x')
    expect(vimWriteHintElement()).not.toBeNull()
    dispose?.()
    dispose = null
    expect(vimWriteHintElement()).toBeNull()
  })
})

describe('Vim mode — motion keys press arrows, Home and End into the area in front', () => {
  it('sends each motion as the matching named key into the focused region', () => {
    const dock = document.createElement('div')
    dock.setAttribute('data-focus-region', 'dock')
    const button = document.createElement('button')
    button.tabIndex = 0
    dock.appendChild(button)
    document.body.appendChild(dock)
    const seen: string[] = []
    button.addEventListener('keydown', (event) => { if (event.key.length > 1) seen.push(event.key) })
    button.focus()
    renderMode()
    for (const key of ['h', 'j', 'k', 'l']) expect(press(button, key).defaultPrevented).toBe(true)
    press(button, 'g')
    expect(pendingVimPrefix()).toBe('g')
    press(button, 'g')
    press(button, 'G', { shiftKey: true })
    expect(seen).toEqual(['ArrowLeft', 'ArrowDown', 'ArrowUp', 'ArrowRight', 'Home', 'End'])
    expect(pendingVimPrefix()).toBeNull()
  })

  it('moves between the sidebar’s own rows with j, k, h, gg and G', () => {
    render(<SidebarHarness />)
    const workspace = screen.getByRole('button', { name: 'Workspace' })
    const one = screen.getByRole('button', { name: 'One' })
    const two = screen.getByRole('button', { name: 'Two' })
    one.focus()
    renderMode()
    press(one, 'j')
    expect(document.activeElement).toBe(two)
    press(two, 'k')
    expect(document.activeElement).toBe(one)
    press(one, 'h')
    expect(document.activeElement).toBe(workspace)
    one.focus()
    press(one, 'g')
    press(one, 'g')
    expect(document.activeElement).toBe(workspace)
    // With two-key dispatch the second press targets the focused row.
    press(document.activeElement as Element, 'G', { shiftKey: true })
    expect(document.activeElement).toBe(two)
  })

  it('leaves native arrow, Home and End presses to the browser and the widget', () => {
    const transcript = renderTranscript()
    transcript.scrollTop = 300
    for (const on of [false, true]) {
      renderMode(on)
      for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End']) {
        const event = nativePress(transcript, key)
        expect([on, key, event.defaultPrevented, transcript.scrollTop]).toEqual([on, key, false, 300])
      }
    }
  })

  it('skips the Vim step when a widget already handled the synthetic press', () => {
    const transcript = renderTranscript()
    transcript.scrollTop = 300
    transcript.addEventListener('keydown', (event) => { if (event.key === 'ArrowDown') event.preventDefault() })
    renderMode()
    const handled = actPress(transcript, 'ArrowDown')
    expect(handled.defaultPrevented).toBe(true)
    expect(transcript.scrollTop).toBe(300)
  })

  it('scrolls the transcript three lines per step and stops at either end', () => {
    const transcript = renderTranscript()
    transcript.focus()
    transcript.scrollTop = 300
    renderMode()
    actPress(transcript, 'j')
    expect(transcript.scrollTop).toBe(360)
    actPress(transcript, 'k')
    expect(transcript.scrollTop).toBe(300)
    expect(hook?.isFollowing()).toBe(false)
    transcript.scrollTop = 300
    actPress(transcript, 'k')
    expect(transcript.scrollTop).toBe(240)
    transcript.scrollTop = 300
    actPress(transcript, 'g')
    actPress(transcript, 'g')
    expect(transcript.scrollTop).toBe(0)
    actPress(transcript, 'k')
    expect(transcript.scrollTop).toBe(0)
    actPress(transcript, 'G', { shiftKey: true })
    expect(transcript.scrollTop).toBe(900)
    actPress(transcript, 'j')
    expect(transcript.scrollTop).toBe(900)
  })

  it('falls back to the transcript when nothing has focus', () => {
    const transcript = renderTranscript()
    transcript.scrollTop = 300
    renderMode()
    actPress(document.body, 'j')
    expect(transcript.scrollTop).toBe(360)
    actPress(document.body, 'k')
    expect(transcript.scrollTop).toBe(300)
  })
})
