import { describe, expect, it } from 'bun:test'
import {
  NO_OVERLAY,
  overlayMachine as machine,
  overlayOpen,
  palettePageOf,
  quickOpenQueryOf,
  runPickerFocusOf,
  plusMenuSectionOf,
  type Overlay,
  type OverlayEvent,
} from '@/stores/overlay-state'

const STATES: Overlay[] = [
  NO_OVERLAY,
  { kind: 'scheduler' },
  { kind: 'runPicker', focus: 'thinking' },
  { kind: 'plusMenu', section: 'mcp' },
  { kind: 'palette', page: ['switch'], key: 2 },
  { kind: 'quickOpen', query: 'a.ts' },
  { kind: 'telemetry' },
  { kind: 'shortcutsHelp' },
]
const EVENTS: OverlayEvent[] = [
  { type: 'open', to: { kind: 'scheduler' } },
  { type: 'toggle', to: { kind: 'palette', page: [] } },
  { type: 'openPaletteAt', page: ['switch'] },
  { type: 'close', kind: 'palette' },
  { type: 'closeAll' },
  { type: 'usageRequested' },
]
const run = (from: Overlay, ...events: OverlayEvent[]) => events.reduce((s, e) => machine.transition(s, e), from)

describe('overlay', () => {
  it('takes every event in every state: one surface replaces whichever is open', () => {
    for (const state of STATES) for (const event of EVENTS) expect(machine.can(state, event)).toBe(true)
  })

  it('opening a surface replaces the open one, whatever it is', () => {
    for (const state of STATES) {
      expect(run(state, { type: 'open', to: { kind: 'telemetry' } })).toEqual({ kind: 'telemetry' })
    }
  })

  it('the plus menu is one of them: opening it closes the palette, and opening the palette closes it', () => {
    const plus = run(STATES[4], { type: 'open', to: { kind: 'plusMenu', section: null } })
    expect(plus).toEqual({ kind: 'plusMenu', section: null })
    expect(run(plus, { type: 'toggle', to: { kind: 'palette', page: [] } }).kind).toBe('palette')
  })

  it('toggle closes the surface that is open and opens one that is not', () => {
    const scheduler: OverlayEvent = { type: 'toggle', to: { kind: 'scheduler' } }
    expect(run(NO_OVERLAY, scheduler)).toEqual({ kind: 'scheduler' })
    expect(run(NO_OVERLAY, scheduler, scheduler)).toEqual(NO_OVERLAY)
    expect(run({ kind: 'telemetry' }, scheduler)).toEqual({ kind: 'scheduler' })
    // An open run picker closes on its toggle whatever its focus.
    expect(run({ kind: 'runPicker', focus: 'thinking' }, { type: 'toggle', to: { kind: 'runPicker', focus: 'model' } })).toEqual(NO_OVERLAY)
  })

  it('a close for a surface that is not open changes nothing', () => {
    const scheduler: Overlay = { kind: 'scheduler' }
    expect(run(scheduler, { type: 'close', kind: 'palette' })).toBe(scheduler)
    expect(run(scheduler, { type: 'close', kind: 'scheduler' })).toEqual(NO_OVERLAY)
  })

  it('the palette opens at a page, moves to another with a new key, and closes on the same page', () => {
    const atSwitch = run(NO_OVERLAY, { type: 'openPaletteAt', page: ['switch'] })
    expect(atSwitch).toEqual({ kind: 'palette', page: ['switch'], key: 0 })
    const moved = run(atSwitch, { type: 'openPaletteAt', page: ['switch', 'workspace:/a'] })
    expect(moved).toEqual({ kind: 'palette', page: ['switch', 'workspace:/a'], key: 1 })
    expect(run(moved, { type: 'openPaletteAt', page: ['switch', 'workspace:/a'] })).toEqual(NO_OVERLAY)
    // From the root list (⌘K) a page is another page.
    expect(run(NO_OVERLAY, { type: 'toggle', to: { kind: 'palette', page: [] } }, { type: 'openPaletteAt', page: ['switch'] })).toEqual({ kind: 'palette', page: ['switch'], key: 1 })
  })

  it('a Usage request closes every surface but Usage itself', () => {
    for (const state of STATES) {
      expect(run(state, { type: 'usageRequested' })).toEqual(state.kind === 'telemetry' ? state : NO_OVERLAY)
    }
  })

  it('closeAll closes whatever is open', () => {
    for (const state of STATES) expect(run(state, { type: 'closeAll' })).toEqual(NO_OVERLAY)
  })

  it('reads each surface and its data from the one state', () => {
    expect(overlayOpen(STATES[1], 'scheduler')).toBe(true)
    expect(overlayOpen(STATES[1], 'palette')).toBe(false)
    expect(runPickerFocusOf(STATES[2])).toBe('thinking')
    expect(runPickerFocusOf(NO_OVERLAY)).toBe('model')
    expect(plusMenuSectionOf(STATES[3])).toBe('mcp')
    expect(plusMenuSectionOf(NO_OVERLAY)).toBeNull()
    expect(palettePageOf(STATES[4])).toEqual(['switch'])
    // Closed, the page is one stable empty list, so a selector does not re-render on it.
    expect(palettePageOf(NO_OVERLAY)).toBe(palettePageOf(STATES[1]))
    expect(quickOpenQueryOf(STATES[5])).toBe('a.ts')
    expect(quickOpenQueryOf(NO_OVERLAY)).toBe('')
  })
})
