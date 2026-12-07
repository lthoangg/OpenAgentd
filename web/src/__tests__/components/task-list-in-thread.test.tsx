/**
 * A task list folds with the rest of the work: the todo step is a step like
 * any other, read as "Tasks N of M", closed, and opens to the board. While
 * the turn works, the working row carries the count. The Tasks popover is
 * gone.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ContentBlock } from '@/api/types'
import { readerSegments } from '@/components/ReaderTurn/segments'
import { ToolCall } from '@/components/ToolCall'
import { todoProgress } from '@/components/ToolResult/TodoListResult'

afterEach(cleanup)

const BOARD = '[task_1] [completed] (high) Coupon model\n[task_2] [in_progress] (medium) Apply the discount\n[task_3] [cancelled] (low) Old idea'
const tool = (id: string, toolName: string, toolResult = 'ok'): ContentBlock =>
  ({ id, type: 'tool', content: '', toolName, toolArgs: '{}', toolDone: true, toolResult })

describe('the task list in the thread', () => {
  it('counts done tasks of the ones not cancelled', () => {
    expect(todoProgress(BOARD)).toEqual({ done: 1, total: 2 })
    expect(todoProgress('created task_1')).toBeNull()
  })

  it('folds todo steps with the rest of the work', () => {
    const blocks = [tool('r1', 'read'), tool('t1', 'todo', BOARD), tool('s1', 'shell'), tool('t2', 'todo', BOARD), { id: 'a', type: 'text', content: 'done' } as ContentBlock]
    expect(readerSegments(blocks, () => false)).toEqual([
      { kind: 'work', indices: [0, 1, 2, 3] },
      { kind: 'block', index: 4 },
    ])
  })

  it('shows "Tasks N of M" closed, and opens to the board on a click', () => {
    render(<ToolCall name="todo" args="{}" done result={BOARD} />)
    const row = screen.getByRole('button', { name: /todo details/ })
    expect(row.textContent).toContain('Tasks 1 of 2')
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('Apply the discount')).toBeNull()
    fireEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Apply the discount')).toBeTruthy()
  })

  // Step 6.6: the count fades at fast when it changes (a new element per count).
  it('fades the count in when it changes', () => {
    const { rerender } = render(<ToolCall name="todo" args="{}" done result={BOARD} />)
    const count = screen.getByText('Tasks 1 of 2')
    expect(count.className).toContain('oa-stage-fade')
    rerender(<ToolCall name="todo" args="{}" done result={BOARD.replace('[in_progress]', '[completed]')} />)
    const next = screen.getByText('Tasks 2 of 2')
    expect(next).not.toBe(count)
    expect(next.className).toContain('oa-stage-fade')
  })

  it('has no Tasks popover any more', () => {
    expect(existsSync(fileURLToPath(new URL('../../components/TodosPopover.tsx', import.meta.url)))).toBe(false)
  })
})
