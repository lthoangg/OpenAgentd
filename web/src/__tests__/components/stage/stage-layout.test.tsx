/**
 * The Stage shell (design/redesign.md → Stage layout): three floating panels
 * on the stage, and how they give way as the window narrows.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render } from '@testing-library/react'

import { StageLayout, stagePanelClass } from '@/components/stage/StageLayout'
import {
  CHAT_MIN_WIDTH,
  DOCK_DEFAULT_WIDTH,
  DOCK_MIN_WIDTH,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  STAGE_GAP,
  dockMaxWidth,
  resolveDockLayout,
  stagePanels,
} from '@/lib/workbench-layout'

afterEach(cleanup)

describe('stage panels as the window narrows', () => {
  it('keeps all three side by side at 1440', () => {
    expect(stagePanels(1440, { canvasOpen: true })).toEqual({ sidebar: 'beside', canvas: 'beside' })
  })

  it('folds the sidebar when the canvas opens at 1200, and not before', () => {
    expect(stagePanels(1200, { canvasOpen: false })).toEqual({ sidebar: 'beside', canvas: 'closed' })
    expect(stagePanels(1200, { canvasOpen: true })).toEqual({ sidebar: 'drawer', canvas: 'beside' })
    expect(stagePanels(1024, { canvasOpen: true })).toEqual({ sidebar: 'drawer', canvas: 'beside' })
    expect(stagePanels(1280, { canvasOpen: true })).toEqual({ sidebar: 'beside', canvas: 'beside' })
  })

  it('shows one panel at a time at 900', () => {
    expect(stagePanels(900, { canvasOpen: false })).toEqual({ sidebar: 'drawer', canvas: 'closed' })
    expect(stagePanels(900, { canvasOpen: true })).toEqual({ sidebar: 'drawer', canvas: 'over' })
    expect(stagePanels(1023, { canvasOpen: true }).canvas).toBe('over')
  })
})

describe('stage panel sizes', () => {
  it('uses the redesign sizes', () => {
    expect([SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH]).toEqual([268, 220, 360])
    expect([CHAT_MIN_WIDTH, DOCK_DEFAULT_WIDTH, DOCK_MIN_WIDTH, STAGE_GAP]).toEqual([520, 470, 360, 8])
  })

  it('opens the canvas at 470 and caps it at 60% of the window, leaving the session 520', () => {
    // 1440: the center is the window less the stage edges and the sidebar with its gap.
    const center = 1440 - 2 * STAGE_GAP - (SIDEBAR_DEFAULT_WIDTH + STAGE_GAP)
    expect(resolveDockLayout({ centerWidth: center, width: DOCK_DEFAULT_WIDTH, maximized: false, viewportWidth: 1440 }))
      .toEqual({ mode: 'side', width: 470 })
    expect(dockMaxWidth(center, 1440)).toBe(center - CHAT_MIN_WIDTH - STAGE_GAP)
    expect(dockMaxWidth(3000, 2000)).toBe(1200)
    expect(resolveDockLayout({ centerWidth: center, width: 100, maximized: false, viewportWidth: 1440 }).width).toBe(DOCK_MIN_WIDTH)
  })
})

describe('StageLayout', () => {
  it('lays the panels on the stage colour with the stage gap around them', () => {
    const { container } = render(
      <StageLayout sidebar={<aside data-testid="sidebar" />}>
        <main className={stagePanelClass} />
      </StageLayout>,
    )
    const stage = container.querySelector('[data-stage]') as HTMLElement
    expect(stage.className).toContain('bg-(--bg-stage)')
    expect(stage.className).toContain('p-(--spacing-stage-gap)')
    expect(stage.firstElementChild?.getAttribute('data-testid')).toBe('sidebar')
    expect(stagePanelClass).toContain('rounded-(--radius-panel)')
  })
})
