import { afterEach, describe, expect, it } from 'bun:test'

import { isOverlayOpen, NO_OVERLAY, palettePageOf, paletteKeyOf, quickOpenQueryOf, type OverlayKind } from '@/stores/overlay-state'
import { NO_OVERLAY_REQUEST } from '@/stores/overlay-request-state'
import { useUIStore } from '@/stores/useUIStore'
import { useSettingsStore } from '@/stores/useSettingsStore'

function resetUIStore(): void {
  useUIStore.setState({ uiOverlay: NO_OVERLAY, overlayRequest: NO_OVERLAY_REQUEST, scheduledTaskFocus: null })
  useSettingsStore.setState({ open: false })
}

afterEach(resetUIStore)

const open = (kind: OverlayKind) => isOverlayOpen(useUIStore.getState(), kind)
const overlay = () => useUIStore.getState().uiOverlay

describe('useUIStore utility modals', () => {
  it('keeps only one utility modal open at a time', () => {
    useUIStore.getState().toggleScheduler()
    expect(open('scheduler')).toBe(true)

    useUIStore.getState().toggleRunPicker()
    expect(open('scheduler')).toBe(false)
    expect(open('runPicker')).toBe(true)
  })

  it('closes the currently open modal when toggled again', () => {
    useUIStore.getState().toggleRunPicker()
    useUIStore.getState().toggleRunPicker()

    expect(overlay()).toEqual(NO_OVERLAY)
  })

  it('togglePalette closes the other panels', () => {
    useUIStore.getState().toggleScheduler()
    expect(open('scheduler')).toBe(true)

    useUIStore.getState().togglePalette()
    expect(open('palette')).toBe(true)
    expect(open('scheduler')).toBe(false)
  })

  it('keeps Quick Open and the Command Palette mutually exclusive', () => {
    useUIStore.getState().toggleQuickOpen()
    expect(open('quickOpen')).toBe(true)

    useUIStore.getState().togglePalette()
    expect(open('quickOpen')).toBe(false)
    expect(open('palette')).toBe(true)
  })

  it('opens Quick Open already searching for a query, closing the other panels', () => {
    useUIStore.getState().togglePalette()
    useUIStore.getState().openQuickOpen('Button.tsx:12')

    expect(overlay()).toEqual({ kind: 'quickOpen', query: 'Button.tsx:12' })
  })

  it('opens Quick Open empty from its shortcut after a searched opening', () => {
    useUIStore.getState().openQuickOpen('Button.tsx')
    useUIStore.getState().closeQuickOpen()
    useUIStore.getState().toggleQuickOpen()

    expect(open('quickOpen')).toBe(true)
    expect(quickOpenQueryOf(overlay())).toBe('')
  })

  it('closeAll closes whichever surface is open', () => {
    useUIStore.getState().openTelemetry()
    useUIStore.getState().closeAll()
    expect(overlay()).toEqual(NO_OVERLAY)
  })

  it('opening telemetry closes the other overlays, and they close it', () => {
    useUIStore.getState().toggleScheduler()
    useUIStore.getState().openTelemetry()
    expect(open('telemetry')).toBe(true)
    expect(open('scheduler')).toBe(false)

    useUIStore.getState().togglePalette()
    expect(open('telemetry')).toBe(false)
    expect(open('palette')).toBe(true)
  })

  it('toggleTelemetry flips the overlay', () => {
    useUIStore.getState().toggleTelemetry()
    expect(open('telemetry')).toBe(true)
    useUIStore.getState().toggleTelemetry()
    expect(open('telemetry')).toBe(false)
  })

  it('openPaletteAt opens the palette on a page, replacing an open one', () => {
    useUIStore.getState().togglePalette()
    const key = paletteKeyOf(overlay())
    useUIStore.getState().openPaletteAt(['switch', 'workspace:/a'])
    expect(open('palette')).toBe(true)
    expect(palettePageOf(overlay())).toEqual(['switch', 'workspace:/a'])
    expect(paletteKeyOf(overlay())).toBe(key + 1)

    useUIStore.getState().openPaletteAt(['switch'])
    expect(open('palette')).toBe(true)
    expect(palettePageOf(overlay())).toEqual(['switch'])
  })

  it('openPaletteAt closes the palette already open on that page', () => {
    useUIStore.getState().openPaletteAt(['switch'])
    useUIStore.getState().openPaletteAt(['switch'])
    expect(open('palette')).toBe(false)
  })

  it('togglePalette opens on the root list', () => {
    useUIStore.getState().openPaletteAt(['switch'])
    useUIStore.getState().closePalette()
    useUIStore.getState().togglePalette()
    expect(palettePageOf(overlay())).toEqual([])
  })

  it('the "+" menu is one of the surfaces: the palette closes it, and it closes the palette', () => {
    useUIStore.getState().openPlusMenu('mcp')
    expect(overlay()).toEqual({ kind: 'plusMenu', section: 'mcp' })
    useUIStore.getState().togglePalette()
    expect(open('plusMenu')).toBe(false)
    useUIStore.getState().openPlusMenu()
    expect(overlay()).toEqual({ kind: 'plusMenu', section: null })
  })

  it('a surface that draws over Settings closes it; the "+" menu and a close do not', () => {
    useSettingsStore.setState({ open: true })
    useUIStore.getState().openPlusMenu()
    useUIStore.getState().closePlusMenu()
    expect(useSettingsStore.getState().open).toBe(true)
    useUIStore.getState().togglePalette()
    expect(useSettingsStore.getState().open).toBe(false)
  })

  it('asking for Usage closes the other surfaces and Settings, and keeps Usage open', () => {
    useSettingsStore.setState({ open: true })
    useUIStore.getState().togglePalette()
    useUIStore.getState().requestUsageOpen()
    expect(overlay()).toEqual(NO_OVERLAY)
    expect(useSettingsStore.getState().open).toBe(false)
    expect(useUIStore.getState().overlayRequest).toEqual({ kind: 'usage' })

    useUIStore.getState().openTelemetry()
    useUIStore.getState().requestUsageOpen()
    expect(open('telemetry')).toBe(true)
  })
})

describe('useUIStore overlay requests', () => {
  it('a request is taken once, and the scheduler\'s task is applied as it is', () => {
    useUIStore.getState().requestSchedulerOpen('task-7')
    expect(useUIStore.getState().scheduledTaskFocus).toBeNull()
    expect(useUIStore.getState().takeOverlayRequest()).toEqual({ kind: 'scheduler', taskId: 'task-7' })
    expect(useUIStore.getState().scheduledTaskFocus).toBe('task-7')
    expect(useUIStore.getState().takeOverlayRequest()).toBeNull()
  })

  it('a later request replaces an earlier one', () => {
    useUIStore.getState().requestSchedulerOpen(null)
    useUIStore.getState().requestUsageOpen()
    expect(useUIStore.getState().takeOverlayRequest()).toEqual({ kind: 'usage' })
  })
})
