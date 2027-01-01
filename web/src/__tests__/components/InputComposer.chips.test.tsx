import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, screen, within } from '@testing-library/react'
import { renderComposer } from '@/__tests__/helpers/comp-am/composer'

afterEach(cleanup)

const LONG = 'billing-export-december-2026-final-final.csv'

async function attach(...files: File[]) {
  const { user } = renderComposer({})
  await user.upload(document.querySelector('input[type="file"]') as HTMLInputElement, files)
  return user
}

describe('files attached to a message', () => {
  it('are chips inside the box, above the text', async () => {
    await attach(new File(['x'], 'notes.txt', { type: 'text/plain' }))

    const list = screen.getByRole('list', { name: 'Attached' })
    const box = screen.getByLabelText('Message input')
    expect(list.closest('[data-composer-pill]')).toBe(box.closest('[data-composer-pill]'))
    expect(list.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('wrap, so none hides past the edge', async () => {
    await attach(new File(['1'], 'a.txt'), new File(['2'], 'b.txt'), new File(['3'], 'c.txt'))

    const list = screen.getByRole('list', { name: 'Attached' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(3)
    expect(list.className.split(/\s+/)).toContain('flex-wrap')
  })

  it('keep the end of a long name, and give the whole name to a screen reader', async () => {
    await attach(new File(['x'], LONG, { type: 'text/csv' }))

    const open = screen.getByRole('button', { name: `Open ${LONG}` })
    expect(open.querySelector('[data-middle-cut]')?.lastElementChild?.textContent).toBe(LONG.slice(-12))
  })

  it('show a picture itself, small', async () => {
    await attach(new File([''], 'photo.png', { type: 'image/png' }))

    expect(screen.getByRole('button', { name: 'Open photo.png' }).querySelector('img')?.className).toContain('size-6')
  })

  it('leave one by one, each by its own name', async () => {
    const user = await attach(new File(['1'], 'keep.txt'), new File(['2'], 'drop.txt'))

    await user.click(screen.getByRole('button', { name: 'Remove drop.txt' }))

    expect(screen.queryByRole('button', { name: 'Open drop.txt' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Open keep.txt' })).toBeTruthy()
  })
})
