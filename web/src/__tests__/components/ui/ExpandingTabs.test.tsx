/**
 * The tab bar at the foot of a phone sheet: the selected tab is the wide one
 * and names itself; arrows move along it; a gesture can hold its thumb part
 * of the way to another tab (``holdThumb``, ``lerpBox``).
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

mock.module('@/lib/haptics', () => ({
  selectionHapticFeedback: () => undefined,
  softHapticFeedback: () => undefined,
  mediumHapticFeedback: () => undefined,
  alignmentHapticFeedback: () => undefined,
  outcomeHapticFeedback: () => undefined,
  haptic: () => undefined,
}))

const { ExpandingTabs, holdThumb, lerpBox } = await import('@/components/ui/expanding-tabs')

afterEach(cleanup)

type Tab = 'model' | 'thinking' | 'account'
const TABS = [
  { value: 'model' as const, name: 'Model', icon: null, detail: 'sonnet' },
  { value: 'thinking' as const, name: 'Thinking', icon: null, detail: 'High' },
  { value: 'account' as const, name: 'Account', icon: null, detail: 'Work' },
]

function Bar({ initial = 'thinking' as Tab }) {
  const [value, setValue] = useState<Tab>(initial)
  return <ExpandingTabs label="Run settings" value={value} onChange={setValue} tabs={TABS} idFor={(v) => ({ tab: `t-${v}`, panel: `p-${v}` })} />
}

describe('ExpandingTabs', () => {
  it('is a tablist whose tabs name their value and their panel', () => {
    render(<Bar />)
    const tabs = screen.getAllByRole('tab')
    expect(screen.getByRole('tablist', { name: 'Run settings' })).toBeTruthy()
    expect(tabs.map((tab) => tab.getAttribute('aria-label'))).toEqual(['Model: sonnet', 'Thinking: High', 'Account: Work'])
    expect(tabs.map((tab) => tab.getAttribute('aria-controls'))).toEqual(['p-model', 'p-thinking', 'p-account'])
    expect(tabs[1].getAttribute('aria-selected')).toBe('true')
    expect(tabs[1].tabIndex).toBe(0)
    expect(tabs[0].tabIndex).toBe(-1)
  })

  it('widens the selected tab and shows its name', () => {
    render(<Bar />)
    const selected = screen.getByRole('tab', { name: /^Thinking/ })
    expect(selected.hasAttribute('data-selected')).toBe(true)
    expect(selected.className).toContain('data-selected:grow-[2.3]')
    expect(screen.getByRole('tab', { name: /^Model/ }).hasAttribute('data-selected')).toBe(false)
    expect(selected.querySelector('[data-tab-name]')?.textContent).toBe('Thinking')
  })

  it('selects with a tap', () => {
    render(<Bar />)
    fireEvent.click(screen.getByRole('tab', { name: /^Account/ }))
    expect(screen.getByRole('tab', { name: /^Account/ }).getAttribute('aria-selected')).toBe('true')
  })

  it('moves and selects with the arrows, Home and End, wrapping at the ends', () => {
    render(<Bar initial="model" />)
    const model = screen.getByRole('tab', { name: /^Model/ })
    model.focus()
    fireEvent.keyDown(model, { key: 'ArrowRight' })
    const thinking = screen.getByRole('tab', { name: /^Thinking/ })
    expect(thinking.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(thinking)
    fireEvent.keyDown(thinking, { key: 'End' })
    expect(screen.getByRole('tab', { name: /^Account/ }).getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' })
    expect(model.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(model, { key: 'ArrowLeft' })
    expect(screen.getByRole('tab', { name: /^Account/ }).getAttribute('aria-selected')).toBe('true')
  })
})

describe('a held thumb', () => {
  it('lerps a box part of the way, clamped to the ends', () => {
    const from = { x: 0, y: 4, w: 100, h: 40, r: 12 }
    const to = { x: 200, y: 4, w: 60, h: 40, r: 12 }
    expect(lerpBox(from, to, 0.25)).toEqual({ x: 50, y: 4, w: 90, h: 40, r: 12 })
    expect(lerpBox(from, to, 2)).toEqual(to)
    expect(lerpBox(from, to, -1)).toEqual(from)
  })

  it('holds both layers with a filling animation and lets go', () => {
    const track = document.createElement('div')
    track.innerHTML = '<span data-thumb-edge></span><span data-thumb-body></span>'
    document.body.append(track)
    const held: Keyframe[][] = []
    for (const el of track.querySelectorAll<HTMLElement>('span')) {
      el.animate = ((keyframes: Keyframe[], options: KeyframeAnimationOptions) => {
        if (options.fill === 'forwards') held.push(keyframes)
        return { cancel() {} } as unknown as Animation
      }) as typeof el.animate
      el.getAnimations = () => []
    }
    holdThumb(track, { x: 10, y: 3, w: 80, h: 40, r: 12 })
    expect(track.dataset.thumbHeld).toBe('true')
    expect(held.length).toBe(2)
    expect(String(held[1][0].clipPath)).toContain('round 12px')
    holdThumb(track, null)
    expect(track.dataset.thumbHeld).toBeUndefined()
    track.remove()
  })
})
