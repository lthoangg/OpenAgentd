/**
 * No menu floats on a phone (design/phone.md): a Dropdown and a named
 * Popover open as bottom sheets, and the model field lists its matches in
 * the page under it. A wide screen keeps the floating panels.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fakeMatchMedia } from '@/__tests__/helpers/comp-nz/module-stubs'
import { Dropdown, DropdownItem } from '@/components/ui/menu/dropdown'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ModelCombobox } from '@/components/settings/ModelCombobox'

const originalMatchMedia = window.matchMedia

function stubPhone(matches: boolean) {
  window.matchMedia = fakeMatchMedia((query) => query.includes('max-width') || query.includes('pointer: coarse') || query.includes('hover: none') ? matches : false)
}

afterEach(() => {
  cleanup()
  window.matchMedia = originalMatchMedia
})

const sheetNamed = (name: string) => document.querySelector(`[data-bottom-sheet][aria-label="${name}"]`)

describe('Dropdown on a phone', () => {
  it('opens its choices in a titled sheet, and a pick sets the value and closes it', async () => {
    stubPhone(true)
    const picked: string[] = []
    render(
      <Dropdown title="When?" value="daily" onValueChange={(v) => { picked.push(v) }} trigger="When?">
        <DropdownItem value="daily">Every day</DropdownItem>
        <DropdownItem value="weekly">Every week</DropdownItem>
      </Dropdown>,
    )
    fireEvent.click(screen.getByRole('button', { name: /Every day/ }))
    const sheet = await screen.findByRole('dialog', { name: 'When?' })
    expect(document.querySelector('[data-slot="dropdown-panel"]')).toBeNull()
    fireEvent.click(within(sheet).getByRole('option', { name: 'Every week' }))
    expect(picked).toEqual(['weekly'])
    expect(screen.getByRole('button', { name: /Every day/ }).getAttribute('aria-expanded')).toBe('false')
  })

  it('keeps the floating panel on a wide screen', () => {
    stubPhone(false)
    render(
      <Dropdown aria-label="Unit" trigger="Unit">
        <DropdownItem onSelect={() => {}}>Minutes</DropdownItem>
      </Dropdown>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Unit' }))
    expect(document.querySelector('[data-slot="dropdown-panel"]')).not.toBeNull()
    expect(sheetNamed('Unit')).toBeNull()
  })
})

describe('Popover on a phone', () => {
  const tree = (
    <Popover>
      <PopoverTrigger>Context</PopoverTrigger>
      <PopoverContent sheet="Context"><p>42% used</p></PopoverContent>
    </Popover>
  )

  it('opens a named popover as a sheet with its title', async () => {
    stubPhone(true)
    render(tree)
    fireEvent.click(screen.getByRole('button', { name: 'Context' }))
    const sheet = await screen.findByRole('dialog', { name: 'Context' })
    expect(within(sheet).getByText('42% used')).toBeTruthy()
    // A tap inside the sheet is not a tap outside the popover.
    fireEvent.mouseDown(within(sheet).getByText('42% used'))
    expect(screen.getByRole('dialog', { name: 'Context' })).toBeTruthy()
  })

  it('floats beside its trigger on a wide screen', () => {
    stubPhone(false)
    render(tree)
    fireEvent.click(screen.getByRole('button', { name: 'Context' }))
    expect(document.querySelector('[data-slot="popover-content"]')?.className).toContain('fixed')
    expect(sheetNamed('Context')).toBeNull()
  })
})

describe('ModelCombobox on a phone', () => {
  const options = [
    { id: 'openai:gpt-4o', provider: 'openai', model: 'gpt-4o', vision: true },
    { id: 'openai:o3-mini', provider: 'openai', model: 'o3-mini', vision: false },
  ]
  const renderBox = () => render(
    <QueryClientProvider client={new QueryClient()}>
      <ModelCombobox value="" onChange={() => {}} options={options} ariaLabel="Model for titles" />
    </QueryClientProvider>,
  )

  it('lists the matches in the page under the field, not floating over it', () => {
    stubPhone(true)
    const { container } = renderBox()
    fireEvent.click(screen.getByRole('combobox', { name: 'Model for titles' }))
    const list = screen.getByRole('listbox')
    expect(container.contains(list)).toBe(true)
    expect(list.style.position).toBe('')
  })
})
