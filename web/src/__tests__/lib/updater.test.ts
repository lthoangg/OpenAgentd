import { describe, expect, it, mock } from 'bun:test'

let platform = { isTauri: true, os: 'macos' }
mock.module('@/hooks/use-platform', () => ({ getPlatform: () => platform }))

const { asksForPassword, hasInAppUpdates, restartTimeoutMs } = await import('@/lib/updater')

describe('hasInAppUpdates', () => {
  it('is on for the desktops and Android, off for iOS and the browser', () => {
    platform = { isTauri: true, os: 'macos' }
    expect(hasInAppUpdates()).toBe(true)
    platform = { isTauri: true, os: 'windows' }
    expect(hasInAppUpdates()).toBe(true)
    platform = { isTauri: true, os: 'android' }
    expect(hasInAppUpdates()).toBe(true)
    platform = { isTauri: true, os: 'ios' }
    expect(hasInAppUpdates()).toBe(false)
    platform = { isTauri: true, os: 'linux' }
    expect(hasInAppUpdates()).toBe(true)
    platform = { isTauri: false, os: 'macos' }
    expect(hasInAppUpdates()).toBe(false)
  })

  it('gives someone on Linux time to type a password before the restart counts as failed', () => {
    platform = { isTauri: true, os: 'linux' }
    expect([asksForPassword(), restartTimeoutMs()]).toEqual([true, 600_000])
    platform = { isTauri: true, os: 'windows' }
    expect([asksForPassword(), restartTimeoutMs()]).toEqual([false, 60_000])
  })
})
