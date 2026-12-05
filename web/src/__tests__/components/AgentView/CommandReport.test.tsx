/**
 * A background command's end report in the transcript: the command, how it
 * ended, how long it ran, and the end of its output. It starts closed: only
 * its header shows until the user opens it.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import type { ContentBlock } from '@/api/types'
import { AgentView } from '@/components/AgentView'
import type { FileRefOpener } from '@/components/FileRefLink'
import { useAgentStore } from '@/stores/useAgentStore'
import { useCommandTabStore } from '@/stores/useCommandTabStore'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

afterEach(cleanup)

const exit = (over: Record<string, unknown> = {}) => ({
  number: 3, command: 'make verify-v3', description: '', end: 'exited', succeeded: false, exit_code: 101, signal: null, ran_seconds: 372, lines: 1203, shown_lines: 2, log_path: '/a/commands/3.log', ...over,
})
const report = (over: Record<string, unknown> = {}, output = 'test a ... FAILED\n1 failed'): ContentBlock => ({
  id: 'r1',
  type: 'user',
  content: `[Background command 3 failed: exit code 101 after 6m 12s]\nmake verify-v3\nLast 2 of 1,203 lines (full output: /a/commands/3.log):\n${output}`,
  extra: { from_agent: 'shell', command_exit: exit(over) },
})

function renderReport(block: ContentBlock, fileRefOpener?: FileRefOpener) {
  render(<AgentView blocks={[{ id: 'u1', type: 'user', content: 'Run the check.' }, { id: 'a1', type: 'text', content: 'Started.' }, block]} currentBlocks={[]} isWorking={false} fileRefOpener={fileRefOpener} />)
  return document.querySelector('[data-command-report]') as HTMLElement
}

/** Renders the report and opens it, as a user does to read the output. */
function renderOpenReport(block: ContentBlock) {
  const el = renderReport(block)
  fireEvent.click(screen.getByRole('button', { name: 'Expand output of command 3' }))
  return el
}

describe('a background command report', () => {
  it('starts closed: the header shows, the output does not until the header is clicked', () => {
    const el = renderReport(report())
    expect(el.querySelector('[data-command-report-head]')?.textContent).toBe('Commandmake verify-v3exit 101· 6m 12s')
    expect(el.querySelector('pre')).toBeNull()
    expect(el.textContent).not.toContain('Last 2 of 1,203 lines')
    const toggle = screen.getByRole('button', { name: 'Expand output of command 3' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(toggle)
    expect(el.querySelector('pre')?.textContent).toBe('test a ... FAILED\n1 failed')
    const close = screen.getByRole('button', { name: 'Collapse output of command 3' })
    expect(close.getAttribute('aria-expanded')).toBe('true')
  })

  it('names the command, its exit code and how long it ran, then the end of its output', () => {
    const el = renderOpenReport(report())
    expect(el.querySelector('[data-command-report-head]')?.textContent).toBe('Commandmake verify-v3exit 101· 6m 12s')
    expect(screen.getByText('exit 101').className).toContain('text-(--color-error)')
    expect(el.querySelector('pre')?.textContent).toBe('test a ... FAILED\n1 failed')
    expect(el.textContent).toContain('Last 2 of 1,203 lines')
    // What the agent reads first is not repeated to the person.
    expect(el.textContent).not.toContain('[Background command 3')
    expect(screen.queryByText('Report from')).toBeNull()
  })

  it('shows a passing command in the success tone, by its description when it has one', () => {
    const el = renderOpenReport(report({ succeeded: true, exit_code: 0, description: 'Run the backend check', lines: 2 }))
    expect(el.querySelector('[data-command-report-head]')?.textContent).toBe('CommandRun the backend checkexit 0· 6m 12s')
    expect(screen.getByText('exit 0').className).toContain('text-(--accent-green-text)')
    // Everything it printed is shown: no "last N of M" caption.
    expect(el.textContent).not.toContain('Last 2 of')
  })

  it('says so when the command printed nothing', () => {
    const block = report({ lines: 0, shown_lines: 0 }, '')
    block.content = '[Background command 3 failed: exit code 101 after 6m 12s]\nmake verify-v3\nNo output.'
    const el = renderOpenReport(block)
    expect(el.querySelector('pre')).toBeNull()
    expect(el.textContent).toContain('No output')
  })

  it('shows a check-in as a command that still runs, with its output so far', () => {
    const block: ContentBlock = {
      id: 'r2',
      type: 'user',
      content: '[Background command 3 is still running after 30m, with no result yet. …]\nmake build\nLast 2 of 9 lines so far (full output: /a/commands/3.log):\nstep 8\nstep 9',
      extra: { from_agent: 'shell', command_running: { number: 3, command: 'make build', description: '', ran_seconds: 1800, lines: 9, shown_lines: 2, log_path: '/a/commands/3.log' } },
    }
    const el = renderReport(block)
    // A check-in starts closed too.
    expect(el.querySelector('pre')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Expand output of command 3' }))
    expect(el.querySelector('[data-command-report-head]')?.textContent).toBe('Commandmake buildstill running· 30m')
    expect(screen.getByText('still running').className).toContain('text-(--color-text-muted)')
    expect(el.querySelector('pre')?.textContent).toBe('step 8\nstep 9')
    expect(el.textContent).toContain('Last 2 of 9 lines so far')
    expect(el.textContent).not.toContain('[Background command 3')
  })

  it('opens the full output of its command in the dock of a workspace session, while the report is closed', () => {
    useAgentStore.setState({ sessionId: 'sess-1' })
    useCommandTabStore.setState({ request: null })
    renderReport(report({ description: 'Run the backend check' }), { workspace: '/w', canOpen: () => true, open: () => {} })
    fireEvent.click(screen.getByRole('button', { name: 'Open full output of command 3' }))
    expect(useCommandTabStore.getState().request).toEqual({ sessionId: 'sess-1', number: 3, title: 'Run the backend check', key: 1 })
    // Opening the dock does not open the report.
    expect(screen.getByRole('button', { name: 'Expand output of command 3' }).getAttribute('aria-expanded')).toBe('false')
  })

  it('copies the output while the report is closed', async () => {
    const writeText = mock(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, writable: true, configurable: true })
    renderReport(report())
    fireEvent.click(screen.getByRole('button', { name: 'Copy output' }))
    expect(writeText).toHaveBeenCalledWith('test a ... FAILED\n1 failed')
  })

  it('offers nothing to open where there is no workspace dock', () => {
    useAgentStore.setState({ sessionId: 'sess-1' })
    renderReport(report())
    expect(screen.queryByRole('button', { name: /^Open full output/ })).toBeNull()
  })
})
