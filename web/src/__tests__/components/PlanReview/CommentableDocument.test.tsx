/** Comments on the words of a rendered Markdown file: written, kept, sent, and taken back. */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createRef, type ComponentProps } from 'react'

let isMobile = false
mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => isMobile, MOBILE_QUERY: '(max-width: 767px)' }))

import { CommentableDocument, type DocumentCommenting } from '@/components/PlanReview/CommentableDocument'
import { fileCommentsKey, returnFileComments } from '@/components/PlanReview/file-comments'
import { clearPlanReviewDrafts, readPlanReviewDraft, writePlanReviewDraft } from '@/components/PlanReview/plan-comments'
import { type DesignFeedback, composeWithDesignFeedback, designFeedbackMentions, splitDesignFeedback } from '@/lib/design-feedback'

const WS = '/repo/project'
const PATH = 'docs/brief.md'

beforeEach(() => {
  isMobile = false
  localStorage.clear()
  clearPlanReviewDrafts()
})
afterEach(cleanup)

function renderDocument(props: Partial<ComponentProps<typeof CommentableDocument>> = {}) {
  const onSend = mock((..._args: unknown[]) => {})
  const onCommented = mock(() => {})
  const commenting = createRef<DocumentCommenting>()
  const ui = (words: string) => (
    <CommentableDocument workspace={WS} path={PATH} scrollKey="s" onSend={onSend} onCommented={onCommented} commenting={commenting} {...props}>
      <ul><li>Copy old invoices</li><li>{words}</li></ul>
    </CommentableDocument>
  )
  const view = render(ui('Write to both services for one week'))
  const sent = () => onSend.mock.calls[0]?.[0] as DesignFeedback
  return { ...view, onSend, onCommented, commenting, sent, change: (words: string) => view.rerender(ui(words)) }
}

function select(text: string) {
  const node = screen.getByText(text)
  act(() => {
    const range = document.createRange()
    range.selectNodeContents(node)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })
}

