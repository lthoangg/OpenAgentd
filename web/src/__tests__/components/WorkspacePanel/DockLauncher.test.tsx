/**
 * The launcher's rows by place: views then tools in a repository, tools
 * first where there is no Git (Chat, a plain folder), on desktop and phone.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'

import { DockLauncher, dockOpenItems } from '@/components/WorkspacePanel/DockLauncher'
import { DockOpenMenu } from '@/components/WorkspacePanel/DockOpenMenu'

afterEach(cleanup)

const run = () => {}
const everything = { onOpenChanges: run, onOpenHistory: run, onOpenPlan: run, onOpenResult: run, onOpenSideQuestions: run, onOpenSchedule: run, onOpenTerminal: run, onOpenPreview: run, onOpenFile: run }

describe('dockOpenItems', () => {
  it('lists views, then tools', () => {
    expect(dockOpenItems('macos', everything).map((row) => row.label)).toEqual([
      'Changes', 'History', 'Plan', 'Result', 'Side questions', 'Automations', 'Terminal', 'Preview', 'Find file…',
    ])
  })

  it('leads with files, preview and terminal where there is no Git', () => {
    const rows = dockOpenItems('macos', { onOpenPlan: run, onOpenSchedule: run, onOpenTerminal: run, onOpenPreview: run, onOpenFile: run }, new Set(), {}, { toolsFirst: true })
    expect(rows.map((row) => row.label)).toEqual(['Find file…', 'Preview', 'Terminal', 'Plan', 'Automations'])
  })

  it('drops a row whose handler is missing', () => {
    expect(dockOpenItems('macos', { onOpenFile: run }).map((row) => row.id)).toEqual(['file'])
  })
})

// Menus are text only: a row names what it opens, with no icon beside it.
describe('rows are words only', () => {
  it('on the desktop launcher', () => {
    render(<DockLauncher items={dockOpenItems('macos', everything)} />)
    for (const row of screen.getAllByRole('button')) expect(row.querySelector('svg')).toBeNull()
  })

  // By input, not width: a touch tablet is wider than md and has no keys to press.
  it('hides its keycaps on touch at any width', () => {
    render(<DockLauncher items={dockOpenItems('macos', everything)} />)
    const keys = [...document.querySelectorAll('kbd')]
    expect(keys.length).toBeGreaterThan(0)
    for (const kbd of keys) expect(kbd.className).toContain('pointer-coarse:hidden')
  })

  it('in the "+" menu', () => {
    render(<DockOpenMenu at={{ x: 0, y: 0 }} items={dockOpenItems('macos', everything)} onDismiss={run} />)
    for (const row of screen.getAllByRole('menuitem')) expect(row.querySelector('svg')).toBeNull()
  })

  it('on a phone, where only the chevron follows the words', () => {
    render(<DockLauncher phone items={dockOpenItems('ios', everything)} />)
    for (const row of screen.getAllByRole('button')) expect(row.querySelectorAll('svg').length).toBe(1)
  })
})

describe('DockLauncher on a phone', () => {
  it('puts Views first in a repository', () => {
    render(<DockLauncher phone items={dockOpenItems('ios', { onOpenChanges: run, onOpenSchedule: run, onOpenTerminal: run, onOpenFile: run })} />)
    expect(screen.getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual(['Views', 'Tools'])
  })

  it('puts Tools first where there is no Git, with the files leading', () => {
    render(<DockLauncher phone items={dockOpenItems('ios', { onOpenSchedule: run, onOpenTerminal: run, onOpenPreview: run, onOpenFile: run }, new Set(), {}, { toolsFirst: true })} />)
    const groups = screen.getAllByRole('group')
    expect(groups.map((group) => group.getAttribute('aria-label'))).toEqual(['Tools', 'Views'])
    expect(Array.from(groups[0].querySelectorAll('button'), (row) => row.textContent)).toEqual(['Find file', 'Preview', 'Terminal'])
    expect(Array.from(groups[1].querySelectorAll('button'), (row) => row.textContent)).toEqual(['Automations'])
  })
})
