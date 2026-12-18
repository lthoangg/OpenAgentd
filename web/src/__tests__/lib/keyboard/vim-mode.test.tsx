/**
 * Vim mode's keys: routing across the reading areas, typing safety, and the
 * promise that no mode key is an app shortcut on either platform.
 *
 * The dispatcher and its editable/layer rules are real here (not stubbed):
 * the test is about what a press actually does to the sidebar, the
 * transcript and the preview page.
 */
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, render } from '@testing-library/react'

import { appShortcutChords } from '@/lib/app-shortcuts'
import { installVimModeBindings } from '@/lib/keyboard/vim-bindings'
import { matchChord } from '@/lib/keyboard/chord'
import { _resetKeyboardForTests } from '@/lib/keyboard/dispatcher'
import { useKeyLayer } from '@/lib/keyboard/hooks'
import { VIM_MODE_CHORDS, VIM_SCROLL_LINES, isVimModeKey } from '@/lib/keyboard/vim-keys'
import { resolveVimScrollTarget, scrollReadingSurface } from '@/lib/keyboard/vim-mode'
import { setVimPreviewTarget, type VimPreviewTarget } from '@/lib/keyboard/vim-preview'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'

function Harness({ dialog = false }: { dialog?: boolean }) {
  // A stand-in for an open dialog: the dispatcher swallows app keys behind it.
  useKeyLayer(dialog, { kind: 'dialog', onClose: () => {} })
  return null
}

/** Render the mode with its keys off, or installed as the app does when on. */
function renderMode(on: boolean, dialog = false) {
  useDisplayPrefsStore.getState().setVimMode(on)
  if (on) installVimModeBindings()
  return render(<Harness dialog={dialog} />)
}

/** A scroller of ``scrollHeight`` with ``lineHeight``; ``scrollTop`` starts at ``top``. */
function scroller(scrollHeight: number, lineHeight: string, top = 0): HTMLDivElement {
  const el = document.createElement('div')
  el.style.lineHeight = lineHeight
  Object.defineProperty(el, 'scrollHeight', { value: scrollHeight, configurable: true })
  Object.defineProperty(el, 'clientHeight', { value: 100, configurable: true })
  el.scrollTop = top
  document.body.appendChild(el)
  return el
}

/** The sidebar and transcript, as the app draws them. */
function readingAreas() {
  const sidebarRegion = document.createElement('div')
  sidebarRegion.setAttribute('data-focus-region', 'sidebar')
  const sidebar = scroller(1000, '20px')
  sidebar.setAttribute('data-sidebar-scroller', '')
  const row = document.createElement('button')
  sidebar.appendChild(row)
  sidebarRegion.appendChild(sidebar)
  document.body.appendChild(sidebarRegion)

  const transcript = scroller(1000, '20px')
  transcript.setAttribute('data-focus-region', 'transcript')
  transcript.setAttribute('data-region-self', '')
  document.body.appendChild(transcript)
  return { sidebar, row, transcript }
}

const down = (target: Element) => fireEvent.keyDown(target, { key: 'j' })
const up = (target: Element) => fireEvent.keyDown(target, { key: 'k' })

beforeEach(() => {
  _resetKeyboardForTests()
  useDisplayPrefsStore.setState({ vimMode: false })
})

afterEach(() => {
  cleanup()
  _resetKeyboardForTests()
  setVimPreviewTarget(null)
  useDisplayPrefsStore.setState({ vimMode: false })
  document.body.innerHTML = ''
})

describe('Vim mode — which key', () => {
  it('owns bare j, k and r only: modifiers and capitals stay the app’s', () => {
    const key = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init)
    expect(isVimModeKey(key({ key: 'j' }))).toBe(true)
    expect(isVimModeKey(key({ key: 'r' }))).toBe(true)
    expect(isVimModeKey(key({ key: 'J', shiftKey: true }))).toBe(false)
    expect(isVimModeKey(key({ key: 'j', metaKey: true }))).toBe(false)
    expect(isVimModeKey(key({ key: 'j', altKey: true }))).toBe(false)
    expect(isVimModeKey(key({ key: 'x' }))).toBe(false)
  })

  it('never shares a chord with an app shortcut on either platform', () => {
    const platforms = ['macos', 'windows', 'linux', 'ios', 'android'] as const
    for (const os of platforms) {
      for (const vim of VIM_MODE_CHORDS) {
        const press = new KeyboardEvent('keydown', { key: vim.key })
        for (const app of appShortcutChords()) {
          expect([os, vim.key, matchChord(press, app, os)]).toEqual([os, vim.key, false])
        }
      }
    }
  })
})

