/**
 * A confirm the caller holds off until something is ticked ("I have my
 * recovery code"), and a confirm whose action fails: the dialog stays open
 * so the person can read the page's error and try again.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { ConfirmDialog } from '@/components/ui/confirm-dialog'

afterEach(cleanup)

describe('ConfirmDialog gate', () => {
  it('keeps the confirm off while the caller says so', () => {
    const onConfirm = mock(() => {})
    render(
      <ConfirmDialog open onOpenChange={() => {}} title="Sign out?" confirmLabel="Sign out anyway" confirmDisabled onConfirm={onConfirm} />,
    )
    const button = screen.getByRole('button', { name: 'Sign out anyway' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    fireEvent.click(button)
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('stays open and ready again when the action fails', async () => {
    const onOpenChange = mock(() => {})
    render(
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        title="Sign out?"
        confirmLabel="Sign out"
        onConfirm={() => Promise.reject(new Error('offline'))}
      />,
    )
    const button = screen.getByRole('button', { name: 'Sign out' }) as HTMLButtonElement
    fireEvent.click(button)
    await waitFor(() => expect(button.disabled).toBe(false))
    expect(onOpenChange).not.toHaveBeenCalled()
  })
})