function comment(passage: string, text: string) {
  select(passage)
  fireEvent.click(screen.getByRole('button', { name: 'Comment on selection' }))
  fireEvent.change(screen.getByLabelText('Comment'), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Add comment' }))
}

describe('Comments on a Markdown file', () => {
  it('takes no room until there is something to say', () => {
    renderDocument()
    expect(screen.queryByRole('region', { name: 'Comments' })).toBeNull()
  })

  it('sends every comment at once with the file and the words each is on', () => {
    const { sent, onSend, onCommented } = renderDocument()
    comment('Copy old invoices', 'In batches of 500')
    comment('Write to both services for one week', 'Make it two weeks')
    expect(onCommented).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: 'Send to agent (2)' }))
    expect(onSend).toHaveBeenCalledTimes(1)
    const message = composeWithDesignFeedback('', [sent()])
    expect(message).toBe([
      '<design-feedback page="@docs/brief.md">',
      '1. <text> "Copy old invoices"',
      '   comment: In batches of 500',
      '2. <text> "Write to both services for one week"',
      '   comment: Make it two weeks',
      '</design-feedback>',
    ].join('\n'))
    // The file goes with the message, and the chat reads the block back as a card.
    expect(designFeedbackMentions(sent())).toEqual([PATH])
    expect(splitDesignFeedback(message).blocks).toEqual([sent()])
    expect(screen.queryByRole('region', { name: 'Comments' })).toBeNull()
  })

  it('counts a comment still being written, so Send does not leave it behind', () => {
    const { sent } = renderDocument()
    select('Copy old invoices')
    fireEvent.click(screen.getByRole('button', { name: 'Comment on selection' }))
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'half written ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send to agent (1)' }))
    expect(sent().items.map((item) => item.comment)).toEqual(['half written'])
  })

  it('keeps unsent comments when the tab closes, and lists one whose words are gone', () => {
    const first = renderDocument()
    comment('Write to both services for one week', 'Make it two weeks')
    first.unmount()
    const again = renderDocument()
    again.change('Write to one service')
    const list = screen.getByRole('list', { name: 'Comments on the file' })
    expect(within(list).getByText('Make it two weeks')).toBeTruthy()
    fireEvent.click(within(list).getByRole('button', { name: 'Remove comment 1' }))
    expect(screen.queryByRole('region', { name: 'Comments' })).toBeNull()
  })

  it("keeps another file's comments apart", () => {
    renderDocument().unmount()
    renderDocument()
    comment('Copy old invoices', 'x')
    cleanup()
    renderDocument({ path: 'docs/other.md' })
    expect(screen.queryByRole('region', { name: 'Comments' })).toBeNull()
  })

  it("the bar's Comment says what to do with nothing selected, and writes on the selection otherwise", () => {
    const { commenting } = renderDocument()
    act(() => commenting.current?.comment())
    expect(screen.getByRole('status').textContent).toBe('Select text to comment')
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('status')).toBeNull()
    select('Copy old invoices')
    act(() => commenting.current?.comment())
    expect(screen.getByRole('group', { name: 'New comment' }).textContent).toContain('Copy old invoices')
  })

  it('takes comments back from the message box into the list', () => {
    const { sent } = renderDocument()
    comment('Copy old invoices', 'In batches of 500')
    fireEvent.click(screen.getByRole('button', { name: 'Send to agent (1)' }))
    act(() => { expect(returnFileComments(WS, sent())).toBe(true) })
    expect(screen.getByRole('button', { name: 'Send to agent (1)' })).toBeTruthy()
    // A comment on a page's element is not this file's.
    expect(returnFileComments(WS, { ...sent(), items: [{ ...sent().items[0], element: '<h1>' }] })).toBe(false)
  })

  it('tells the same words in two places apart, for the mark and for the agent', () => {
    const onSend = mock((..._args: unknown[]) => {})
    render(
      <CommentableDocument workspace={WS} path={PATH} scrollKey="s" onSend={onSend}>
        <p data-testid="first">Run the tests</p><p>Deploy</p><p data-testid="second">Run the tests</p>
      </CommentableDocument>,
    )
    act(() => {
      const range = document.createRange()
      range.selectNodeContents(screen.getByTestId('second'))
      const selection = window.getSelection()!
      selection.removeAllRanges()
      selection.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
    })
    fireEvent.click(screen.getByRole('button', { name: 'Comment on selection' }))
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'On staging' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }))
    fireEvent.click(screen.getByRole('button', { name: 'Send to agent (1)' }))
    const sent = onSend.mock.calls[0][0] as DesignFeedback
    expect(composeWithDesignFeedback('', [sent])).toContain('1. <text> "Run the tests"\n   selector: match 2 of 2\n   comment: On staging')
    // Taken back, it is still on the second.
    act(() => { returnFileComments(WS, sent) })
    expect(readPlanReviewDraft(fileCommentsKey(WS, PATH)).comments[0].match).toEqual({ n: 2, of: 2 })
  })

  it("never pushes a plan's unsent comments out, however many files have some", () => {
    writePlanReviewDraft('plan-1', { comments: [{ id: 'c', quote: 'q', text: 'keep me' }], overall: '' })
    for (let i = 0; i < 60; i++) writePlanReviewDraft(fileCommentsKey(WS, `docs/${i}.md`), { comments: [{ id: 'c', quote: 'q', text: 'x' }], overall: '' })
    expect(readPlanReviewDraft('plan-1').comments[0]?.text).toBe('keep me')
  })

  it('on a phone, has Comment at the foot and writes there', () => {
    isMobile = true
    renderDocument()
    expect(document.querySelector('[data-page-tools]')?.textContent).toBe('Comment')
    comment('Copy old invoices', 'In batches of 500')
    expect(screen.getByRole('button', { name: 'Send to agent (1)' })).toBeTruthy()
    expect(document.querySelector('[data-page-tools]')).toBeNull()
  })

  it('without a message box to send to, only shows the file', () => {
    renderDocument({ onSend: undefined })
    select('Copy old invoices')
    expect(screen.queryByRole('button', { name: 'Comment on selection' })).toBeNull()
  })
})
