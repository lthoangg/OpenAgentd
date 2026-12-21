import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'

let platformOs = 'android'
let isTauri = true
const invokeCalls: string[] = []
const backStates: unknown[] = []

mock.module('@/hooks/use-platform', () => ({
  usePlatform: () => ({ isTauri, os: platformOs, isMacOverlay: false, isFullscreen: false }),
  getPlatform: () => ({ isTauri, os: platformOs, isMacOverlay: false, isFullscreen: false }),
}))

mock.module('@tauri-apps/api/core', () => ({
  invoke: (command: string, args?: unknown) => {
    invokeCalls.push(command)
    if (command === 'app_set_back_state') backStates.push(args)
    return Promise.resolve(null)
  },
}))

const { handleBackPress, installAndroidBackButton, registerBackHandler, _resetBackHandlersForTests } = await import('@/lib/back/back-button')
const { pushLayer, removeLayer, _resetLayersForTests } = await import('@/lib/keyboard/layers')
// Load the modules installAndroidBackButton imports lazily, so its dynamic
// imports resolve from the cache within one flush even when a parallel run
// is busy compiling other files.
await import('@/lib/back/android-back')
await import('@tauri-apps/api/core')

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

let historyBacks = 0
const originalBack = window.history.back

beforeEach(() => {
  platformOs = 'android'
  isTauri = true
  invokeCalls.length = 0
  backStates.length = 0
  historyBacks = 0
  window.history.back = () => { historyBacks += 1 }
  _resetLayersForTests()
  _resetBackHandlersForTests()
})

afterEach(() => {
  window.history.back = originalBack
})

describe('handleBackPress', () => {
  it('goes back in history when nothing is open, as the default Back did', () => {
    expect(handleBackPress(true)).toBe('history')
    expect(historyBacks).toBe(1)
    expect(invokeCalls).toEqual([])
  })

  it('closes the top layer before touching history', () => {
    const closed: string[] = []
    pushLayer({ kind: 'dialog', close: () => closed.push('dialog') })
    pushLayer({ kind: 'transient', close: () => closed.push('menu') })

    expect(handleBackPress(true)).toBe('layer')
    expect(closed).toEqual(['menu'])
    expect(historyBacks).toBe(0)
  })

  it('closes the latest registered surface (a drawer) when no layer is open', () => {
    const closed: string[] = []
    registerBackHandler(() => closed.push('older'))
    const stop = registerBackHandler(() => closed.push('drawer'))

    expect(handleBackPress(true)).toBe('handler')
    expect(closed).toEqual(['drawer'])

    stop()
    expect(handleBackPress(true)).toBe('handler')
    expect(closed).toEqual(['drawer', 'older'])
    expect(historyBacks).toBe(0)
  })

  it('prefers layers over drawers', () => {
    const closed: string[] = []
    registerBackHandler(() => closed.push('drawer'))
    const id = pushLayer({ kind: 'overlay', close: () => closed.push('palette') })

    handleBackPress(true)
    removeLayer(id)
    handleBackPress(true)

    expect(closed).toEqual(['palette', 'drawer'])
  })

  it('backgrounds the app on the first screen instead of quitting', async () => {
    expect(handleBackPress(false)).toBe('background')
    await flush()

    expect(invokeCalls).toEqual(['app_move_to_background'])
    expect(historyBacks).toBe(0)
  })
})

function shellBack(phase: string, progress = 0) {
  window.dispatchEvent(new CustomEvent('openagentd:back', { detail: { phase, progress } }))
}

function recordingGesture() {
  const calls: string[] = []
  return { calls, gesture: { set: (p: number) => calls.push(`set ${p.toFixed(2)}`), settle: (g: number) => calls.push(`settle ${g}`) } }
}

describe('installAndroidBackButton', () => {
  let stop = () => {}
  afterEach(() => stop())

  it('tells the shell what Back does next: its own, Android\'s, or leave at the first screen', async () => {
    stop = installAndroidBackButton()
    await flush()
    expect(backStates.at(-1)).toEqual({ inApp: false, atRoot: false })

    const stopRoot = registerBackHandler(() => {}, { root: true })
    await flush()
    expect(backStates.at(-1)).toEqual({ inApp: false, atRoot: true })

    const stopPage = registerBackHandler(() => {})
    await flush()
    expect(backStates.at(-1)).toEqual({ inApp: true, atRoot: false })

    stopPage()
    const id = pushLayer({ kind: 'dialog', close: () => {} })
    await flush()
    expect(backStates.at(-1)).toEqual({ inApp: true, atRoot: false })

    removeLayer(id)
    await flush()
    expect(backStates.at(-1)).toEqual({ inApp: false, atRoot: true })
    stopRoot()
  })

  it('sends a state once, however many changes came before it', async () => {
    stop = installAndroidBackButton()
    await flush()
    const a = registerBackHandler(() => {})
    const b = registerBackHandler(() => {})
    b()
    a()
    await flush()
    expect(backStates).toEqual([{ inApp: false, atRoot: false }])
  })

  it('moves the top page with the back gesture and closes it on commit', async () => {
    stop = installAndroidBackButton()
    await flush()
    const { calls, gesture } = recordingGesture()
    const closed: string[] = []
    registerBackHandler(() => closed.push('page'), { gesture })

    shellBack('start')
    shellBack('progress', 0.5)
    shellBack('cancel')
    expect(calls).toEqual(['set 0.80', 'settle 1'])

    shellBack('start')
    shellBack('progress', 1)
    shellBack('commit', 1)
    expect(closed).toEqual(['page'])
  })

  it('springs the page back when its close asked first and it stayed', async () => {
    stop = installAndroidBackButton()
    await flush()
    const { calls, gesture } = recordingGesture()
    registerBackHandler(() => {}, { gesture })

    shellBack('start')
    shellBack('progress', 0.5)
    shellBack('commit', 1)
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(calls).toEqual(['set 0.80', 'settle 1'])
  })

  it('moves nothing under a sheet: the sheet closes on commit', async () => {
    stop = installAndroidBackButton()
    await flush()
    const { calls, gesture } = recordingGesture()
    registerBackHandler(() => {}, { gesture })
    const closed: string[] = []
    pushLayer({ kind: 'dialog', close: () => closed.push('sheet') })

    shellBack('start')
    shellBack('progress', 0.5)
    shellBack('commit', 1)
    expect(calls).toEqual([])
    expect(closed).toEqual(['sheet'])
  })

  it('leaves Back alone on iOS, desktop, and in browsers', async () => {
    platformOs = 'ios'
    installAndroidBackButton()
    platformOs = 'android'
    isTauri = false
    installAndroidBackButton()
    await flush()

    expect(invokeCalls).toEqual([])
  })
})
