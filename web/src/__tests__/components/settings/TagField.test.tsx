/**
 * TagField: a list of names shown as removable chips, with a menu that adds
 * one of the names still on offer.
 */
import '@testing-library/jest-dom'

import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

import { TagField } from '@/components/settings/TagField'

afterEach(cleanup)

function renderField(values: string[], options = ['read', 'shell', 'patch']) {
  const onChange = mock((..._args: unknown[]) => {})
  render(<TagField label="Tools" values={values} options={options.map((name) => ({ name }))} addLabel="Add tool" onChange={onChange} />)
  return onChange
}

describe('TagField', () => {
  it('shows each value as a chip with a way to remove it', () => {
    renderField(['read', 'shell'])
    expect(screen.getByText('read')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove shell' })).toBeInTheDocument()
  })

  it('removes the one asked for and keeps the order of the rest', () => {
    const onChange = renderField(['read', 'shell', 'patch'])
    fireEvent.click(screen.getByRole('button', { name: 'Remove shell' }))
    expect(onChange).toHaveBeenCalledWith(['read', 'patch'])
  })

  it('offers only names not already chosen, and adds the one picked to the end', () => {
    const onChange = renderField(['read'])
    fireEvent.click(screen.getByRole('button', { name: /Add tool/ }))
    const menu = screen.getByRole('menu')
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['shell', 'patch'])
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'patch' }))
    expect(onChange).toHaveBeenCalledWith(['read', 'patch'])
  })

  it('keeps a chip for a value the list no longer offers', () => {
    renderField(['gone'])
    expect(screen.getByText('gone')).toBeInTheDocument()
  })

  it('has no add button once every name is chosen', () => {
    renderField(['read', 'shell', 'patch'])
    expect(screen.queryByRole('button', { name: /Add tool/ })).toBeNull()
  })

  it('says what is left out when nothing is chosen', () => {
    render(<TagField label="Skills" values={[]} options={[{ name: 'a' }]} addLabel="Add skill" empty="None" onChange={() => {}} />)
    expect(screen.getByText('None')).toBeInTheDocument()
  })
})
