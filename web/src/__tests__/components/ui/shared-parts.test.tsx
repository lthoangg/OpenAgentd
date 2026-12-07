import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { IconButton } from '@/components/ui/icon-button'
import { Kbd, KeyHints, MenuShortcut } from '@/components/ui/kbd'
import { LoadError } from '@/components/ui/load-error'
import { StatusDot } from '@/components/ui/status-dot'
import { useToastStore } from '@/stores/useToastStore'

afterEach(cleanup)

describe('Button pending', () => {
  it('turns off with a spinner while its action runs, so one press runs once', () => {
    const onClick = mock(() => {})
    render(<Button pending onClick={onClick}>Save</Button>)
    const button = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(button.querySelector('[data-button-spinner]')).not.toBeNull()
    fireEvent.click(button)
    expect(onClick).not.toHaveBeenCalled()
  })
})

describe('IconButton', () => {
  it('is named by its label, quiet, and marks a tool that is on', () => {
    render(<IconButton label="Match case" pressed><span>Aa</span></IconButton>)
    const button = screen.getByRole('button', { name: 'Match case' })
    expect(button.dataset.variant).toBe('quiet')
    expect(button.getAttribute('aria-pressed')).toBe('true')
  })

  it('says why it is off', () => {
    render(<IconButton label="Reload" disabled disabledReason="Nothing is open"><span>↻</span></IconButton>)
    expect(screen.getByRole('button', { name: 'Reload' }).getAttribute('aria-description')).toBe('Nothing is open')
  })
})

describe('CopyButton', () => {
  const original = navigator.clipboard
  beforeEach(() => useToastStore.setState({ toasts: [] } as never))
  afterEach(() => { Object.defineProperty(navigator, 'clipboard', { value: original, configurable: true }) })

  it('announces Copied once the text is on the clipboard', async () => {
    const writeText = mock(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render(<CopyButton label="Copy path" text="src/app.ts" size="toolbar" />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy path' })) })
    expect(writeText).toHaveBeenCalledWith('src/app.ts')
    expect(screen.getByText('Copied')).toBeTruthy()
  })

  // Copy in the file viewer once swallowed a refused clipboard without a word.
  it('says so when the clipboard refuses', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw new Error('denied') } }, configurable: true })
    render(<CopyButton label="Copy code" text="x" />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy code' })) })
    const toasts = (useToastStore.getState() as unknown as { toasts: { title: string }[] }).toasts
    expect(toasts.map((toast) => toast.title)).toEqual(["Couldn't copy"])
  })
})

describe('LoadError', () => {
  it('announces the words and keeps Retry busy while it runs', () => {
    const onRetry = mock(() => {})
    const { rerender } = render(<LoadError message="Couldn't load the diff." onRetry={onRetry} />)
    expect(screen.getByRole('alert').textContent).toBe("Couldn't load the diff.")
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    rerender(<LoadError message="Couldn't load the diff." onRetry={onRetry} retrying />)
    expect((screen.getByRole('button', { name: 'Retry' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('StatusDot', () => {
  it('uses the shared words for whether a computer answers', () => {
    render(<><StatusDot state="connected" showLabel /><StatusDot state="connecting" showLabel /><StatusDot state="unreachable" /></>)
    expect(screen.getByText('Connected')).toBeTruthy()
    expect(screen.getByText('Connecting…')).toBeTruthy()
    expect(screen.getByText("Can't reach").className).toBe('sr-only')
  })
})

describe('keys', () => {
  it('draws keycaps one way and hides menu keys from assistive tech', () => {
    render(<><Kbd>⌘K</Kbd><KeyHints hints={[{ keys: ['↵'], label: 'run' }]} /><MenuShortcut>F2</MenuShortcut></>)
    expect(screen.getByText('⌘K').tagName).toBe('KBD')
    expect(screen.getByText('F2').getAttribute('aria-hidden')).toBe('true')
    expect(screen.getByText('run').closest('[aria-hidden="true"]')).not.toBeNull()
  })
})
