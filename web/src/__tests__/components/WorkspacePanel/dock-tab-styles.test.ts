/**
 * The Review panel's tab strip speaks the sidebar's language (DESIGN.md →
 * Editor tabs): it sits on the same chrome tone as the sidebar, header and
 * status bar, and its open tab is marked the way the sidebar marks the open
 * session, so the two side columns read as one design.
 */
import { describe, expect, it } from 'bun:test'

import { listRowSurface } from '@/components/ui/list-row'
import { DOCK_TAB_CLOSE_CLASS, DOCK_TAB_STRIP_CLASS, dockTabClass } from '@/components/WorkspacePanel/dock-tab-styles'

describe('Review panel tab strip', () => {
  it('sits on the chrome tone: the page in light, the recessed rail in dark', () => {
    const classes = DOCK_TAB_STRIP_CLASS.split(' ')
    expect(classes).toContain('bg-(--bg-page)')
    expect(classes).toContain('dark:bg-(--bg-sidebar)')
    expect(classes).not.toContain('bg-(--bg-sidebar)')
  })

  it("marks the open tab like the sidebar's open session: its wash and ink text, at the regular weight", () => {
    const active = dockTabClass(true)
    expect(active).toContain(listRowSurface(true))
    expect(active).not.toContain('font-medium')
    expect(active).toContain('text-(--color-text)')
    // A page-coloured pill vanished on the dark rail (1.04:1).
    expect(active).not.toContain('bg-(--bg-page)')
  })

  it('washes a closed tab on hover the way a sidebar row does', () => {
    expect(dockTabClass(false)).toContain(listRowSurface(false))
  })

  // One strip: no pane without focus to step back from.
  it('marks the open tab one way, with no pane-focus variant', () => {
    expect(dockTabClass(true)).not.toContain('data-pane-unfocused')
    expect(dockTabClass(true).split(' ')).toContain('text-(--color-text)')
    expect(dockTabClass(false)).not.toContain('data-pane-unfocused')
  })

  // Fading the whole strip to 50% left its labels at 2.1–2.3:1: the words
  // stay readable.
  it('never fades the tab labels', () => {
    for (const classes of [DOCK_TAB_STRIP_CLASS, dockTabClass(true), dockTabClass(false), DOCK_TAB_CLOSE_CLASS]) {
      expect(classes).not.toMatch(/(?:^|\s)(?:\[[^\]]*\]:)?opacity-(?:[1-9]\d?)(?:\s|$)/)
    }
  })
})
