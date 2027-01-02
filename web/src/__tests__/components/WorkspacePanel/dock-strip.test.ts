/**
 * The canvas's one tab strip (design/redesign.md → Stage layout; plan step
 * 2.4): a reusable preview tab, views before documents, closing goes back to
 * the tab used before, terminals are tabs like any other, and a save from the
 * split panes of before comes back as one strip.
 */
import { describe, expect, it } from 'bun:test'

import {
  EMPTY_DOCK_STRIP,
  activateTab,
  closeTabs,
  keepTab,
  moveWithinStrip,
  openTab,
  reopenClosedTab,
  restoreDockStrip,
  serializeDockStrip,
  stripTabs,
  syncTerminalTabs,
  type DockStrip,
} from '@/components/WorkspacePanel/dock-strip'
import { BROWSER_TAB_ID, PLAN_TAB, REVIEW_TAB, type DockTab } from '@/components/WorkspacePanel/dock-tabs'

const file = (path: string): DockTab => ({ id: `file:${path}`, type: 'file', title: path, file: { path, name: path, size: 1, mtime: 0, mime: 'text/plain' } })
const diff = (path: string): DockTab => ({ id: `diff:${path}`, type: 'diff', title: path, path, status: 'M' })
const term = (id: string): DockTab => ({ id: `terminal:${id}`, type: 'terminal', title: `Terminal ${id}`, termId: id })
const attachment = (name: string): DockTab => ({ id: `attachment:${name}`, type: 'attachment', title: name, item: { type: 'image', src: `/u/${name}`, name } })
const strip = (state: DockStrip) => stripTabs(state).map((tab) => tab.id)
const roundTrip = (state: DockStrip) => restoreDockStrip(JSON.parse(JSON.stringify(serializeDockStrip(state))))!

function withTabs(...tabs: DockTab[]): DockStrip {
  return tabs.reduce((state, tab) => openTab(state, tab), EMPTY_DOCK_STRIP)
}

describe('the strip', () => {
  it('lists views before documents, whatever the opening order', () => {
    expect(strip(withTabs(file('a.ts'), REVIEW_TAB, diff('b.ts'), PLAN_TAB))).toEqual(['review', 'plan', 'file:a.ts', 'diff:b.ts'])
  })

  it('opens a new tab after the one on show, and shows it', () => {
    const state = openTab(activateTab(withTabs(diff('a.ts'), diff('b.ts')), 'diff:a.ts'), term('1'))
    expect(strip(state)).toEqual(['diff:a.ts', 'terminal:1', 'diff:b.ts'])
    expect(state.active).toBe('terminal:1')
  })

  it('reuses one preview tab until it is kept', () => {
    let state = openTab(EMPTY_DOCK_STRIP, REVIEW_TAB)
    state = openTab(state, file('a.ts'), { preview: true })
    state = openTab(state, file('b.ts'), { preview: true })
    expect(strip(state)).toEqual(['review', 'file:b.ts'])

    state = keepTab(state, 'file:b.ts')
    state = openTab(state, diff('c.ts'), { preview: true })
    expect(strip(state)).toEqual(['review', 'file:b.ts', 'diff:c.ts'])
    expect(state.preview).toBe('diff:c.ts')
  })

  it('keeps a preview tab once it is opened for keeps', () => {
    let state = openTab(EMPTY_DOCK_STRIP, file('a.ts'), { preview: true })
    state = openTab(state, file('a.ts'))
    expect(state.preview).toBeNull()
  })

  it('shows the tab used before the one that closes', () => {
    const state = activateTab(activateTab(withTabs(file('a'), file('b'), file('c')), 'file:a'), 'file:c')
    expect(closeTabs(state, ['file:c']).active).toBe('file:a')
    // Closing several, the latest used of what stays.
    expect(closeTabs(state, ['file:c', 'file:a']).active).toBe('file:b')
  })

  it('falls back to the right neighbour, else the left one, with no history', () => {
    let state = activateTab(withTabs(file('a'), file('b'), file('c')), 'file:b')
    expect(closeTabs(state, ['file:b']).active).toBe('file:c')
    state = activateTab(state, 'file:c')
    expect(closeTabs(state, ['file:c']).active).toBe('file:b')
    expect(closeTabs(roundTrip(activateTab(state, 'file:a')), ['file:a']).active).toBe('file:b')
  })

  it('shows the launcher once the last tab closes', () => {
    const state = closeTabs(withTabs(file('a')), ['file:a'])
    expect(strip(state)).toEqual([])
    expect(state.active).toBe('')
  })

  it('reorders, keeping views before documents', () => {
    let state = withTabs(REVIEW_TAB, PLAN_TAB, file('a'), file('b'))
    state = moveWithinStrip(state, 'file:b', 2)
    expect(strip(state)).toEqual(['review', 'plan', 'file:b', 'file:a'])
    state = moveWithinStrip(state, 'file:a', 0)
    expect(strip(state)).toEqual(['review', 'plan', 'file:a', 'file:b'])
  })
})

