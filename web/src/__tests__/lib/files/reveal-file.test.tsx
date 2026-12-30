/**
 * "Reveal in Finder": offered by the desktop app for a server on this
 * computer, in the system's own words, in every menu that acts on a file
 * except for a file that is gone.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { WorkspaceFileInfo } from '@/api/types'
import { restoreNavigatorOS, setNavigatorOS } from '@/__tests__/helpers/navigator-os'
import { DockActionMenus } from '@/components/WorkspacePanel/DockActionMenus'
import { DockTabBar } from '@/components/WorkspacePanel/DockTabBar'
import { FilePreviewSubPanel } from '@/components/WorkspacePanel/FilePreviewSubPanel'
import type { ChangedFileInfo } from '@/components/WorkspacePanel/diff-helpers'
import type { DockTab } from '@/components/WorkspacePanel/dock-tabs'
import { renderWithQueryAct } from '@/__tests__/helpers/comp-nz/render'
import { revealFile, revealFileLabel } from '@/lib/files/reveal-file'
import { useToastStore } from '@/stores/useToastStore'

let gone = false
const revealed: string[] = []
mock.module('@tauri-apps/plugin-opener', () => ({
  revealItemInDir: async (path: string) => {
    if (gone) throw new Error('No such file or directory (os error 2)')
    revealed.push(path)
  },
}))

const LOCAL = 'http://127.0.0.1:4082'
const realFetch = globalThis.fetch

function runIn({ desktop = true, server = LOCAL }: { desktop?: boolean; server?: string } = {}) {
  if (desktop) window.__TAURI_INTERNALS__ = {}
  else delete window.__TAURI_INTERNALS__
  Object.defineProperty(window, '__OAD_API_BASE_URL__', { value: server, configurable: true, writable: true })
}

beforeEach(() => {
  gone = false
  revealed.length = 0
  useToastStore.setState({ toasts: [] })
  setNavigatorOS('macos')
  runIn()
  globalThis.fetch = (async () => new Response('const value = 1')) as unknown as typeof fetch
})

afterEach(() => {
  cleanup()
  globalThis.fetch = realFetch
  delete window.__TAURI_INTERNALS__
  Reflect.deleteProperty(window, '__OAD_API_BASE_URL__')
  restoreNavigatorOS()
})

describe('revealFileLabel', () => {
  it('uses the words of the system the app runs on', () => {
    expect(revealFileLabel()).toBe('Reveal in Finder')
    setNavigatorOS('windows')
    expect(revealFileLabel()).toBe('Show in File Explorer')
    setNavigatorOS('linux')
    expect(revealFileLabel()).toBe('Show in file manager')
  })

  it('is not offered in a browser, or for a server on another computer', () => {
    runIn({ desktop: false })
    expect(revealFileLabel()).toBeNull()
    runIn({ server: 'https://other.example.com' })
    expect(revealFileLabel()).toBeNull()
  })
})

describe('revealFile', () => {
  it('reveals the absolute path', async () => {
    await revealFile('/repo', 'src/app.ts')
    expect(revealed).toEqual(['/repo/src/app.ts'])
  })

  it('says so when the file is no longer there', async () => {
    gone = true
    await revealFile('/repo', 'src/app.ts')
    const [toast] = useToastStore.getState().toasts
    expect(toast?.title).toBe("Couldn't show the file")
    expect(toast?.description).toBe('It may have been moved or deleted.')
  })
})

describe('the menus that offer it', () => {
  const noop = () => {}
  const changed = (status: ChangedFileInfo['status']) => ({ path: 'src/app.ts', status, additions: 1, deletions: 1 }) as ChangedFileInfo
  const info: WorkspaceFileInfo = { path: 'src/app.ts', name: 'app.ts', size: 15, mtime: 1, mime: 'text/plain' }

  function changesMenu(status: ChangedFileInfo['status'], at: { x: number; y: number } | null) {
    return render(
      <DockActionMenus
        workspace="/repo"
        actions={{ kind: 'fileMenu', file: changed(status), at }}
        send={noop}
        isLatestCommit={false}
        gitActionPending={false}
        hasWorkingDiff={() => true}
        onOpenFile={noop}
        onOpenDiffTab={noop}
        onOpenCommitTab={noop}
        onCommitAction={noop}
        onConfirmDiscard={noop}
      />,
    )
  }

  function tabMenu(tab: DockTab) {
    const view = render(
      <DockTabBar
        tabs={[tab]}
        activeTabId={tab.id}
        workspace="/repo"
        terminalMetas={[]}
        mobile={false}
        os="macos"
        registerTabRef={noop}
        onActivate={noop}
        onClose={noop}
        maximized={false}
        onToggleMaximized={noop}
      />,
    )
    fireEvent.contextMenu(document.querySelector(`[data-dock-tab="${tab.id}"] button`)!)
    return view
  }

  it('a changed file, from the right-click menu and the narrow window\'s sheet', async () => {
    const menu = changesMenu('M', { x: 10, y: 10 })
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reveal in Finder' }))
    await waitFor(() => expect(revealed).toEqual(['/repo/src/app.ts']))
    menu.unmount()
    changesMenu('M', null)
    fireEvent.click(screen.getByRole('button', { name: 'Reveal in Finder' }))
    await waitFor(() => expect(revealed).toHaveLength(2))
  })

  it('not a deleted changed file', () => {
    const menu = changesMenu('D', { x: 10, y: 10 })
    expect(screen.getByRole('menuitem', { name: 'Copy path' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Reveal in Finder' })).toBeNull()
    menu.unmount()
    changesMenu('D', null)
    expect(screen.queryByRole('button', { name: 'Reveal in Finder' })).toBeNull()
  })

  it('a file or diff tab, unless its file is gone', async () => {
    const file = tabMenu({ id: 'f', type: 'file', title: 'app.ts', file: info })
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reveal in Finder' }))
    await waitFor(() => expect(revealed).toEqual(['/repo/src/app.ts']))
    file.unmount()
    const diff = tabMenu({ id: 'd', type: 'diff', title: 'app.ts', path: 'src/app.ts', status: 'M' })
    expect(screen.getByRole('menuitem', { name: 'Reveal in Finder' })).toBeTruthy()
    diff.unmount()
    const goneFile = tabMenu({ id: 'f', type: 'file', title: 'app.ts', file: { ...info, deleted: true } })
    expect(screen.queryByRole('menuitem', { name: 'Reveal in Finder' })).toBeNull()
    goneFile.unmount()
    tabMenu({ id: 'd', type: 'diff', title: 'app.ts', path: 'src/app.ts', status: 'D' })
    expect(screen.getByRole('menuitem', { name: 'Copy path' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Reveal in Finder' })).toBeNull()
  })

  it('the file preview\'s path, unless its file is gone', async () => {
    const openPathMenu = () => fireEvent.contextMenu(document.querySelector('[data-file-preview-path]')!, { clientX: 20, clientY: 10 })
    await renderWithQueryAct(<FilePreviewSubPanel workspace="/repo" file={info} />)
    openPathMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reveal in Finder' }))
    await waitFor(() => expect(revealed).toEqual(['/repo/src/app.ts']))
    cleanup()
    await renderWithQueryAct(<FilePreviewSubPanel workspace="/repo" file={{ ...info, deleted: true }} />)
    openPathMenu()
    expect(screen.getByRole('menuitem', { name: 'Copy path' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Reveal in Finder' })).toBeNull()
  })
})
