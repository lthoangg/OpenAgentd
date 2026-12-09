import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'

let health: { isError: boolean; isSuccess: boolean } = { isError: false, isSuccess: true }
mock.module('@/queries/useHealthQuery', () => ({
  useHealthQuery: () => health,
  useBackendStatusQuery: () => ({ data: null, isSuccess: true }),
}))
mock.module('@/hooks/use-computer-name', () => ({
  useComputerName: () => ({ name: 'Studio Mac', where: 'This computer', builtIn: false }),
}))
mock.module('@/components/LazyAppBackendDialog', () => ({ AppBackendDialog: () => null }))

const { SidebarFoot } = await import('@/components/Sidebar/SidebarFoot')

afterEach(cleanup)

describe('SidebarFoot', () => {
  // The foot, the drawer, the server row and the dot each had their own words.
  it('says whether the computer answers in the shared words', () => {
    health = { isError: true, isSuccess: false }
    render(<SidebarFoot />)
    expect(screen.getByRole('button', { name: "Studio Mac, Can't reach. Change computer" })).toBeTruthy()
    cleanup()
    health = { isError: false, isSuccess: false }
    render(<SidebarFoot />)
    expect(screen.getByRole('button', { name: 'Studio Mac, Connecting. Change computer' })).toBeTruthy()
  })

  // The row is one line: Connected is the dot alone, so a long name keeps its room.
  it('shows a word beside the name only when it is news', () => {
    health = { isError: false, isSuccess: true }
    render(<SidebarFoot />)
    // One copy: the dot's screen-reader word, nothing beside the name.
    expect(screen.getAllByText('Connected')).toHaveLength(1)
    cleanup()
    health = { isError: true, isSuccess: false }
    render(<SidebarFoot />)
    expect(screen.getAllByText("Can't reach")).toHaveLength(2)
  })

  it('adds the palette and Usage in the drawer only', () => {
    health = { isError: false, isSuccess: true }
    render(<SidebarFoot layout="drawer" onOpenPalette={() => {}} />)
    expect(screen.getByRole('button', { name: 'Command palette' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Usage' })).toBeTruthy()
    cleanup()
    render(<SidebarFoot />)
    expect(screen.queryByRole('button', { name: 'Usage' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Settings' })).toBeTruthy()
  })
})
