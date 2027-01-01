import { afterEach, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))
mock.module('@tauri-apps/api/core', () => ({
  invoke: async (_command: string, args?: { version?: string }) => {
    if (args?.version === '0.0.0') throw new Error('offline')
    return {
      version: args?.version,
      url: `https://github.com/openagentd/openagentd/releases/tag/v${args?.version}`,
      body: `# Release ${args?.version}`,
    }
  },
}))
const openExternalUrlMock = mock(async (_url: unknown) => {})
mock.module('@/lib/open-external', () => ({ openExternalUrl: openExternalUrlMock }))
mock.module('@/utils/markdown', () => ({
  MarkdownBlock: ({ content }: { content: string }) => <div>{content}</div>,
}))

import { ReleaseNotesButton } from '@/components/task-cards/ReleaseNotesButton'
import { TaskCards } from '@/components/task-cards/TaskCards'
import { useModalFocus } from '@/hooks/useModalFocus'
import { prefetchSurfaces } from '@/lib/lazy-surface'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useTaskCardStore } from '@/stores/useTaskCardStore'

beforeAll(async () => { await prefetchSurfaces() })
beforeEach(() => openExternalUrlMock.mockClear())
afterEach(() => {
  cleanup()
  useTaskCardStore.setState({ notes: null, page: null, slot: null })
  useSettingsStore.setState({ open: false })
})

const card = () => screen.findByRole('region', { name: /what's new in/i })
const show = (version: string, fallbackNotes?: string) => render(<><ReleaseNotesButton version={version} fallbackNotes={fallbackNotes} /><TaskCards /></>)

describe('ReleaseNotesButton', () => {
  it('opens the notes beside the page: no dialog, no scrim, the page still answers', async () => {
    const pressed = mock(() => {})
    render(<><button type="button" onClick={pressed}>Send</button><ReleaseNotesButton version="1.71.0" /><TaskCards /></>)
    await userEvent.click(screen.getByRole('button', { name: /see release notes/i }))
    expect(await card()).toHaveAttribute('data-swipe-ignore')
    expect(screen.queryByRole('dialog')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(pressed).toHaveBeenCalledTimes(1)
    expect(await card()).toBeInTheDocument()
  })

  it('takes the focus, and Escape closes it, only it, and gives the focus back', async () => {
    let outside = 0
    const count = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) outside += 1 }
    window.addEventListener('keydown', count)
    show('1.71.0')
    const trigger = screen.getByRole('button', { name: /see release notes/i })
    await userEvent.click(trigger)
    expect(await card()).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    window.removeEventListener('keydown', count)
    await waitFor(() => expect(screen.queryByRole('region')).toBeNull())
    expect(trigger).toHaveFocus()
    expect(outside).toBe(0)
  })

  it('is part of the Tab round of a modal it was opened from', async () => {
    const Settings = () => {
      useModalFocus(true)
      return <div role="dialog" data-modal-focus="true"><button type="button">First</button><ReleaseNotesButton version="1.71.0" /></div>
    }
    const rects = HTMLElement.prototype.getClientRects
    HTMLElement.prototype.getClientRects = () => [{}] as unknown as DOMRectList
    try {
      render(<><button type="button">Page behind</button><TaskCards /><Settings /></>)
      await userEvent.click(screen.getByRole('button', { name: /see release notes/i }))
      await screen.findByRole('link', { name: /view in github/i })
      const close = screen.getByRole('button', { name: 'Close' })
      close.focus()
      await userEvent.tab()
      expect(screen.getByRole('button', { name: 'First' })).toHaveFocus()
      await userEvent.tab({ shift: true })
      expect(close).toHaveFocus()
      screen.getByRole('button', { name: /see release notes/i }).focus()
      await userEvent.tab()
      expect(screen.getByRole('link', { name: /view in github/i })).toHaveFocus()
      await userEvent.tab({ shift: true })
      expect(screen.getByRole('button', { name: /see release notes/i })).toHaveFocus()
    } finally {
      HTMLElement.prototype.getClientRects = rects
    }
  })

  it('asked for in Settings, opens in that page and goes back to it', async () => {
    useSettingsStore.setState({ open: true, section: 'about' })
    const Slot = () => <div data-testid="page" ref={useTaskCardStore.getState().setSlot} />
    render(<><Slot /><ReleaseNotesButton version="1.71.0" /><TaskCards /></>)
    await userEvent.click(screen.getByRole('button', { name: /see release notes/i }))
    const page = within(screen.getByTestId('page'))
    expect(await page.findByRole('heading', { level: 1, name: "What's new in 1.71.0" })).toBeInTheDocument()
    await userEvent.click(page.getByRole('button', { name: 'Back to About' }))
    await waitFor(() => expect(screen.queryByRole('region')).toBeNull())

    // Another page is not its place: it closes rather than cover that page.
    await userEvent.click(screen.getByRole('button', { name: /see release notes/i }))
    act(() => useTaskCardStore.getState().pageShown('appearance'))
    await waitFor(() => expect(screen.queryByRole('region')).toBeNull())
  })

  it('opens the GitHub release page via openExternalUrl', async () => {
    show('1.71.0')

    await userEvent.click(screen.getByRole('button', { name: /see release notes/i }))
    await userEvent.click(await screen.findByRole('link', { name: /view in github/i }))

    expect(openExternalUrlMock).toHaveBeenCalledWith('https://github.com/openagentd/openagentd/releases/tag/v1.71.0')
  })

  it('says it couldn\'t load the notes, in the one spelling failures use', async () => {
    show('0.0.0')

    await userEvent.click(screen.getByRole('button', { name: /see release notes/i }))

    // One failed-load strip with Retry; the raw reason is not printed into the notes.
    expect((await screen.findByRole('alert')).textContent).toBe("Couldn't load the release notes from GitHub.")
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(screen.queryByText(/offline/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Could not/)).not.toBeInTheDocument()
  })

  it('shows the notes on a second open, and keeps them while it asks again', async () => {
    show('1.72.0', 'Fallback')
    const trigger = screen.getByRole('button', { name: /see release notes/i })
    await userEvent.click(trigger)
    expect(await screen.findByText('# Release 1.72.0')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))

    await userEvent.click(trigger)
    await card()
    // Never the fallback over notes already read.
    expect(screen.getByText('# Release 1.72.0')).toBeInTheDocument()
    expect(screen.queryByText('Fallback')).not.toBeInTheDocument()
  })
})
