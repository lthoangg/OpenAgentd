import { expect, it } from 'bun:test'
import { render, screen } from '@testing-library/react'
import { MarkdownBlock } from '@/utils/markdown'

it('renders numbered labels on the same line as their marks', () => {
  render(<MarkdownBlock content={'- [X] 1. sdasf\n- [ ] 2. asdfasdf'} />)

  // A mark with a name: the browser's own box, switched off, reads out nothing.
  const checked = screen.getByRole('img', { name: 'Done' })
  const unchecked = screen.getByRole('img', { name: 'Not done' })
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(checked.closest('li')?.textContent?.trim()).toBe('1. sdasf')
  expect(unchecked.closest('li')?.textContent?.trim()).toBe('2. asdfasdf')
  expect(document.querySelector('li > ol')).toBeNull()
})

it('keeps literal numbering and inline formatting in a loose checklist', () => {
  render(<MarkdownBlock content={'- [x] 03) **Done**\n\n- [ ] 04) `next`'} />)

  const [checked, unchecked] = screen.getAllByRole('img')
  expect(checked.parentElement?.textContent?.trim()).toBe('03) Done')
  expect(checked.parentElement?.querySelector('strong')?.textContent).toBe('Done')
  expect(unchecked.parentElement?.textContent?.trim()).toBe('04) next')
  expect(unchecked.parentElement?.querySelector('code')?.textContent).toBe('next')
})

it('preserves a real nested ordered list below a numbered task', () => {
  render(<MarkdownBlock content={'- [ ] 1. Parent\n  1. Child\n  2. Sibling'} />)

  const task = screen.getByRole('img').closest('li')
  expect(task?.firstChild).toBe(screen.getByRole('img'))
  const sublist = task?.querySelector('ol')
  expect(Array.from(sublist?.children ?? [], (item) => item.textContent)).toEqual(['Child', 'Sibling'])
})
