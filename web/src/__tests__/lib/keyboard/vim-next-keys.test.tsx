/**
 * Vim mode's next-keys strip: the quiet bottom strip that lists the keys
 * following a pending g, w or leader prefix, read from the one key table.
 * Covers opening the strip, a leader group level with Backspace, Esc, a
 * pending prefix with an unlisted key, every table entry having a row, the
 * configurable leader, and Space no longer paging the transcript.
 */
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { act, render, screen } from '@testing-library/react'

import { useAutoFollowScroll } from '@/hooks/useAutoFollowScroll'
import { _resetKeyboardForTests } from '@/lib/keyboard/dispatcher'
import { installVimModeBindings } from '@/lib/keyboard/vim-bindings'
import { hideVimWriteHint, vimWriteHintElement } from '@/lib/keyboard/vim-hint'
import { VIM_KEY_TABLE } from '@/lib/keyboard/vim-key-table'
import { pendingVimPrefix, resetVimPrefix } from '@/lib/keyboard/vim-prefix'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'

let dispose: (() => void) | null = null
let hook: ReturnType<typeof useAutoFollowScroll> | null = null

function press(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

function actPress(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  let event!: KeyboardEvent
  act(() => { event = press(target, key, init) })
  return event
}

function actPressKey(target: EventTarget, key: string) {
  return actPress(target, key, { shiftKey: /^[A-Z]$/.test(key) })
}

const strip = () => document.querySelector<HTMLElement>('[data-vim-next-keys]')
const stripText = () => strip()?.textContent ?? ''

function rows(): { key: string; label: string }[] {
  const el = strip()
  if (!el) return []
  return [...el.querySelectorAll<HTMLElement>('[data-vim-next-key]')].map((row) => ({
    key: row.getAttribute('data-vim-next-key') ?? '',
    label: row.textContent ?? '',
  }))
}

function rowKeys(): string[] {
  return rows().map((row) => row.key)
}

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

function renderTranscript() {
  render(<TranscriptHarness />)
  const el = screen.getByTestId('transcript')
  el.style.lineHeight = '20px'
  Object.defineProperty(el, 'scrollHeight', { value: 1000, configurable: true, writable: true })
  Object.defineProperty(el, 'clientHeight', { value: 100, configurable: true, writable: true })
  el.scrollTop = 0
  el.focus()
  return el
}

function renderMode() {
  useDisplayPrefsStore.getState().setVimMode(true)
  dispose = installVimModeBindings()
}

function topLevelKeys(): string[] {
  return VIM_KEY_TABLE.filter((entry) => entry.keys.length === 1).map((entry) => entry.keys[0])
}

function nextKeysAfter(prefix: readonly string[]): string[] {
  return [
    ...new Set(
      VIM_KEY_TABLE.filter(
        (entry) => entry.keys.length > prefix.length && prefix.every((key, index) => entry.keys[index] === key),
      ).map((entry) => entry.keys[prefix.length]),
    ),
  ]
}

beforeEach(() => {
  _resetKeyboardForTests()
  resetVimPrefix()
  hideVimWriteHint()
  useDisplayPrefsStore.setState({ vimMode: false, vimLeader: ' ' })
})

afterEach(() => {
  dispose?.()
  dispose = null
  _resetKeyboardForTests()
  resetVimPrefix()
  hideVimWriteHint()
  useDisplayPrefsStore.setState({ vimMode: false, vimLeader: ' ' })
  document.body.innerHTML = ''
  hook = null
})

describe('Vim mode — the next-keys strip', () => {
  it('opens on the leader with the mode’s keys and takes no pointer or focus', () => {
    const transcript = renderTranscript()
    renderMode()
    expect(strip()).toBeNull()

    const event = actPress(transcript, ' ')
    expect(event.defaultPrevented).toBe(true)
    expect(pendingVimPrefix()).toBe(' ')

    const el = strip()
    expect(el).not.toBeNull()
    expect(el?.getAttribute('role')).toBe('status')
    expect(el?.getAttribute('aria-label')).toBe('Next keys')
    expect(el?.hasAttribute('tabindex')).toBe(false)
    expect(el?.className).toContain('pointer-events-none')
    expect(el?.className).toContain('fixed')
    expect(el?.className).toContain('bottom-')
    expect(el?.querySelector('button, input, select, a[href], [tabindex]')).toBeNull()
    expect(rowKeys()).toEqual(topLevelKeys())
    for (const label of ['Go to…', 'Move to another area…', 'Reload the preview page', 'Write a message', 'Leader key']) {
      expect(stripText()).toContain(label)
    }
    expect(el?.textContent).not.toContain('Go to the first item')

    actPress(transcript, 'Escape')
    expect(strip()).toBeNull()
  })

  it('opens a group key’s next level and Backspace goes up one level', () => {
    const transcript = renderTranscript()
    renderMode()
    actPress(transcript, ' ')
    expect(rowKeys()).toEqual(topLevelKeys())

    actPressKey(transcript, 'g')
    expect(pendingVimPrefix()).toBe(' ')
    expect(rowKeys()).toEqual(nextKeysAfter(['g']))
    expect(stripText()).toContain('Go to the first item')
    expect(stripText()).not.toContain('Reload the preview page')

    actPress(transcript, 'Backspace')
    expect(pendingVimPrefix()).toBe(' ')
    expect(rowKeys()).toEqual(topLevelKeys())
    expect(stripText()).toContain('Go to…')
  })

  it('ends the wait with Esc from the top or a group level and hides the strip', () => {
    const transcript = renderTranscript()
    renderMode()

    actPress(transcript, ' ')
    expect(strip()).not.toBeNull()
    actPressKey(transcript, 'g')
    expect(stripText()).toContain('Go to the first item')
    const fromGroup = actPress(transcript, 'Escape')
    expect(fromGroup.defaultPrevented).toBe(true)
    expect(pendingVimPrefix()).toBeNull()
    expect(strip()).toBeNull()

    actPressKey(transcript, 'g')
    expect(pendingVimPrefix()).toBe('g')
    expect(strip()).not.toBeNull()
    actPress(transcript, 'Escape')
    expect(pendingVimPrefix()).toBeNull()
    expect(strip()).toBeNull()
  })

  it('Backspace goes up from a group level and closes the wait at the top', () => {
    const transcript = renderTranscript()
    renderMode()
    actPress(transcript, ' ')
    actPressKey(transcript, 'g')
    expect(rowKeys()).toEqual(nextKeysAfter(['g']))

    actPress(transcript, 'Backspace')
    expect(rowKeys()).toEqual(topLevelKeys())
    // w is a group key with no continuation in the table yet: its level is
    // empty, and Backspace still goes back up to the leader top level.
    actPressKey(transcript, 'w')
    expect(pendingVimPrefix()).toBe(' ')
    expect(strip()).toBeNull()
    actPress(transcript, 'Backspace')
    expect(rowKeys()).toEqual(topLevelKeys())
    actPress(transcript, 'Backspace')
    expect(pendingVimPrefix()).toBeNull()
    expect(strip()).toBeNull()
  })

  it('lists only keys the table has after a pending prefix and an unlisted key ends it and acts as itself', () => {
    const transcript = renderTranscript()
    transcript.scrollTop = 300
    renderMode()

    actPressKey(transcript, 'g')
    expect(pendingVimPrefix()).toBe('g')
    expect(rowKeys()).toEqual(nextKeysAfter(['g']))
    expect(stripText()).toContain('Go to the first item')
    expect(stripText()).not.toContain('Reload the preview page')

    actPress(transcript, 'j')
    expect(pendingVimPrefix()).toBeNull()
    expect(strip()).toBeNull()
    expect(transcript.scrollTop).toBe(360)

    // w has no continuation in the key table yet: no key is invented for it.
    actPressKey(transcript, 'w')
    expect(pendingVimPrefix()).toBe('w')
    expect(nextKeysAfter(['w'])).toEqual([])
    expect(strip()).toBeNull()
    expect(rowKeys()).toEqual([])
    actPress(transcript, 'Escape')
    expect(pendingVimPrefix()).toBeNull()
  })

  it('gives every key in the table a row at its level and lists no key outside the table', () => {
    const transcript = renderTranscript()
    renderMode()
    const shown: { key: string; label: string }[] = []

    for (const entry of VIM_KEY_TABLE) {
      resetVimPrefix()
      actPress(transcript, ' ')
      const prefix = entry.keys.length === 1 ? null : entry.keys.slice(0, -1)
      if (prefix) for (const key of prefix) actPressKey(transcript, key)
      const nextKey = entry.keys[entry.keys.length - 1]
      const current = rows()
      shown.push(...current)
      expect([entry.id, current.some((row) => row.key === nextKey && row.label.includes(entry.label))]).toEqual([entry.id, true])
      const expected = prefix === null ? topLevelKeys() : nextKeysAfter(prefix)
      expect(current.map((row) => row.key).sort()).toEqual(expected.sort())
      resetVimPrefix()
    }

    // Every shown row names an entry in the table; no invented key or label.
    for (const row of shown) {
      expect(VIM_KEY_TABLE.some((entry) => row.label.includes(entry.label))).toBe(true)
      expect(VIM_KEY_TABLE.some((entry) => entry.keys.includes(row.key))).toBe(true)
    }
  })

  it('uses the recorded leader key as the prefix and shows the strip for it', () => {
    const transcript = renderTranscript()
    renderMode()
    useDisplayPrefsStore.setState({ vimLeader: ',' })

    actPress(transcript, ',')
    expect(pendingVimPrefix()).toBe(',')
    expect(strip()).not.toBeNull()
    expect(rowKeys()).toEqual(topLevelKeys())

    actPress(transcript, 'Escape')
    expect(strip()).toBeNull()
  })

  it('stops Space paging the transcript while the mode is on', () => {
    const transcript = renderTranscript()
    transcript.scrollTop = 300
    renderMode()

    const event = actPress(transcript, ' ')
    expect(event.defaultPrevented).toBe(true)
    expect(transcript.scrollTop).toBe(300)
    expect(pendingVimPrefix()).toBe(' ')
    expect(strip()).not.toBeNull()
    actPress(transcript, 'Escape')

    useDisplayPrefsStore.setState({ vimLeader: ',' })
    const swallowed = actPress(transcript, ' ')
    expect(swallowed.defaultPrevented).toBe(true)
    expect(transcript.scrollTop).toBe(300)
    expect(pendingVimPrefix()).toBeNull()
    expect(vimWriteHintElement()).not.toBeNull()
  })
})
