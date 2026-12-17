/**
 * A background shell call's row opens its command's output in the dock,
 * where the transcript can open it, and looks busy while the command runs.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { ToolCall } from '@/components/ToolCall'
import { OpenCommandContext, RunningCommandsContext } from '@/components/AgentView/open-command-context'

afterEach(cleanup)

const STARTED = '[Started in the background: command 3]\nOutput: /data/sessions/s1/commands/3.log\nIts result arrives as a message when it exits.'

describe('ToolCall — background command output', () => {
  it('opens the started command by its number from the row itself', () => {
    const opened: [number, string][] = []
    const args = JSON.stringify({ command: 'make verify-backend', background: true, wait: true })
    render(
      <OpenCommandContext.Provider value={(number, title) => opened.push([number, title])}>
        <ToolCall name="shell" args={args} done result={STARTED} />
      </OpenCommandContext.Provider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open output of command 3' }))
    expect(opened.length).toBe(1)
    expect(opened[0][0]).toBe(3)
    expect(opened[0][1]).toContain('make verify-backend')
    // No separate chip: the row is the only control.
    expect(screen.queryByText('Open output')).toBeNull()
  })

  it('looks busy, with a clock, while the command runs, and settles once it ends', () => {
    const args = JSON.stringify({ command: 'make verify-backend', background: true })
    const row = (running: Map<number, number | null>) => (
      <RunningCommandsContext.Provider value={running}>
        <ToolCall name="shell" args={args} done result={STARTED} durationMs={40} />
      </RunningCommandsContext.Provider>
    )
    const { container, rerender } = render(row(new Map([[3, Date.now() - 65_000]])))
    expect(container.querySelector('[data-tool-running]')).not.toBeNull()
    expect(container.textContent).toContain('1m')
    rerender(row(new Map()))
    expect(container.querySelector('[data-tool-running]')).toBeNull()
  })

  it('offers nothing for a call that ran in the foreground, or without a dock', () => {
    const args = JSON.stringify({ command: 'ls' })
    render(
      <OpenCommandContext.Provider value={() => {}}>
        <ToolCall name="shell" args={args} done result={'[Succeeded]\na'} />
      </OpenCommandContext.Provider>,
    )
    expect(screen.queryByRole('button', { name: /^Open output/ })).toBeNull()
    cleanup()
    render(<ToolCall name="shell" args={JSON.stringify({ command: 'make dev', background: true })} done result={STARTED} />)
    expect(screen.queryByRole('button', { name: /^Open output/ })).toBeNull()
  })
})
