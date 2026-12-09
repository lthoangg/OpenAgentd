import { describe, expect, it } from 'bun:test'

import { agentDevicePreset, agentFrameSize, agentRotated, frameCaption } from '@/components/Preview/devices'
import { hiddenFrameStyle } from '@/components/Preview/PreviewKeepAlive'

describe('agentDevicePreset', () => {
  it('maps the size the agent asked for to the Preview tab preset', () => {
    expect(agentDevicePreset('phone')?.id).toBe('mobile')
    expect(agentDevicePreset('tablet')?.width).toBe(768)
    expect(agentDevicePreset('desktop')?.width).toBe(1440)
    expect(agentDevicePreset(undefined)).toBeNull()
    expect(agentDevicePreset('watch')).toBeNull()
  })

  it('sizes the hidden frame the agent drives the same way', () => {
    expect(hiddenFrameStyle('phone')).toMatchObject({ width: 390, height: 844, left: -389 })
    expect(hiddenFrameStyle(undefined)).toMatchObject({ width: 1280, height: 800 })
    expect(hiddenFrameStyle('phone', 'landscape')).toMatchObject({ width: 844, height: 390, left: -843 })
    expect(hiddenFrameStyle('desktop', 'portrait')).toMatchObject({ width: 900, height: 1440 })
  })

  it('turns a device only when the orientation asked for is not its own', () => {
    expect(agentRotated('phone', 'landscape')).toBe(true)
    expect(agentRotated('phone', 'portrait')).toBe(false)
    expect(agentRotated('desktop', 'landscape')).toBe(false)
    expect(agentRotated('desktop', 'portrait')).toBe(true)
    expect(agentRotated('tablet', undefined)).toBe(false)
    expect(agentRotated(undefined, 'landscape')).toBe(false)
  })

  it('gives the size the agent asked a page to be laid out at', () => {
    expect(agentFrameSize('phone', 'landscape')).toEqual({ width: 844, height: 390 })
    expect(agentFrameSize('desktop', undefined)).toEqual({ width: 1440, height: 900 })
    expect(agentFrameSize(undefined, 'landscape')).toBeNull()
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
