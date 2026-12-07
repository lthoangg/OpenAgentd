import { describe, expect, it } from 'bun:test'
import {
  dockFrameAt,
  dockFrameMachine as machine,
  dockOpenOf,
  dockParked,
  dockShown,
  dockSliding,
  type DockFrame,
  type DockFrameEvent,
} from '@/components/WorkspacePanel/dock-frame-state'

const run = (events: DockFrameEvent[], from: DockFrame) => events.reduce((s, e) => machine.transition(s, e), from)

describe('dock frame machine', () => {
  it('starts at rest, or laid out at 0 when the toggle mounted it', () => {
    expect(dockFrameAt({ open: true, entering: false })).toEqual({ kind: 'open' })
    expect(dockFrameAt({ open: false, entering: false })).toEqual({ kind: 'closed' })
    const entering = dockFrameAt({ open: true, entering: true })
    expect(dockShown(entering)).toBe(false)
    expect(dockOpenOf(entering)).toBe(true)
    expect(run([{ type: 'laid_out' }], entering)).toEqual({ kind: 'opening' })
  })

  it('slides open, settles, slides shut, and parks', () => {
    const opening = run([{ type: 'show' }], { kind: 'parked' })
    expect(dockSliding(opening) && dockShown(opening)).toBe(true)
    const open = run([{ type: 'settled' }], opening)
    expect(dockSliding(open)).toBe(false)
    const closing = run([{ type: 'hide' }], open)
    expect(dockSliding(closing) && !dockShown(closing)).toBe(true)
    expect(dockParked(run([{ type: 'settled' }, { type: 'park' }], closing))).toBe(true)
  })

  it('parks even when the park comes before the slide ends', () => {
    expect(run([{ type: 'park' }], { kind: 'closing' })).toEqual({ kind: 'parked' })
  })

  it('turns back from a close without waiting for it', () => {
    expect(run([{ type: 'show' }], { kind: 'closing' })).toEqual({ kind: 'opening' })
  })

  it('never slides for a dock hidden before its first frame', () => {
    expect(run([{ type: 'hide' }], { kind: 'entering' })).toEqual({ kind: 'closed' })
  })
})
