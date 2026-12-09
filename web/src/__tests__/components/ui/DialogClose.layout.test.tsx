/**
 * The dialog's × sits in the top-right corner, out of the flow: its tooltip
 * wrapper used to stay in flow after the content and add an empty line under
 * the buttons of every dialog.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'

import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog'

afterEach(cleanup)

describe('DialogContent close button', () => {
  it('is positioned out of the flow, tooltip wrapper included', () => {
    render(
      <Dialog open onOpenChange={() => {}}>
        <DialogContent>
          <DialogTitle>Create worktree</DialogTitle>
          <DialogFooter><button type="button">Cancel</button></DialogFooter>
        </DialogContent>
      </Dialog>,
    )
    const content = document.querySelector('[data-slot="dialog-content"]') as HTMLElement
    const close = screen.getByRole('button', { name: 'Close' })
    // The content's own child that holds the ×: absolutely placed.
    const holder = [...content.children].find((child) => child.contains(close)) as HTMLElement
    expect(holder.className).toContain('absolute')
  })
})
