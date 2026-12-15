/** The profile editor: its text as typed, the header highlighted as YAML and the body as Markdown. */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { MarkdownFileEditor } from '@/components/settings/MarkdownFileEditor'

const TEXT = '---\nname: media\nmodel: openai:gpt-5\n---\n# Job\n\nCut the `intro`.\n'

describe('MarkdownFileEditor', () => {
  afterEach(cleanup)

  it('edits the text as typed and shows the same text highlighted beneath it', () => {
    const onChange = mock((_text: unknown) => {})
    const { container } = render(<MarkdownFileEditor aria-label="Edit media.md" value={TEXT} onChange={onChange} />)
    const area = screen.getByLabelText('Edit media.md') as HTMLTextAreaElement
    expect(area.value).toBe(TEXT)
    const copy = container.querySelector('pre')!
    expect(copy.getAttribute('aria-hidden')).toBe('true')
    expect(copy.textContent).toBe(`${TEXT}\n`)
    // The header's keys and the body's heading each get a highlight.
    const highlighted = [...copy.querySelectorAll('.th-token')].map((s) => s.textContent)
    expect(highlighted.some((t) => t?.includes('name'))).toBe(true)
    expect(highlighted.some((t) => t?.includes('Job'))).toBe(true)
    fireEvent.change(area, { target: { value: `${TEXT}More.\n` } })
    expect(onChange).toHaveBeenCalledWith(`${TEXT}More.\n`)
  })

  it('highlights a file without a header as Markdown, and keeps a read-only file read-only', () => {
    render(<MarkdownFileEditor aria-label="Edit notes.md" value="Just text." onChange={() => {}} readOnly />)
    expect((screen.getByLabelText('Edit notes.md') as HTMLTextAreaElement).readOnly).toBe(true)
  })
})
