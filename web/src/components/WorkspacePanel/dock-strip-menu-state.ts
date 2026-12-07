import { defineMachine } from '@/utils/machine'

type Point = { x: number; y: number }

/**
 * The canvas tab strip's one open menu (``DockTabBar``): a tab's menu
 * (right click, Shift+F10), the "+" menu (its button, or a double click on
 * the strip's free end), or the list of every tab. One shows at a time.
 *
 * - ``closed``: none.
 * - ``tab``: the menu of the tab ``id``, at ``at``.
 * - ``add``: the "+" menu, at ``at``.
 * - ``list``: every tab, at ``at``.
 *
 * Opening one replaces whatever is open (a menu fading out after a click
 * elsewhere is still open until its fade ends). A menu says which one it is
 * as it closes, so the late dismiss of a menu that was replaced changes
 * nothing.
 */
export type DockStripMenu =
  | { kind: 'closed' }
  | { kind: 'tab'; id: string; at: Point }
  | { kind: 'add'; at: Point }
  | { kind: 'list'; at: Point }

export type DockStripMenuKind = Exclude<DockStripMenu['kind'], 'closed'>

export type DockStripMenuEvent =
  | { type: 'openTab'; id: string; at: Point }
  | { type: 'openAdd'; at: Point }
  | { type: 'openList'; at: Point }
  | { type: 'close'; menu: DockStripMenuKind }

export const STRIP_MENU_CLOSED: DockStripMenu = { kind: 'closed' }

const opens = {
  openTab: (_: DockStripMenu, e: { id: string; at: Point }): DockStripMenu => ({ kind: 'tab', id: e.id, at: e.at }),
  openAdd: (_: DockStripMenu, e: { at: Point }): DockStripMenu => ({ kind: 'add', at: e.at }),
  openList: (_: DockStripMenu, e: { at: Point }): DockStripMenu => ({ kind: 'list', at: e.at }),
}

/** Closes the open menu when it is the one that asked; a replaced menu's dismiss changes nothing. */
const closeOwn = (s: DockStripMenu, e: { menu: DockStripMenuKind }): DockStripMenu => (s.kind === e.menu ? STRIP_MENU_CLOSED : s)

export const dockStripMenuMachine = defineMachine<DockStripMenu, DockStripMenuEvent>('dock strip menu', {
  closed: {
    ...opens,
    // The dismiss of a menu that was replaced, then the replacement closed.
    close: (s) => s,
  },
  tab: { ...opens, close: closeOwn },
  add: { ...opens, close: closeOwn },
  list: { ...opens, close: closeOwn },
})

export const dockStripMenuStep = (s: DockStripMenu, e: DockStripMenuEvent): DockStripMenu => dockStripMenuMachine.transition(s, e)

/** Where ``kind`` is open, or ``null``. */
export function stripMenuAt(s: DockStripMenu, kind: 'add' | 'list'): Point | null {
  return s.kind === kind ? s.at : null
}
