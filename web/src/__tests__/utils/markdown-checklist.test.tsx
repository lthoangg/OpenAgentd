import { expect, it } from 'bun:test'
import { render, screen } from '@testing-library/react'
import { MarkdownBlock } from '@/utils/markdown'

it('renders numbered labels on the same line as their checkboxes', () => {
  render(<MarkdownBlock content={'- [X] 1. sdasf\n- [ ] 2. asdfasdf'} />)

  const [checked, unchecked] = screen.getAllByRole<HTMLInputElement>('checkbox')
  expect(checked.checked).toBe(true)
  expect(unchecked.checked).toBe(false)
  expect(checked.closest('li')?.textContent?.trim()).toBe('1. sdasf')
  expect(unchecked.closest('li')?.textContent?.trim()).toBe('2. asdfasdf')
  expect(document.querySelector('li > ol')).toBeNull()
})

it('keeps literal numbering and inline formatting in a loose checklist', () => {
  render(<MarkdownBlock content={'- [x] 03) **Done**\n\n- [ ] 04) `next`'} />)

  const [checked, unchecked] = screen.getAllByRole('checkbox')
  expect(checked.parentElement?.textContent?.trim()).toBe('03) Done')
  expect(checked.parentElement?.querySelector('strong')?.textContent).toBe('Done')
  expect(unchecked.parentElement?.textContent?.trim()).toBe('04) next')
  expect(unchecked.parentElement?.querySelector('code')?.textContent).toBe('next')
})

it('preserves a real nested ordered list below a numbered task', () => {
  render(<MarkdownBlock content={'- [ ] 1. Parent\n  1. Child\n  2. Sibling'} />)

  const task = screen.getByRole('checkbox').closest('li')
  expect(task?.firstChild).toBe(screen.getByRole('checkbox'))
  const sublist = task?.querySelector('ol')
  expect(Array.from(sublist?.children ?? [], (item) => item.textContent)).toEqual(['Child', 'Sibling'])
})
