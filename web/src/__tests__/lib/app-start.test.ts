/**
 * A hold on the app's start lasts until it is released, and no longer than
 * its bound, so a launch check that never answers cannot keep a phone off
 * its saved server.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { appStartHeld, holdAppStart, resetAppStart } from '@/lib/app-start'
import { useFakeTimers } from '../fake-timers'

let timers: ReturnType<typeof useFakeTimers>
beforeEach(() => {
  resetAppStart()
  timers = useFakeTimers()
})
afterEach(() => timers.restore())

/** Whether the start is free after the queued promise callbacks ran. */
async function free(): Promise<boolean> {
  let done = false
  void appStartHeld().then(() => { done = true })
  for (let i = 0; i < 5; i += 1) await Promise.resolve()
  return done
}

describe('holdAppStart', () => {
  it('is free when nothing holds it', async () => {
    expect(await free()).toBe(true)
  })

  it('holds until released, however many times it is released', async () => {
    const release = holdAppStart()
    expect(await free()).toBe(false)
    release()
    release()
    expect(await free()).toBe(true)
  })

  it('waits for every hold', async () => {
    const first = holdAppStart()
    const second = holdAppStart()
    first()
    expect(await free()).toBe(false)
    second()
    expect(await free()).toBe(true)
  })

  it('lets go of a hold nobody released', async () => {
    holdAppStart()
    timers.tick(4_999)
    expect(await free()).toBe(false)
    timers.tick(1)
    expect(await free()).toBe(true)
  })
})