describe('Vim mode — the reading surface in front', () => {
  it('does nothing with the mode off', () => {
    const { transcript } = readingAreas()
    renderMode(false)
    down(transcript)
    expect(transcript.scrollTop).toBe(0)
  })

  it('scrolls the transcript three lines, and stops at either end', () => {
    const { transcript } = readingAreas()
    renderMode(true)
    down(transcript)
    expect(transcript.scrollTop).toBe(3 * 20)
    up(transcript)
    up(transcript)
    expect(transcript.scrollTop).toBe(0)
    // At the bottom: no further move.
    transcript.scrollTop = 900
    down(transcript)
    expect(transcript.scrollTop).toBe(900)
  })

  it('scrolls the sidebar when focus is in it, and the transcript when focus is there', () => {
    const { sidebar, row, transcript } = readingAreas()
    renderMode(true)
    row.focus()
    down(row)
    expect(sidebar.scrollTop).toBe(3 * 20)
    expect(transcript.scrollTop).toBe(0)
    transcript.focus()
    down(transcript)
    expect(transcript.scrollTop).toBe(3 * 20)
    expect(sidebar.scrollTop).toBe(3 * 20)
  })

  it('sends the preview page a scroll, and falls back to it when nothing else has focus', () => {
    readingAreas()
    const scrolls: number[] = []
    let reloaded = 0
    const preview: VimPreviewTarget = {
      frame: () => null,
      scrollByLines: (lines) => scrolls.push(lines),
      reload: () => { reloaded += 1 },
    }
    setVimPreviewTarget(preview)
    renderMode(true)
    down(document.body)
    fireEvent.keyDown(document.body, { key: 'r' })
    expect(scrolls).toEqual([VIM_SCROLL_LINES])
    expect(reloaded).toBe(1)
  })

  it('keeps the focused transcript ahead of the preview, but r still reloads the preview', () => {
    const { transcript } = readingAreas()
    const scrolls: number[] = []
    let reloaded = 0
    setVimPreviewTarget({
      frame: () => null,
      scrollByLines: (lines) => scrolls.push(lines),
      reload: () => { reloaded += 1 },
    })
    renderMode(true)
    transcript.focus()
    down(transcript)
    fireEvent.keyDown(transcript, { key: 'r' })
    expect(transcript.scrollTop).toBe(3 * 20)
    expect(scrolls).toEqual([])
    expect(reloaded).toBe(1)
  })

  it('names the transcript when the resolver has nothing focused and no preview', () => {
    const { transcript } = readingAreas()
    const target = resolveVimScrollTarget()
    expect(target?.kind).toBe('element')
    expect(target?.kind === 'element' ? target.element : null).toBe(transcript)
  })
})

describe('Vim mode — typing stays typing', () => {
  it('keeps a field and a scroll-capture viewer from scrolling', () => {
    const { transcript } = readingAreas()
    const field = document.createElement('input')
    transcript.appendChild(field)
    const viewer = document.createElement('div')
    viewer.setAttribute('data-scroll-capture', '')
    const viewerInner = document.createElement('p')
    viewer.appendChild(viewerInner)
    transcript.appendChild(viewer)
    renderMode(true)
    down(field)
    down(viewerInner)
    expect(transcript.scrollTop).toBe(0)
  })

  it('swallows the mode keys while a dialog is open', () => {
    const { transcript } = readingAreas()
    renderMode(true, true)
    down(transcript)
    expect(transcript.scrollTop).toBe(0)
  })
})

describe('scrollReadingSurface', () => {
  it('is false when there is nothing to scroll', () => {
    expect(scrollReadingSurface(3)).toBe(false)
  })
})
