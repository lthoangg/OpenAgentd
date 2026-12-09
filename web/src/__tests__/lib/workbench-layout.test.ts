import { describe, expect, it } from 'bun:test'
import { readSrc } from '@/__tests__/helpers/rest/css'

import {
  CHAT_MIN_WIDTH,
  DOCK_DEFAULT_WIDTH,
  DOCK_MIN_WIDTH,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  STAGE_GAP,
  clampSidebarWidth,
  dockOverlaysChat,
  resolveDockLayout,
  resolveSidebarCollapsed,
  sidebarAutoExpandFrom,
  sidebarIsDrawer,
} from '@/lib/workbench-layout'

/** The stage's edges plus the gap a beside panel holds. */
const EDGES = 2 * STAGE_GAP

// The geometry measures the gap in JS; the panels draw it with the CSS
// token. One number, or the canvas's resize edge sits off the gap it draws.
describe('STAGE_GAP', () => {
  it('is the gap index.css draws between panels', () => {
    const css = readSrc('index.css')
    const rem = css.match(/--spacing-stage-gap:\s*([\d.]+)rem/)?.[1]
    expect(Number(rem) * 16).toBe(STAGE_GAP)
  })
})

describe('resolveSidebarCollapsed', () => {
  it('keeps an explicit user choice regardless of viewport', () => {
    expect(resolveSidebarCollapsed(true, true)).toBe(true)
    expect(resolveSidebarCollapsed(false, false)).toBe(false)
  })

  it('defaults to expanded on wide windows and collapsed on narrow ones', () => {
    expect(resolveSidebarCollapsed(null, true)).toBe(false)
    expect(resolveSidebarCollapsed(undefined, false)).toBe(true)
  })
})

// An iPad in landscape (1180-1194px) shows its sidebar, as iPadOS apps do; a
// mouse window that wide keeps the chat to itself until 1280px.
describe('sidebarAutoExpandFrom', () => {
  it('opens the sidebar from an iPad landscape width on touch', () => {
    expect(sidebarAutoExpandFrom(true)).toBe(1180)
    expect(1194 >= sidebarAutoExpandFrom(true)).toBe(true)
    expect(1133 >= sidebarAutoExpandFrom(true)).toBe(false) // iPad mini, landscape
  })

  it('keeps 1280px with a mouse', () => {
    expect(sidebarAutoExpandFrom(false)).toBe(1280)
  })

  // Beside the chat, not a drawer, at that width while the canvas is closed.
  it('leaves the sidebar a column at 1180px with no canvas', () => {
    expect(sidebarIsDrawer(1180)).toBe(false)
  })
})

describe('clampSidebarWidth', () => {
  it('clamps into the min/max band on wide windows', () => {
    expect(clampSidebarWidth(100, 1920)).toBe(SIDEBAR_MIN_WIDTH)
    expect(clampSidebarWidth(900, 1920)).toBe(SIDEBAR_MAX_WIDTH)
    expect(clampSidebarWidth(300, 1920)).toBe(300)
  })

  it('never exceeds what leaves room for the session and the canvas, but never drops below the minimum', () => {
    const roomy = EDGES + STAGE_GAP + CHAT_MIN_WIDTH + STAGE_GAP + DOCK_MIN_WIDTH
    expect(clampSidebarWidth(360, roomy + 300)).toBe(300)
    expect(clampSidebarWidth(360, 900)).toBe(SIDEBAR_MIN_WIDTH)
  })

  it('only keeps room for the session while the canvas is closed', () => {
    expect(clampSidebarWidth(360, 800, { dockOpen: false })).toBe(800 - EDGES - STAGE_GAP - CHAT_MIN_WIDTH)
    expect(clampSidebarWidth(268, 1100, { dockOpen: false })).toBe(268)
  })

  it('falls back to the default for non-finite widths', () => {
    expect(clampSidebarWidth(Number.NaN, 1920)).toBe(SIDEBAR_DEFAULT_WIDTH)
  })
})

describe('resolveDockLayout', () => {
  it('keeps the remembered width beside the chat', () => {
    expect(resolveDockLayout({ centerWidth: 1140, width: DOCK_DEFAULT_WIDTH, maximized: false, viewportWidth: 1440 }))
      .toEqual({ mode: 'side', width: 470 })
    expect(resolveDockLayout({ centerWidth: 1140, width: 600, maximized: false, viewportWidth: 1440 }))
      .toEqual({ mode: 'side', width: 600 })
  })

  it('keeps the chat at least CHAT_MIN wide, the canvas at least DOCK_MIN and at most 60% of the window', () => {
    expect(resolveDockLayout({ centerWidth: 1000, width: 900, maximized: false, viewportWidth: 1300 }).width).toBe(1000 - CHAT_MIN_WIDTH - STAGE_GAP)
    expect(resolveDockLayout({ centerWidth: 1000, width: 100, maximized: false, viewportWidth: 1300 }).width).toBe(DOCK_MIN_WIDTH)
    expect(resolveDockLayout({ centerWidth: 2400, width: 2000, maximized: false, viewportWidth: 2500 }).width).toBe(1500)
  })

  it('overlays the session when maximized, below 1024 or when the center is too narrow for both', () => {
    expect(resolveDockLayout({ centerWidth: 1016, width: 470, maximized: true, viewportWidth: 1300 })).toEqual({ mode: 'overlay', width: 1016 })
    expect(resolveDockLayout({ centerWidth: 1000, width: 470, maximized: false, viewportWidth: 1016 })).toEqual({ mode: 'overlay', width: 1000 })
    const split = CHAT_MIN_WIDTH + STAGE_GAP + DOCK_MIN_WIDTH
    expect(resolveDockLayout({ centerWidth: split - 1, width: 470, maximized: false, viewportWidth: 1300 }).mode).toBe('overlay')
    expect(resolveDockLayout({ centerWidth: split, width: 470, maximized: false, viewportWidth: 1300 }).mode).toBe('side')
  })

  it('treats an invalid width as the default', () => {
    expect(resolveDockLayout({ centerWidth: 1200, width: Number.NaN, maximized: false, viewportWidth: 1440 }).width).toBe(DOCK_DEFAULT_WIDTH)
  })

  it('agrees with dockOverlaysChat, which the shell reads on its own', () => {
    const split = CHAT_MIN_WIDTH + STAGE_GAP + DOCK_MIN_WIDTH
    for (const viewportWidth of [900, 1100, 1440]) {
      for (const centerWidth of [split - 0.6, split - 0.4, split, 1200]) {
        for (const maximized of [false, true]) {
          const overlay = resolveDockLayout({ centerWidth, width: 470, maximized, viewportWidth }).mode === 'overlay'
          expect(dockOverlaysChat(centerWidth, maximized, viewportWidth)).toBe(overlay)
        }
      }
    }
  })
})

describe('sidebarIsDrawer', () => {
  it('keeps the sidebar beside the chat from 1024 while the canvas is closed', () => {
    expect(sidebarIsDrawer(1023)).toBe(true)
    expect(sidebarIsDrawer(1024)).toBe(false)
    expect(sidebarIsDrawer(1440)).toBe(false)
  })

  it('folds the sidebar into a drawer below 1280 while the canvas is open', () => {
    expect(sidebarIsDrawer(1279, { dockOpen: true })).toBe(true)
    expect(sidebarIsDrawer(1280, { dockOpen: true })).toBe(false)
  })
})
