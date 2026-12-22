import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

import { FilePreviewContent } from '@/components/FileViewerPanel'

const originalFetch = globalThis.fetch
afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})

async function openTable(name: string, content: string, findRequest = 0) {
  globalThis.fetch = mock(async () => new Response(content)) as unknown as typeof fetch
  const file = { path: `data/${name}`, name, size: content.length, mtime: 1, mime: 'text/csv' }
  render(<FilePreviewContent workspace="/w" file={file} view="rendered" findRequest={findRequest} />)
  return waitFor(() => screen.getByRole('table', { name }))
}
const texts = (els: HTMLElement[]) => els.map((el) => el.textContent)

describe('a delimited file, rendered', () => {
  it('shows the first row as the header and the rest as rows, numbers to the right', async () => {
    const table = await openTable('orders.csv', 'item,price\n"Pen, blue",1.50\nInk,12\n')
    expect(texts(within(table).getAllByRole('columnheader'))).toEqual(['item', 'price'])
    expect(texts(within(table).getAllByRole('cell'))).toEqual(['Pen, blue', '1.50', 'Ink', '12'])
    expect(within(table).getByText('12').className).toContain('text-right')
    expect(within(table).getByText('Ink').className).not.toContain('text-right')
  })

  it('fills short rows with empty cells and keeps cells past the header', async () => {
    const table = await openTable('ragged.tsv', 'a\tb\n1\n1\t2\t3\n')
    expect(texts(within(table).getAllByRole('columnheader'))).toEqual(['a', 'b', ''])
    expect(texts(within(table).getAllByRole('cell'))).toEqual(['1', '', '', '1', '2', '3'])
  })

  it('draws 100 columns at most and says so', async () => {
    const table = await openTable('wide.csv', Array.from({ length: 120 }, (_, i) => `c${i}`).join(','))
    expect(within(table).getAllByRole('columnheader')).toHaveLength(100)
    expect(screen.getByText('Showing the first 100 of 120 columns. Source has them all.')).toBeTruthy()
  })

  it('finds text in cells, never across two of them', async () => {
    await openTable('find.csv', 'a,b\nxy,yx\nz,xy\n', 1)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find in file' }), { target: { value: 'xy' } })
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('1 of 2'))
  })

  it('says when the file has no rows', async () => {
    globalThis.fetch = mock(async () => new Response('')) as unknown as typeof fetch
    render(<FilePreviewContent workspace="/w" file={{ path: 'e.csv', name: 'e.csv', size: 0, mtime: 1, mime: 'text/csv' }} view="rendered" />)
    expect(await screen.findByText('This file has no rows')).toBeTruthy()
  })
})