describe('reopening closed tabs', () => {
  it('brings the last closed tab back where it was, shown and kept', () => {
    let state = openTab(withTabs(diff('a.ts'), diff('b.ts')), file('c.ts'), { preview: true })
    state = activateTab(state, 'diff:b.ts')
    state = closeTabs(state, ['diff:b.ts'])
    state = closeTabs(state, ['file:c.ts'])
    expect(strip(state)).toEqual(['diff:a.ts'])

    state = reopenClosedTab(state)
    expect(strip(state)).toEqual(['diff:a.ts', 'file:c.ts'])
    expect(state.active).toBe('file:c.ts')
    expect(state.preview).toBeNull()

    state = reopenClosedTab(state)
    expect(strip(state)).toEqual(['diff:a.ts', 'diff:b.ts', 'file:c.ts'])
    expect(state.active).toBe('diff:b.ts')
    expect(reopenClosedTab(state).tabs).toEqual(state.tabs)
  })

  it('undoes a close of several tabs at once, in their order', () => {
    let state = activateTab(withTabs(diff('a.ts'), diff('b.ts'), diff('c.ts'), diff('d.ts')), 'diff:c.ts')
    state = closeTabs(activateTab(state, 'diff:a.ts'), ['diff:b.ts', 'diff:c.ts', 'diff:d.ts'])
    expect(strip(state)).toEqual(['diff:a.ts'])

    state = reopenClosedTab(state)
    expect(strip(state)).toEqual(['diff:a.ts', 'diff:b.ts', 'diff:c.ts', 'diff:d.ts'])
    expect(state.active).toBe('diff:b.ts')
  })

  it('shows the reopened tab that was on show', () => {
    let state = activateTab(withTabs(diff('a.ts'), diff('b.ts'), diff('c.ts')), 'diff:c.ts')
    state = closeTabs(state, ['diff:b.ts', 'diff:c.ts'])
    expect(reopenClosedTab(state).active).toBe('diff:c.ts')
  })

  it('skips a close whose tabs were opened again', () => {
    let state = withTabs(diff('a.ts'), diff('b.ts'), diff('c.ts'))
    state = closeTabs(state, ['diff:a.ts'])
    state = closeTabs(state, ['diff:b.ts'])
    state = openTab(state, diff('b.ts'))
    state = reopenClosedTab(state)
    expect(strip(state)).toEqual(['diff:a.ts', 'diff:c.ts', 'diff:b.ts'])
    expect(state.active).toBe('diff:a.ts')
    expect(state.closed).toEqual([])
  })
})

describe('terminals', () => {
  it('are not remembered for reopening: closing one ends its shell', () => {
    const state = closeTabs(withTabs(diff('a.ts'), term('1')), ['terminal:1'])
    expect(state.closed ?? []).toEqual([])
    expect(reopenClosedTab(state)).toBe(state)
  })

  it('adopts new shells without showing them, and drops the ones that ended', () => {
    let state = withTabs(REVIEW_TAB, diff('a.ts'))
    state = syncTerminalTabs(state, [{ id: '1', title: 'zsh' }, { id: '2', title: 'node' }])
    expect(strip(state)).toEqual(['review', 'diff:a.ts', 'terminal:1', 'terminal:2'])
    expect(state.active).toBe('diff:a.ts')
    state = syncTerminalTabs(state, [{ id: '2', title: 'node' }])
    expect(strip(state)).toEqual(['review', 'diff:a.ts', 'terminal:2'])
  })

  it('renames a terminal tab with its shell', () => {
    const state = syncTerminalTabs(withTabs(term('1')), [{ id: '1', title: 'bun dev' }])
    expect(stripTabs(state)[0].title).toBe('bun dev')
  })

  it('shows an adopted shell in an empty strip, the preferred one first', () => {
    expect(syncTerminalTabs(EMPTY_DOCK_STRIP, [{ id: '1', title: 'zsh' }]).active).toBe('terminal:1')
    const state = syncTerminalTabs(EMPTY_DOCK_STRIP, [{ id: '1', title: 'a' }, { id: '2', title: 'b' }, { id: '3', title: 'c' }], '2')
    expect(state.active).toBe('terminal:2')
    expect(syncTerminalTabs(EMPTY_DOCK_STRIP, [{ id: '1', title: 'a' }], '9').active).toBe('terminal:1')
  })

  it('never lets the preferred shell take over a strip that already shows a tab', () => {
    const state = syncTerminalTabs(withTabs(file('a.ts')), [{ id: '1', title: 'a' }, { id: '2', title: 'b' }], '2')
    expect(state.active).toBe('file:a.ts')
    expect(strip(state)).toEqual(['file:a.ts', 'terminal:1', 'terminal:2'])
  })
})

