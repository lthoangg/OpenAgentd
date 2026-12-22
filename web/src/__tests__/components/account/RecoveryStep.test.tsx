/**
 * The recovery code may be copied (tunnel-threats.md, "Recovery code"): the
 * code alone does not open the account. A copy is cleared, best effort,
 * two minutes later while the app is visible.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { recordingInvoke, type TauriCall } from '@/__tests__/helpers/comp-nz/module-stubs'
import { cancelClipboardClear, CLIPBOARD_CLEAR_MS } from '@/lib/clipboard-clear'
import { useFakeTimers } from '../../fake-timers'

const realPlatform = await import('@/hooks/use-platform')
const getRealPlatform = realPlatform.getPlatform
let platform: Pick<ReturnType<typeof getRealPlatform>, 'isTauri' | 'os'> | undefined
let calls: TauriCall[] = []
let saves = false
let confirmed: { first: string; second: string }[] = []
mock.module('@/hooks/use-platform', () => ({
  ...realPlatform,
  getPlatform: () => ({ ...getRealPlatform(), ...platform }),
  usePlatform: () => ({ ...getRealPlatform(), ...platform }),
}))
mock.module('@tauri-apps/api/core', recordingInvoke(() => ({ save_workspace_file: () => saves }), () => calls))
const { RecoveryStep } = await import('@/components/account/RecoveryStep')

const CODE = 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEE-FFFFF-GGGGG'
let writes: string[] = []
let failWrites = false
let visibility: DocumentVisibilityState = 'visible'
const realClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
const realVisibility = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState')

beforeEach(() => {
  platform = undefined
  calls = []
  saves = false
  confirmed = []
  writes = []
  failWrites = false
  visibility = 'visible'
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        if (failWrites) throw new Error('NotAllowedError')
        writes.push(text)
      },
    },
  })
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
})

afterEach(() => {
  cleanup()
  cancelClipboardClear()
  if (realClipboard) Object.defineProperty(navigator, 'clipboard', realClipboard)
  delete (document as unknown as Record<string, unknown>).visibilityState
  if (realVisibility) Object.defineProperty(Document.prototype, 'visibilityState', realVisibility)
})

function element(error: Error | null) {
  return (
    <RecoveryStep
      code={CODE}
      check={[2, 5]}
      busy={false}
      onCancel={() => {}}
      confirm={{ mutate: (groups) => { confirmed.push(groups) }, error, isPending: false }}
    />
  )
}
const step = (error: Error | null = null) => render(element(error))

const flush = () => act(async () => { await Promise.resolve() })

describe('RecoveryStep', () => {
  it("shows the server's sentence when the groups do not match", () => {
    step(new Error('Those are not groups 2 and 5. Check the code you saved.'))
    fireEvent.click(screen.getByRole('button', { name: 'I saved it' }))
    expect(screen.getByRole('alert').textContent).toBe('Those are not groups 2 and 5. Check the code you saved.')
  })

  it('says the account was not made and what to do, with machine text behind Details', () => {
    step(new Error('cloud_signer_unreachable: {"status":503}'))
    fireEvent.click(screen.getByRole('button', { name: 'I saved it' }))
    expect(screen.getByText("Couldn't create the account. Check your connection, then try again.")).toBeTruthy()
    expect(screen.queryByText(/cloud_signer_unreachable/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Details of the error from creating the account' }))
    expect(screen.getByText(/cloud_signer_unreachable/)).toBeTruthy()
  })

  it('advises how to keep the code, and lets it be selected', () => {
    step()
    expect(screen.getByText('Keep it in a password manager, take a screenshot, or write it down. It is shown only once.')).toBeTruthy()
    const code = screen.getByText('AAAAA BBBBB CCCCC DDDDD EEEEE').parentElement as HTMLElement
    expect(code.className).not.toContain('select-none')
    // Copy and the context menu are not blocked any more.
    const copy = new Event('copy', { bubbles: true, cancelable: true })
    code.dispatchEvent(copy)
    expect(copy.defaultPrevented).toBe(false)
  })

  it('copies the code as given, says so, and clears the clipboard once after 2 minutes', async () => {
    const timers = useFakeTimers()
    try {
      step()
      fireEvent.click(screen.getByRole('button', { name: 'Copy code' }))
      await flush()
      expect(writes).toEqual([CODE])
      expect(screen.getByText('Copied. The clipboard is cleared in 2 minutes.')).toBeTruthy()

      timers.tick(CLIPBOARD_CLEAR_MS - 1)
      await flush()
      expect(writes).toEqual([CODE])
      timers.tick(1)
      await flush()
      expect(writes).toEqual([CODE, ''])
      timers.tick(CLIPBOARD_CLEAR_MS * 2)
      await flush()
      expect(writes).toEqual([CODE, ''])
    } finally {
      timers.restore()
    }
  })

  it('waits until the app is visible again to clear', async () => {
    const timers = useFakeTimers()
    try {
      step()
      fireEvent.click(screen.getByRole('button', { name: 'Copy code' }))
      await flush()
      visibility = 'hidden'
      timers.tick(CLIPBOARD_CLEAR_MS)
      await flush()
      expect(writes).toEqual([CODE])

      visibility = 'visible'
      document.dispatchEvent(new Event('visibilitychange'))
      await flush()
      expect(writes).toEqual([CODE, ''])
      document.dispatchEvent(new Event('visibilitychange'))
      await flush()
      expect(writes).toEqual([CODE, ''])
    } finally {
      timers.restore()
    }
  })

  it('says what to do when copying fails', async () => {
    failWrites = true
    step()
    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }))
    expect(await screen.findByText("Couldn't copy. Take a screenshot or write it down.")).toBeTruthy()
  })

  it('still clears after the step closes, and cleans up after itself', async () => {
    const timers = useFakeTimers()
    try {
      const view = step()
      fireEvent.click(screen.getByRole('button', { name: 'Copy code' }))
      await flush()
      // Confirmed within two minutes: the promise on screen still holds.
      view.unmount()
      timers.tick(CLIPBOARD_CLEAR_MS)
      await flush()
      expect(writes).toEqual([CODE, ''])
    } finally {
      timers.restore()
    }
  })

  it.each(['ios', 'android'] as const)('keeps Copy code but not Download in the native %s app', async (os) => {
    platform = { isTauri: true, os }
    step()

    expect(screen.queryByRole('button', { name: 'Download' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }))
    await screen.findByText('Copied. The clipboard is cleared in 2 minutes.')
    expect(writes).toEqual([CODE])
  })

  describe('in the desktop app', () => {
    const fetch = globalThis.fetch
    beforeEach(() => {
      platform = { isTauri: true, os: 'macos' }
      // Happy DOM cannot fetch browser-local Blob URLs.
      globalThis.fetch = (async () => new Response(CODE)) as unknown as typeof globalThis.fetch
    })
    afterEach(() => { globalThis.fetch = fetch })

    it('goes on once the file is saved, with nothing to type', async () => {
      saves = true
      step()
      fireEvent.click(screen.getByRole('button', { name: 'Save recovery code' }))
      await waitFor(() => expect(confirmed).toEqual([{ first: 'BBBBB', second: 'EEEEE' }]))
      expect(calls.map((call) => call.command)).toEqual(['save_workspace_file'])
    })

    it('stays when the Save dialog is cancelled, and says what to do', async () => {
      step()
      fireEvent.click(screen.getByRole('button', { name: 'Save recovery code' }))
      expect(await screen.findByText('No file was saved. Save it, or copy the code and type two parts back.')).toBeTruthy()
      expect(confirmed).toEqual([])
    })

    it('checks a copied code by two typed groups', async () => {
      step()
      expect(screen.queryByRole('button', { name: 'I saved it' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Copy instead' }))
      fireEvent.click(await screen.findByRole('button', { name: 'I saved it' }))
      expect(screen.getByLabelText('Type group 2')).toBeTruthy()
      expect(confirmed).toEqual([])
    })

    it('tries again without saving a second file when the account could not be created', async () => {
      saves = true
      const view = step()
      fireEvent.click(screen.getByRole('button', { name: 'Save recovery code' }))
      await waitFor(() => expect(confirmed).toHaveLength(1))
      view.rerender(element(new Error('cloud_signer_unreachable: {"status":503}')))
      expect(screen.getByRole('alert').textContent).toContain("Couldn't create the account.")
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      expect(confirmed).toHaveLength(2)
      expect(calls).toHaveLength(1)
    })
  })

  it('downloads the code on a phone browser and says where to keep it', async () => {
    platform = { isTauri: false, os: 'ios' }
    const files: { name: string; text: string }[] = []
    const blobs = new Map<string, Blob>()
    const realCreate = URL.createObjectURL
    const realRevoke = URL.revokeObjectURL
    const realClick = HTMLAnchorElement.prototype.click
    URL.createObjectURL = (blob: Blob) => {
      const url = `blob:test/${blobs.size}`
      blobs.set(url, blob)
      return url
    }
    URL.revokeObjectURL = () => {}
    const reads: Promise<void>[] = []
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      const blob = blobs.get(this.getAttribute('href') ?? '')
      if (blob) reads.push(blob.text().then((text) => { files.push({ name: this.download, text }) }))
    }
    try {
      step()
      fireEvent.click(screen.getByRole('button', { name: 'Download' }))
      expect(await screen.findByText('Downloaded. Keep the file somewhere safe, such as a password manager.')).toBeTruthy()
      await Promise.all(reads)
      expect(files).toHaveLength(1)
      expect(files[0].name).toBe('openagentd-recovery-code.txt')
      expect(files[0].text).toContain(CODE)
      expect(files[0].text).toContain('only way back in')
    } finally {
      URL.createObjectURL = realCreate
      URL.revokeObjectURL = realRevoke
      HTMLAnchorElement.prototype.click = realClick
    }
  })
})
