/** Command output: coloured where it helps, file paths still open. */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { FileRefContext, type FileRefOpener } from '@/components/FileRefLink'
import { ToolCall } from '@/components/ToolCall'
import { CommandOutput } from '@/components/ToolCall/CommandOutput'

afterEach(cleanup)

describe('CommandOutput', () => {
  it('colours an error next to a file link that still opens', () => {
    const files: FileRefOpener = { canOpen: () => true, open: mock(() => {}) }
    const { container } = render(
      <FileRefContext.Provider value={files}>
        <pre><CommandOutput text={'error: no field in src/a.ts:12\nfinished in 2.4s'} /></pre>
      </FileRefContext.Provider>,
    )
    expect(container.querySelector('.out-error')?.textContent).toBe('error')
    expect(container.querySelector('.out-number')?.textContent).toBe('2.4s')
    fireEvent.click(screen.getByRole('button', { name: 'src/a.ts:12' }))
    expect(files.open).toHaveBeenCalledWith({ path: 'src/a.ts', line: 12 })
    // Nothing is lost between the pieces.
    expect(container.querySelector('pre')?.textContent).toBe('error: no field in src/a.ts:12\nfinished in 2.4s')
  })

  it('leaves prose plain', () => {
    const { container } = render(<pre><CommandOutput text={"if it don't stop, try again"} /></pre>)
    expect(container.querySelector('[class^="out-"]')).toBeNull()
  })

  it('colours the output in the chat shell card, not only the command', () => {
    const { container } = render(
      <ToolCall name="shell" args={JSON.stringify({ command: 'cargo test' })} done result={'[Failed — exit code 101]\ntest a ... FAILED'} />,
    )
    fireEvent.click(screen.getAllByRole('button')[0])
    expect(container.querySelector('.out-error')?.textContent).toBe('FAILED')
    expect(container.querySelector('.th-token')).toBeTruthy()
  })
})