describe('memory', () => {
  it('does not save closed tabs', () => {
    const state = closeTabs(withTabs(diff('a.ts'), diff('b.ts')), ['diff:a.ts'])
    expect(state.closed).toHaveLength(1)
    expect(roundTrip(state).closed).toBeUndefined()
  })

  it('saves the tabs, terminals by id, and restores them', () => {
    const state = activateTab(withTabs(REVIEW_TAB, diff('a.ts'), term('1')), 'diff:a.ts')
    const restored = roundTrip(state)
    expect(strip(restored)).toEqual(strip(state))
    expect(restored.active).toBe('diff:a.ts')
  })

  it('leaves uploads out', () => {
    expect(strip(roundTrip(withTabs(REVIEW_TAB, attachment('a.png'))))).toEqual(['review'])
  })

  it('flattens a save from the split panes into one strip, in pane order, showing the focused pane\'s tab', () => {
    const saved = {
      v: 2,
      tabs: [REVIEW_TAB, diff('a.ts'), diff('b.ts'), term('1')],
      panes: {
        p1: { tabs: ['review', 'diff:a.ts'], active: 'diff:a.ts', preview: 'diff:a.ts' },
        p2: { tabs: ['diff:b.ts', 'terminal:1'], active: 'terminal:1', preview: null },
      },
      layout: { axis: 'row', children: [{ pane: 'p2' }, { pane: 'p1' }], sizes: [0.5, 0.5] },
      focused: 'p1',
    }
    const restored = restoreDockStrip(saved)!
    expect(strip(restored)).toEqual(['review', 'diff:b.ts', 'terminal:1', 'diff:a.ts'])
    expect(restored.active).toBe('diff:a.ts')
    expect(restored.preview).toBe('diff:a.ts')
  })

  it('flattens a save from the two-group panel too', () => {
    const saved = { tabs: [REVIEW_TAB, diff('a.ts'), diff('b.ts')], lower: ['diff:b.ts'], active: ['diff:a.ts', 'diff:b.ts'], focused: 1, split: true }
    const restored = restoreDockStrip(saved)!
    expect(strip(restored)).toEqual(['review', 'diff:a.ts', 'diff:b.ts'])
    expect(restored.active).toBe('diff:b.ts')
  })

  it('ignores a save it cannot read', () => {
    expect(restoreDockStrip(null)).toBeNull()
    expect(restoreDockStrip({ tabs: 'nope' })).toBeNull()
  })

  it("gives a remembered review tab today's name, not the one it was saved with", () => {
    const saved = { v: 3, tabs: [{ ...REVIEW_TAB, title: 'Review' }], active: '', preview: null }
    expect(restoreDockStrip(saved)!.tabs[0].title).toBe('Changes')
  })

  it('keeps one Preview tab from a save with a tab per page: the one on show, else the last', () => {
    const page = (url: string): DockTab => ({ id: `preview:url:${url}`, type: 'preview', title: url, target: { kind: 'url', url }, navKey: 0 })
    const a = page('http://localhost:3000')
    const b = page('http://localhost:5173')
    const shown = restoreDockStrip({ v: 3, tabs: [a, file('x.ts'), b], active: a.id, preview: null })!
    expect(shown.tabs.map((tab) => tab.id)).toEqual([BROWSER_TAB_ID, 'file:x.ts'])
    expect(shown.active).toBe(BROWSER_TAB_ID)
    expect(shown.tabs[0]).toMatchObject({ type: 'preview', target: { url: 'http://localhost:3000' } })

    const last = restoreDockStrip({ v: 3, tabs: [a, file('x.ts'), b], active: 'file:x.ts', preview: null })!
    expect(last.tabs.map((tab) => tab.id)).toEqual(['file:x.ts', BROWSER_TAB_ID])
    expect(last.tabs[1]).toMatchObject({ target: { url: 'http://localhost:5173' } })
    expect(last.active).toBe('file:x.ts')
  })

  it('brings a workspace page back from a Preview tab as its file tab, once', () => {
    const page = (path: string): DockTab => ({ id: `preview:file:${path}`, type: 'preview', title: path, target: { kind: 'file', path }, navKey: 0 }) as unknown as DockTab
    const site: DockTab = { id: 'preview:url:http://localhost:3000', type: 'preview', title: 'app', target: { kind: 'url', url: 'http://localhost:3000' }, navKey: 0 }
    const open = page('docs/a.html')
    const restored = restoreDockStrip({ v: 3, tabs: [site, open, file('b.html'), page('b.html')], active: open.id, preview: null })!
    expect(restored.tabs.map((tab) => tab.id)).toEqual([BROWSER_TAB_ID, 'file:docs/a.html', 'file:b.html'])
    expect(restored.active).toBe('file:docs/a.html')
    expect(restored.tabs[1]).toMatchObject({ type: 'file', title: 'a.html', file: { path: 'docs/a.html', name: 'a.html' } })
  })

  it('opens the one Git tab of before as Changes', () => {
    const saved = JSON.parse(JSON.stringify(serializeDockStrip(withTabs(REVIEW_TAB))))
    saved.tabs[0].title = 'Git'
    expect(restoreDockStrip(saved)!.tabs[0]).toEqual(REVIEW_TAB)
  })

  it('drops a remembered Tasks tab, which no longer exists', () => {
    const saved = { v: 3, tabs: [{ id: 'tasks', type: 'tasks', title: 'Tasks' }, file('x.ts')], active: 'file:x.ts', preview: null }
    const restored = restoreDockStrip(saved)!
    expect(restored.tabs.map((tab) => tab.id)).toEqual(['file:x.ts'])
    expect(restored.active).toBe('file:x.ts')
  })
})
