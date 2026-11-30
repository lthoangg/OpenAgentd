import { describe, expect, it } from 'bun:test'

import { agentDevicePreset, frameCaption } from '@/components/Preview/devices'
import { hiddenFrameStyle } from '@/components/Preview/PreviewKeepAlive'

describe('agentDevicePreset', () => {
  it('maps the size the agent asked for to the Browser tab preset', () => {
    expect(agentDevicePreset('phone')?.id).toBe('mobile')
    expect(agentDevicePreset('tablet')?.width).toBe(768)
    expect(agentDevicePreset('desktop')?.width).toBe(1440)
    expect(agentDevicePreset(undefined)).toBeNull()
    expect(agentDevicePreset('watch')).toBeNull()
  })

  it('sizes the hidden frame the agent drives the same way', () => {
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
