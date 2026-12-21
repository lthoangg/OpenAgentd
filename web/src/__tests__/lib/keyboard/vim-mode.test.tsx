/**
 * Vim mode over the preview page and the keyboard layers: r reloads the
 * canvas tab in front, j/k over the dock page ask it to scroll three lines,
 * an open dialog keeps the gate out, and no table key is an app shortcut.
 *
 * The dispatcher and its editable/layer rules are real here (not stubbed).
 */
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'

import { appShortcutChords } from '@/lib/app-shortcuts'
import { matchChord } from '@/lib/keyboard/chord'
import { _resetKeyboardForTests } from '@/lib/keyboard/dispatcher'
import { pushLayer } from '@/lib/keyboard/layers'
import { installVimModeBindings } from '@/lib/keyboard/vim-bindings'
import { VIM_KEY_TABLE } from '@/lib/keyboard/vim-key-table'
import { setVimPreviewTarget, type VimPreviewTarget } from '@/lib/keyboard/vim-preview'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'

let dispose: (() => void) | null = null

function press(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

/** A dock region holding the focused preview iframe, as the canvas draws it. */
function dockPreview() {
  const dock = document.createElement('div')
  dock.setAttribute('data-focus-region', 'dock')
  const frame = document.createElement('iframe')
  frame.tabIndex = -1
  dock.appendChild(frame)
  document.body.appendChild(dock)
  frame.focus()
  return { dock, frame }
}

function previewTarget() {
  const scrolls: number[] = []
  const edges: string[] = []
  let reloaded = 0
  const target = {
    scrollByLines: (lines: number) => scrolls.push(lines),
    scrollToEdge: (edge: 'top' | 'bottom') => edges.push(edge),
    reload: () => { reloaded += 1 },
  } as VimPreviewTarget & { scrollToEdge: (edge: 'top' | 'bottom') => void }
  setVimPreviewTarget(target)
  return { scrolls, edges, reloaded: () => reloaded }
}

function renderMode(on: boolean) {
  useDisplayPrefsStore.getState().setVimMode(on)
  if (on) dispose = installVimModeBindings()
}

beforeEach(() => {
  _resetKeyboardForTests()
  useDisplayPrefsStore.setState({ vimMode: false })
})

afterEach(() => {
  dispose?.()
  dispose = null
  _resetKeyboardForTests()
  setVimPreviewTarget(null)
  useDisplayPrefsStore.setState({ vimMode: false })
  document.body.innerHTML = ''
})

describe('Vim mode — which key', () => {
  it('never shares a place with an app shortcut on either platform', () => {
    const platforms = ['macos', 'windows', 'linux', 'ios', 'android'] as const
    for (const os of platforms) {
      for (const entry of VIM_KEY_TABLE) {
        for (const key of entry.keys) {
          const pressInit: KeyboardEventInit = { key, shiftKey: key !== key.toLowerCase() }
          const event = new KeyboardEvent('keydown', pressInit)
          for (const app of appShortcutChords()) {
            expect([os, key, matchChord(event, app, os)]).toEqual([os, key, false])
          }
        }
      }
    }
  })
})

describe('Vim mode — the preview page in front', () => {
  it('does nothing with the mode off', () => {
    const { frame } = dockPreview()
    const preview = previewTarget()
    renderMode(false)
    press(frame, 'j')
    press(frame, 'r')
    expect(preview.scrolls).toEqual([])
    expect(preview.reloaded()).toBe(0)
  })

  it('asks the dock preview page to scroll three lines both ways and to reload', () => {
    const { frame } = dockPreview()
    const preview = previewTarget()
    renderMode(true)
    press(frame, 'j')
    press(frame, 'k')
    press(frame, 'r')
    expect(preview.scrolls).toEqual([3, -3])
    expect(preview.reloaded()).toBe(1)
  })

  it('asks the dock preview page to go to its top on g g and its bottom on G', () => {
    const { frame } = dockPreview()
    const preview = previewTarget()
    renderMode(true)
    press(frame, 'g')
    press(frame, 'g')
    press(frame, 'G', { shiftKey: true })
    expect(preview.edges).toEqual(['top', 'bottom'])
    expect(preview.scrolls).toEqual([])
  })

  it('scrolls the dock preview page on j and k from a focused control in the dock', () => {
    const dock = document.createElement('div')
    dock.setAttribute('data-focus-region', 'dock')
    const button = document.createElement('button')
    dock.appendChild(button)
    document.body.appendChild(dock)
    const seen: string[] = []
    button.addEventListener('keydown', (event) => { if (event.key.length > 1) seen.push(event.key) })
    const preview = previewTarget()
    renderMode(true)
    button.focus()
    press(button, 'j')
    press(button, 'k')
    expect(preview.scrolls).toEqual([3, -3])
    expect(seen).toEqual([])
  })

  it('sends Home and End to a focused control in the dock, not the preview page', () => {
    const dock = document.createElement('div')
    dock.setAttribute('data-focus-region', 'dock')
    const button = document.createElement('button')
    dock.appendChild(button)
    document.body.appendChild(dock)
    const seen: string[] = []
    button.addEventListener('keydown', (event) => { if (event.key.length > 1) seen.push(event.key) })
    const preview = previewTarget()
    renderMode(true)
    button.focus()
    press(button, 'g')
    press(button, 'g')
    press(button, 'G', { shiftKey: true })
    expect(seen).toEqual(['Home', 'End'])
    expect(preview.edges).toEqual([])
  })

  it('keeps the mode keys out while a dialog is open', () => {
    const { frame } = dockPreview()
    const preview = previewTarget()
    renderMode(true)
    pushLayer({ kind: 'dialog', close: () => {} })
    press(frame, 'j')
    press(frame, 'r')
    expect(preview.scrolls).toEqual([])
    expect(preview.reloaded()).toBe(0)
  })
})
