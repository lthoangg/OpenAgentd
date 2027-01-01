/**
 * The Canvas button: one button in the stage's corner that shows and hides
 * the canvas, with the number of uncommitted files while it is hidden.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import '@testing-library/jest-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { hoverForTooltip } from '@/__tests__/helpers/tooltip'
import { CanvasButton } from '@/components/AgentChatView/CanvasButton'
import { setCanvasCloseGuard } from '@/components/WorkspacePanel/canvas-close-guard'
import { queryKeys } from '@/queries/keys'

afterEach(cleanup)

const WORKSPACE = '/w/app'

function renderButton({ open = false, changed = 0, onToggle = () => {} }: { open?: boolean; changed?: number; onToggle?: () => void } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(queryKeys.coding.status(WORKSPACE), { is_git_repo: true, branch: 'main' })
  client.setQueryData(queryKeys.coding.changes(WORKSPACE), { workspace: WORKSPACE, is_git_repo: true, files: [], total: changed, truncated: false })
  const ui = (shown: boolean) => (
    <QueryClientProvider client={client}><CanvasButton open={shown} onToggle={onToggle} workspace={WORKSPACE} isChat={false} /></QueryClientProvider>
  )
  const view = render(ui(open))
  return { ...view, setOpen: (shown: boolean) => view.rerender(ui(shown)) }
}

const button = () => screen.getByRole('button', { name: 'Canvas' })

describe('CanvasButton', () => {
  it('is the same button in the same place whether the canvas shows or not', () => {
    const { setOpen, container } = renderButton()
    const before = button()
    const place = container.querySelector('[data-canvas-button]')!.className
    expect(before).toHaveAttribute('aria-pressed', 'false')
    setOpen(true)
    expect(button()).toBe(before)
    expect(before).toHaveAttribute('aria-pressed', 'true')
    expect(container.querySelector('[data-canvas-button]')!.className).toBe(place)
  })

  it('says what a click does, with its key', async () => {
    const user = userEvent.setup()
    const { setOpen } = renderButton()
    expect((await hoverForTooltip(() => user.hover(button()))).textContent).toMatch(/^Show canvas \((⌘D|Ctrl\+D)\)$/)
    setOpen(true)
    expect(screen.getByRole('tooltip').textContent).toMatch(/^Hide canvas \((⌘D|Ctrl\+D)\)$/)
  })

  it('counts the uncommitted files before the icon while the canvas is hidden', () => {
    const { container, setOpen } = renderButton({ changed: 14 })
    const count = container.querySelector('[data-canvas-change-count]')!
    expect(count).toHaveTextContent('14')
    expect(count.nextElementSibling?.tagName.toLowerCase()).toBe('svg')
    expect(button()).toHaveAttribute('aria-description', '14 changed files')
    setOpen(true)
    expect(container.querySelector('[data-canvas-change-count]')).toBeNull()
    expect(button()).not.toHaveAttribute('aria-description')
  })

  it('says 99+ past 99, and nothing with nothing changed', () => {
    expect(renderButton({ changed: 250 }).container.querySelector('[data-canvas-change-count]')).toHaveTextContent('99+')
    cleanup()
    expect(renderButton({ changed: 0 }).container.querySelector('[data-canvas-change-count]')).toBeNull()
  })

  it('asks before it hides a canvas that holds unsaved input', async () => {
    const onToggle = mock(() => {})
    const ask = mock(() => {})
    const remove = setCanvasCloseGuard({ dirty: () => true, ask })
    renderButton({ open: true, onToggle })
    await userEvent.setup().click(button())
    expect(ask).toHaveBeenCalledTimes(1)
    expect(onToggle).not.toHaveBeenCalled()
    remove()
    await userEvent.setup().click(button())
    expect(onToggle).toHaveBeenCalledTimes(1)
  })
})
