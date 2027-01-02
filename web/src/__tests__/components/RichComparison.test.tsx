import { afterEach, describe, expect, it } from 'bun:test'
import '@testing-library/jest-dom'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { parseReply } from '@/components/RichReply/parse'
import { Comparison } from '@/components/RichReply/Comparison'
import { MarkdownBlock } from '@/utils/markdown'
import type { CompareReply } from '@/components/RichReply/parse'

afterEach(cleanup)

const data: CompareReply = {
  v: 1,
  kind: 'compare',
  title: 'Dictation apps',
  fields: ['Price', 'Offline'],
  filters: ['Free plan', 'Open source', 'Paid', 'Linux'],
  sources: [
    { title: 'Handy README', url: 'https://github.com/cjpais/Handy' },
    { title: 'VoiceInk FAQ', url: 'https://tryvoiceink.com/faq' },
    { title: 'Superwhisper pricing', url: 'https://superwhisper.com/pricing' },
  ],
  items: [
    { name: 'Handy', reason: 'Push to talk', matches: [1, 2], facts: [{ text: 'Free', refs: [1] }, { text: 'Yes', refs: [1] }] },
    { name: 'VoiceInk', reason: 'Per-app prompts', matches: [2, 3], facts: [{ text: '$25 once', refs: [2] }, null] },
    { name: 'Superwhisper', reason: 'Meetings too', matches: [1], facts: [{ text: 'Free + Pro', refs: [3] }, { text: 'Local model', refs: [3] }] },
  ],
}

function renderList() {
  render(<Comparison data={data} />)
}

describe('parseReply — compare', () => {
  it('parses a shortlist and rejects a bad reference or an extra field', () => {
    expect(parseReply(JSON.stringify(data))?.kind).toBe('compare')
    const broken = structuredClone(data)
    broken.items[0].facts[0] = { text: 'Free', refs: [9] }
    expect(parseReply(JSON.stringify(broken))).toBeNull()
    expect(parseReply(JSON.stringify({ ...data, winner: 'Handy' }))).toBeNull()
    const dupes = structuredClone(data)
    dupes.items[1].name = 'Handy'
    expect(parseReply(JSON.stringify(dupes))).toBeNull()
    const fields = structuredClone(data)
    fields.fields = ['Price', 'Price']
    expect(parseReply(JSON.stringify(fields))).toBeNull()
  })
})

describe('Comparison', () => {
  it('filters to the apps that match, and All brings the list back', () => {
    renderList()
    fireEvent.click(screen.getByRole('button', { name: 'Free plan' }))
    expect(screen.getByText('Handy')).toBeInTheDocument()
    expect(screen.getByText('Superwhisper')).toBeInTheDocument()
    expect(screen.queryByText('VoiceInk')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open source' }))
    expect(screen.getByText('Handy')).toBeInTheDocument()
    expect(screen.getByText('VoiceInk')).toBeInTheDocument()
    expect(screen.queryByText('Superwhisper')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'All' }))
    expect(screen.getByText('Superwhisper')).toBeInTheDocument()
  })

  it('disables Compare when fewer than two match, and says why', () => {
    renderList()
    fireEvent.click(screen.getByRole('button', { name: 'Linux' }))
    expect(screen.getByRole('button', { name: 'Compare' })).toBeDisabled()
    expect(screen.getByText('No matches. Choose All to compare.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Paid' }))
    expect(screen.getByRole('button', { name: 'Compare' })).toBeDisabled()
    expect(screen.getByText('Only one match. Choose All to compare two.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'All' })).toBeEnabled()
  })

  it('shows Unknown for a missing fact and cites the source the agent named', () => {
    renderList()
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))
    expect(screen.getByRole('table')).toBeInTheDocument()
    expect(screen.getByText('Unknown')).toBeInTheDocument()
    expect(screen.queryByRole('cell', { name: 'No' })).toBeNull()
    expect(screen.getByRole('link', { name: 'VoiceInk FAQ' })).toHaveAttribute('href', 'https://tryvoiceink.com/faq')
  })

  it('updates every fact and citation when a column changes', () => {
    renderList()
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Second option' }), { target: { value: '2' } })
    expect(screen.getByText('Free + Pro')).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: 'Superwhisper pricing' })).toHaveLength(2)
    expect(screen.queryByText('$25 once')).toBeNull()
    expect(screen.queryByRole('link', { name: 'VoiceInk FAQ' })).toBeNull()
  })

  it('goes back to the list, and folds the sources until asked', () => {
    renderList()
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))
    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByRole('button', { name: 'Compare' })).toBeEnabled()
    const fold = screen.getByRole('button', { name: '3 sources' })
    const links = screen.getAllByRole('link').length
    fireEvent.click(fold)
    expect(fold).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getAllByRole('link')).toHaveLength(links + 3)
  })

  it('drops a comparison when the filter hides one of its columns', () => {
    renderList()
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))
    expect(screen.getByText('$25 once')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Free plan' }))
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByText('$25 once')).toBeNull()
    expect(screen.getByText('Handy')).toBeInTheDocument()
    expect(screen.getByText('Superwhisper')).toBeInTheDocument()
  })

  it('activates inside a settled reply and stays code when the turn has not asked for it', async () => {
    const fence = '```oad-ui\n' + JSON.stringify(data) + '\n```'
    const content = `Start with Handy.\n\n${fence}`
    const { rerender } = render(<MarkdownBlock content={content} />)
    expect(document.querySelector('pre')?.textContent).toContain('"compare"')
    rerender(<MarkdownBlock richReply content={content} />)
    expect(await screen.findByRole('heading', { name: 'Dictation apps' })).toBeInTheDocument()
  })
})
