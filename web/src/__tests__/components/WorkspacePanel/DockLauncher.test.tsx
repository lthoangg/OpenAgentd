/**
 * The empty canvas: a phone lists the "+" menu's rows (views then tools in a
 * repository, tools first where there is no Git); desktop and tablet say no
 * tab is open and point an arrow at "+".
 */
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'

import { DockLauncher, dockOpenItems } from '@/components/WorkspacePanel/DockLauncher'
import { DockOpenMenu } from '@/components/WorkspacePanel/DockOpenMenu'
import { arrowGeometry } from '@/components/WorkspacePanel/DockEmptyArrow'
import { restoreNavigatorOS, setNavigatorOS } from '@/__tests__/helpers/navigator-os'
import { APP_SHORTCUTS, shortcutLabel, type AppShortcutName } from '@/lib/app-shortcuts'
import type { OS } from '@/hooks/use-platform'

beforeEach(() => setNavigatorOS('macos'))
afterEach(() => {
  cleanup()
  restoreNavigatorOS()
})

/** The label function a component gets from useShortcutLabel, for one OS. */
const labelsFor = (os: OS) => (name: AppShortcutName) => shortcutLabel(APP_SHORTCUTS[name], os)

const run = () => {}
const everything = { onOpenChanges: run, onOpenHistory: run, onOpenPlan: run, onOpenResult: run, onOpenSideQuestions: run, onOpenSchedule: run, onOpenUsage: run, onOpenTerminal: run, onOpenPreview: run, onOpenFile: run }

describe('dockOpenItems', () => {
  it('lists views, then tools', () => {
    expect(dockOpenItems(labelsFor('macos'), everything).map((row) => row.label)).toEqual([
      'Changes', 'History', 'Plan', 'Result', 'Side questions', 'Automations', 'Usage', 'Terminal', 'Preview', 'Find file…',
    ])
  })

  // OPE2-30's approved plan: each row shows its key; Plan and Result have none.
  it('shows each row\'s key beside it, and the plugin panels\' ⌥⌘1… in menu order', () => {
    const panels = ['A', 'B', 'C'].map((id) => ({ id: `plugin:p/${id}`, label: `Panel ${id}`, run }))
    const keys = Object.fromEntries(dockOpenItems(labelsFor('macos'), { ...everything, pluginPanels: panels }).map((row) => [row.label, row.shortcut]))
    expect(keys).toEqual({
      Changes: '⌘⇧G', History: '⌘⇧H', Plan: undefined, Result: undefined, 'Side questions': '⌘⇧B', Automations: '⌘⇧A', Usage: '⌘U',
      'Panel A': '⌥⌘1', 'Panel B': '⌥⌘2', 'Panel C': '⌥⌘3',
      Terminal: '⌥⌘T', Preview: '⌘⇧P', 'Find file…': '⌘P',
    })
  })

  it('gives a plugin panel past the seventh no key', () => {
    const panels = Array.from({ length: 8 }, (_, i) => ({ id: `plugin:p/${i}`, label: `Panel ${i + 1}`, run }))
    const rows = dockOpenItems(labelsFor('macos'), { pluginPanels: panels })
    expect(rows.map((row) => row.shortcut)).toEqual(['⌥⌘1', '⌥⌘2', '⌥⌘3', '⌥⌘4', '⌥⌘5', '⌥⌘6', '⌥⌘7', undefined])
  })

  it('leads with files, preview and terminal where there is no Git', () => {
    const rows = dockOpenItems(labelsFor('macos'), { onOpenPlan: run, onOpenSchedule: run, onOpenTerminal: run, onOpenPreview: run, onOpenFile: run }, new Set(), {}, { toolsFirst: true })
    expect(rows.map((row) => row.label)).toEqual(['Find file…', 'Preview', 'Terminal', 'Plan', 'Automations'])
  })

  it('drops a row whose handler is missing', () => {
    expect(dockOpenItems(labelsFor('macos'), { onOpenFile: run }).map((row) => row.id)).toEqual(['file'])
  })
})

// Menus are text only: a row names what it opens, with no icon beside it.
describe('rows are words only', () => {
  it('in the "+" menu', () => {
    render(<DockOpenMenu at={{ x: 0, y: 0 }} items={dockOpenItems(labelsFor('macos'), everything)} onDismiss={run} />)
    for (const row of screen.getAllByRole('menuitem')) expect(row.querySelector('svg')).toBeNull()
  })

  it('on a phone, where only the chevron follows the words', () => {
    render(<DockLauncher phone items={dockOpenItems(labelsFor('ios'), everything)} />)
    for (const row of screen.getAllByRole('button')) expect(row.querySelectorAll('svg').length).toBe(1)
  })
})

