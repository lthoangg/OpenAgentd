/**
 * A touch tablet whose canvas covers the chat: one row, not two. The open
 * tab's own actions stand in the tab strip, and the tab draws no toolbar.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { linuxBrowserPlatform } from '@/__tests__/helpers/comp-nz/module-stubs'
import { renderWithQueryAct } from '@/__tests__/helpers/comp-nz/render'
import { iconStubs } from '@/__tests__/helpers/comp-nz/icons'
import { useGitPanelStore } from '@/stores/useGitPanelStore'
import { useLayoutStore } from '@/stores/useLayoutStore'
import { DOCK_DEFAULT_WIDTH } from '@/lib/workbench-layout'
import { gitDiffResponse } from '../git-diff-mock'

const WORKSPACE = '/repo/project'
const COVERING = 600
const BESIDE = 1000

let touch = true
mock.module('lucide-react', iconStubs)
mock.module('@/hooks/use-touch-first', () => ({ useTouchFirst: () => touch }))
mock.module('@/hooks/useReducedMotion', () => ({ useReducedMotion: () => false }))
mock.module('@/hooks/use-platform', linuxBrowserPlatform)

const DIFF = 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-const a = 1\n+const a = 2\n'

beforeEach(() => {
  touch = true
  useGitPanelStore.setState({ workspaces: {} })
  useLayoutStore.setState({ dockWidth: DOCK_DEFAULT_WIDTH, dockMaximized: false })
  window.innerWidth = 1440
  globalThis.fetch = mock(async (input: unknown) => {
    const url = String(input)
    if (url.includes('/workspace/files/list')) return new Response(JSON.stringify({ workspace: WORKSPACE, truncated: false, files: [] }))
    if (url.includes('/workspace/git-diff')) return gitDiffResponse(url, { workspace: WORKSPACE, is_git_repo: true, diff: DIFF })
    if (url.includes('/workspace/status')) return new Response(JSON.stringify({ workspace: WORKSPACE }))
    return new Response(null, { status: 404 })
  }) as typeof fetch
})
afterEach(cleanup)

async function openDiff(centerWidth: number) {
  const { WorkspacePanel } = await import('@/components/WorkspacePanel')
  await renderWithQueryAct(<WorkspacePanel workspace={WORKSPACE} open centerWidth={centerWidth} diffRequest={{ path: 'a.ts', key: 1 }} />)
  const canvas = screen.getByRole('complementary', { name: 'Canvas' })
  return { canvas, strip: canvas.querySelector<HTMLElement>('[data-dock-strip]')! }
}

describe('Canvas covering the chat on a touch tablet', () => {
  it("puts a diff's actions in the tab strip, with no row under it", async () => {
    const { canvas, strip } = await openDiff(COVERING)

    await userEvent.click(await within(strip).findByRole('button', { name: 'Diff actions' }))
    expect(canvas.querySelector('[data-canvas-toolbar]')).toBeNull()

    expect(screen.getByRole('button', { name: 'Refresh diff' })).toBeTruthy()
    expect(screen.getByText('Wrap lines')).toBeTruthy()
  })

  it('keeps the row beside the chat, and for a mouse', async () => {
    const beside = await openDiff(BESIDE)
    await screen.findByRole('button', { name: 'Refresh diff' })
    expect(beside.canvas.querySelector('[data-canvas-toolbar]')).toBeTruthy()
    cleanup()

    touch = false
    const mouse = await openDiff(COVERING)
    await screen.findByRole('button', { name: 'Refresh diff' })
    expect(mouse.canvas.querySelector('[data-canvas-toolbar]')).toBeTruthy()
    expect(within(mouse.strip).queryByRole('button', { name: 'Diff actions' })).toBeNull()
  })
})
