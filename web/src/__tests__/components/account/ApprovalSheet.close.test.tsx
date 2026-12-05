/**
 * Closing the approval sheet never leaves the approval open on the server:
 * a close while the confirm is in flight waits for it, and a confirm that
 * fails can still be rejected by closing.
 */
import { StrictMode } from 'react'
import { afterEach, describe, expect, it } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import { ApprovalSheet, type ApprovalActions } from '@/components/account/ApprovalSheet'

afterEach(cleanup)

type Options<D = unknown> = { onSuccess?: (data: D) => void; onError?: (error: Error) => void }
type View = { code: string; server: boolean; client: boolean }

function setup(data: View | null = { code: '123456', server: true, client: false }) {
  const log = { begin: 0, confirm: 0, reject: 0, closed: 0 }
  const settle: { begin?: Options<View>; confirm?: Options; reject?: Options } = {}
  let pending = { confirm: false, reject: false }
  const idle = { error: null, isPending: false }
  const actions = (): ApprovalActions => ({
    // The code arrives from the request's own completion, as the real mutation reports it.
    begin: { ...idle, mutate: (_v, o) => { log.begin += 1; settle.begin = o; if (data) o?.onSuccess?.(data) } },
    confirm: { ...idle, isPending: pending.confirm, mutate: (_v, o) => { log.confirm += 1; settle.confirm = o } },
    reject: { ...idle, isPending: pending.reject, mutate: (_v, o) => { log.reject += 1; settle.reject = o } },
  })
  const ui = (strict = false) => {
    const sheet = <ApprovalSheet enrollmentId="e1" label="Linux" actions={actions()} onClose={() => { log.closed += 1 }} />
    return strict ? <StrictMode>{sheet}</StrictMode> : sheet
  }
  return { log, settle, ui, pending: (p: Partial<typeof pending>) => { pending = { ...pending, ...p } } }
}

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

describe('ApprovalSheet close', () => {
  it('enables Add in the render where the code arrives, with no effect in between', () => {
    const t = setup(null)
    render(t.ui())
    expect((screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true)
    act(() => t.settle.begin?.onSuccess?.({ code: '123456', server: true, client: false }))
    expect(screen.getByText('123 456')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('starts one approval even when strict mode runs the effect twice', () => {
    const t = setup()
    render(t.ui(true))
    expect(t.log.begin).toBe(1)
  })

  it('waits for a confirm in flight: Close neither closes the sheet nor rejects', () => {
    const t = setup()
    render(t.ui())
    press('Add')
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    press('Close')
    expect(t.log.closed).toBe(0)
    expect(t.log.reject).toBe(0)
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('a confirm that failed can be rejected by closing, once', () => {
    const t = setup()
    render(t.ui())
    press('Add')
    act(() => t.settle.confirm?.onError?.(new Error('Face ID was cancelled')))

    press('Close')
    press('Close')
    expect(t.log.reject).toBe(1)
    expect(t.log.closed).toBe(1)
  })

  it('closing a sheet whose code is on screen rejects the request', () => {
    const t = setup()
    render(t.ui())
    press('Close')
    expect(t.log.reject).toBe(1)
    expect(t.log.closed).toBe(1)
  })

  it('closing after the device was added rejects nothing', () => {
    const t = setup()
    render(t.ui())
    press('Add')
    act(() => t.settle.confirm?.onSuccess?.(undefined))
    expect(t.log.closed).toBe(1)
    press('Close')
    expect(t.log.reject).toBe(0)
  })

  it('"Don\'t match" ends on the not-added notice, and Done closes without a second reject', () => {
    const t = setup()
    render(t.ui())
    press("Don't match")
    act(() => t.settle.reject?.onSuccess?.(undefined))
    expect(screen.getByRole('status').textContent).toContain('Not added')
    press('Done')
    expect(t.log.reject).toBe(1)
    expect(t.log.closed).toBe(1)
  })

  it('a reject in flight holds Close too', () => {
    const t = setup()
    render(t.ui())
    press("Don't match")
    press('Close')
    expect(t.log.closed).toBe(0)
    expect(t.log.reject).toBe(1)
  })
})
