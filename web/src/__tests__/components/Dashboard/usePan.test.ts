import { describe, expect, it } from 'bun:test'
import { centrePan, clampPan, panToShow } from '@/components/Dashboard/usePan'

describe('Dashboard pan', () => {
  const view = { width: 800, height: 600 }
  const content = { width: 1200, height: 1000 }

  it('rests centred along an axis the diagram fits in, at its start along one it overflows', () => {
    expect(centrePan({ width: 600, height: 300 }, view)).toEqual({ x: 100, y: 150 })
    expect(centrePan({ width: 1200, height: 301 }, view)).toEqual({ x: 0, y: 150 })
    expect(centrePan(content, view)).toEqual({ x: 0, y: 0 })
  })

  it('keeps part of the diagram on screen whichever way it moves', () => {
    expect(clampPan({ x: 50, y: -20 }, content, view)).toEqual({ x: 50, y: -20 })
    expect(clampPan({ x: 5000, y: 5000 }, content, view)).toEqual({ x: 800 - 96, y: 600 - 96 })
    expect(clampPan({ x: -5000, y: -5000 }, content, view)).toEqual({ x: 96 - 1200, y: 96 - 1000 })
  })

  it('moves just enough to show a focused card, with a margin', () => {
    const card = { left: 100, top: 640, right: 400, bottom: 690 }
    expect(panToShow({ x: 0, y: 0 }, card, view)).toEqual({ x: 0, y: 600 - 16 - 690 })
    expect(panToShow({ x: -300, y: 0 }, { left: -200, top: 10, right: 100, bottom: 60 }, view)).toEqual({ x: -300 + 216, y: 6 })
    expect(panToShow({ x: 0, y: 0 }, { left: 100, top: 100, right: 400, bottom: 150 }, view)).toEqual({ x: 0, y: 0 })
  })
})
