import { describe, expect, it } from 'bun:test'

import { agentFrameSize, frameCaption } from '@/components/Preview/devices'
import { hiddenFrameStyle } from '@/components/Preview/PreviewKeepAlive'

describe('agentFrameSize', () => {
  it('gives the size the agent asked a page to be laid out at', () => {
    expect(agentFrameSize('phone', undefined)).toEqual({ width: 390, height: 844 })
    expect(agentFrameSize('phone', 'landscape')).toEqual({ width: 844, height: 390 })
    expect(agentFrameSize('desktop', undefined)).toEqual({ width: 1440, height: 900 })
    expect(agentFrameSize('desktop', 'landscape')).toEqual({ width: 1440, height: 900 })
    expect(agentFrameSize('desktop', 'portrait')).toEqual({ width: 900, height: 1440 })
    expect(agentFrameSize(undefined, 'landscape')).toBeNull()
    expect(agentFrameSize('watch', undefined)).toBeNull()
  })

  it('keeps one pixel column of the hidden frame on screen at every size', () => {
    expect(hiddenFrameStyle('phone')).toMatchObject({ width: 390, height: 844, left: -389 })
    expect(hiddenFrameStyle(undefined)).toMatchObject({ width: 1280, height: 800 })
  })
})

describe('frameCaption', () => {
  it('says the page size and the scale it is drawn at', () => {
    expect(frameCaption({ width: 390, height: 844 }, 0.6234)).toBe('390 × 844 · 62%')
    expect(frameCaption({ width: 1440, height: 900 }, 0.26)).toBe('1440 × 900 · 26%')
  })

  it('says only the size for a page drawn at its real size', () => {
    expect(frameCaption({ width: 390, height: 844 }, 1)).toBe('390 × 844')
    expect(frameCaption({ width: 811.6, height: 640.2 }, 1)).toBe('812 × 640')
  })
})