describe('DockLauncher on a phone', () => {
  it('puts Views first in a repository', () => {
    render(<DockLauncher phone items={dockOpenItems(labelsFor('ios'), { onOpenChanges: run, onOpenSchedule: run, onOpenTerminal: run, onOpenFile: run })} />)
    expect(screen.getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual(['Views', 'Tools'])
  })

  it('puts Tools first where there is no Git, with the files leading', () => {
    render(<DockLauncher phone items={dockOpenItems(labelsFor('ios'), { onOpenSchedule: run, onOpenTerminal: run, onOpenPreview: run, onOpenFile: run }, new Set(), {}, { toolsFirst: true })} />)
    const groups = screen.getAllByRole('group')
    expect(groups.map((group) => group.getAttribute('aria-label'))).toEqual(['Tools', 'Views'])
    expect(Array.from(groups[0].querySelectorAll('button'), (row) => row.textContent)).toEqual(['Find file', 'Preview', 'Terminal'])
    expect(Array.from(groups[1].querySelectorAll('button'), (row) => row.textContent)).toEqual(['Automations'])
  })
})

describe('DockLauncher on desktop and tablet', () => {
  it('says no tab is open, with the way to open one, and lists no rows', () => {
    render(<DockLauncher items={dockOpenItems(labelsFor('macos'), everything)} />)
    expect(screen.getByText('No tab open')).toBeTruthy()
    expect(screen.queryAllByRole('button')).toHaveLength(0)
    expect(screen.queryByRole('group')).toBeNull()
    // The shortcut as this platform spells it, hidden on touch (no keys to press).
    const kbd = document.querySelector('kbd')!
    expect(kbd.textContent).toBe('⌘T')
    expect(kbd.className).toContain('pointer-coarse:hidden')
    expect(kbd.parentElement!.textContent).toBe('Open one with +⌘T')
  })

  it('spells the shortcut for the platform', () => {
    setNavigatorOS('linux')
    render(<DockLauncher items={dockOpenItems(labelsFor('linux'), everything)} />)
    expect(document.querySelector('kbd')?.textContent).toBe('Ctrl+T')
  })

  it('draws no arrow without a "+" to point at', () => {
    render(<DockLauncher items={dockOpenItems(labelsFor('macos'), everything)} />)
    expect(document.querySelector('[data-dock-empty-arrow]')).toBeNull()
  })

  it('points the arrow, hidden from assistive tech, at the "+" above it', () => {
    const boxes: Record<string, DOMRect> = {
      plus: new DOMRect(380, 6, 26, 26),
      body: new DOMRect(0, 38, 480, 520),
      message: new DOMRect(190, 300, 100, 40),
    }
    const spy = spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-dock-add')) return boxes.plus
      if (this.hasAttribute('data-dock-empty')) return boxes.body
      return boxes.message
    })
    try {
      render(
        <div data-dock-canvas="">
          <div data-dock-strip=""><button type="button" data-dock-add="">+</button></div>
          <DockLauncher items={dockOpenItems(labelsFor('macos'), everything)} />
        </div>,
      )
      const arrow = document.querySelector('[data-dock-empty-arrow]')!
      expect(arrow.getAttribute('aria-hidden')).toBe('true')
      // The head's tip sits under the middle of "+", just below the strip.
      const tip = arrow.querySelector('.oa-arrow-head')!.getAttribute('d')!.split(' L')[1].split(' ').map(Number)
      expect(tip[0]).toBeCloseTo(393, 0)
      expect(tip[1]).toBeGreaterThan(0)
      expect(tip[1]).toBeLessThan(8)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('arrowGeometry', () => {
  it('runs from the start to the end, with the head just past the end', () => {
    const arrow = arrowGeometry({ x: 280, y: 260 }, { x: 400, y: 4 })!
    expect(arrow.line.startsWith('M280 260 C')).toBe(true)
    expect(arrow.line.endsWith(' 400 4')).toBe(true)
    expect(arrow.length).toBeGreaterThan(256)
    // The nudge leads toward "+": up.
    expect(arrow.nudge.y).toBeLessThan(0)
  })

  it('swings out on the side away from "+", whichever side "+" is on', () => {
    const firstControlX = (line: string) => Number(line.split(' C')[1].split(' ')[0])
    expect(firstControlX(arrowGeometry({ x: 280, y: 260 }, { x: 400, y: 4 })!.line)).toBeLessThan(280)
    expect(firstControlX(arrowGeometry({ x: 200, y: 260 }, { x: 80, y: 4 })!.line)).toBeGreaterThan(200)
  })

  it('draws nothing when "+" is too close above the start', () => {
    expect(arrowGeometry({ x: 280, y: 40 }, { x: 400, y: 4 })).toBeNull()
  })
})
