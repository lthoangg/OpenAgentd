import { afterEach, describe, expect, it } from 'bun:test'
import '@testing-library/jest-dom'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { parseReply } from '@/components/RichReply/parse'
import { Chart } from '@/components/RichReply/Chart'
import { MarkdownBlock } from '@/utils/markdown'
import type { ChartReply } from '@/components/RichReply/parse'

afterEach(cleanup)

const week: ChartReply = {
  v: 1,
  kind: 'line',
  title: 'Spending',
  unit: 'USD',
  labels: ['Mon', 'Tue', 'Wed', 'Thu'],
  series: [
    { name: 'This week', values: [2, null, 4, 12] },
    { name: 'Last week', values: [4, 4, 4, 4] },
  ],
  sources: [],
}

function chart(kind: ChartReply['kind'], extra: Partial<ChartReply> = {}): ChartReply {
  return { ...week, kind, series: kind === 'bar' ? [week.series[0]] : week.series, ...extra }
}

describe('parseReply — charts', () => {
  it('parses a line and a bar, and rejects a third series, a duplicate label or a non-number', () => {
    expect(parseReply(JSON.stringify(week))?.kind).toBe('line')
    expect(parseReply(JSON.stringify(chart('bar')))?.kind).toBe('bar')
    const three = structuredClone(week)
    three.series.push({ name: 'Year', values: [1, 1, 1, 1] })
    expect(parseReply(JSON.stringify(three))).toBeNull()
    expect(parseReply(JSON.stringify(chart('bar', { series: week.series })))).toBeNull()
    const labels = structuredClone(week)
    labels.labels = ['Mon', 'Mon', 'Wed', 'Thu']
    expect(parseReply(JSON.stringify(labels))).toBeNull()
    const bad = structuredClone(week)
    bad.series[0].values = [2, 'no' as unknown as null, 4, 12]
    expect(parseReply(JSON.stringify(bad))).toBeNull()
  })
})

describe('Chart', () => {
  it('selects the same point from a click, an arrow key and the table', () => {
    render(<Chart data={week} />)
    fireEvent.click(screen.getByRole('button', { name: /Wed/ }))
    expect(screen.getByRole('button', { name: /Wed/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('status')).toHaveTextContent('Wed: This week 4 USD, Last week 4 USD')
    fireEvent.keyDown(screen.getByRole('button', { name: /Wed/ }), { key: 'ArrowRight' })
    expect(screen.getByRole('button', { name: /Thu/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('status')).toHaveTextContent('Thu: This week 12 USD, Last week 4 USD')
    fireEvent.click(screen.getByRole('button', { name: 'Table' }))
    const row = screen.getByRole('row', { selected: true })
    expect(row).toHaveTextContent('Thu')
    expect(row).toHaveTextContent('12')
    expect(row).toHaveTextContent('4')
    fireEvent.click(screen.getByRole('button', { name: 'Chart' }))
    expect(screen.getByRole('button', { name: /Thu/ })).toHaveAttribute('aria-pressed', 'true')
  })

  it('breaks a line at a missing value and dashes the second series', () => {
    const { container } = render(<Chart data={week} />)
    const drawn = [...container.querySelectorAll('[data-series="This week"] polyline')].map((node) => node.getAttribute('data-points'))
    expect(drawn).toEqual(['2,3'])
    expect(container.querySelector('[data-series="This week"] polyline')?.getAttribute('stroke-dasharray')).toBeNull()
    expect(container.querySelector('[data-series="Last week"] polyline')?.getAttribute('stroke-dasharray')).toBeTruthy()
    expect(container.querySelector('path')).toBeNull()
  })

  it('names every point and draws a round scale from zero', () => {
    const { container } = render(<Chart data={week} />)
    for (const label of week.labels) expect(screen.getByRole('button', { name: new RegExp(`^${label},`) })).toHaveTextContent(label)
    // The scale is for the eye: each point says its own value.
    const scale = new Set([...container.querySelectorAll('[aria-hidden="true"] > div > span')].map((node) => node.textContent))
    expect([...scale]).toEqual(['0', '5', '10', '15'])
  })

  it('keeps a constant series as a line', () => {
    const flat = structuredClone(week)
    flat.series = [{ name: 'Flat', values: [4, 4, 4, 4] }]
    const { container } = render(<Chart data={flat} />)
    expect(container.querySelector('polyline')).toBeTruthy()
    expect(screen.queryByText(/shown as a table/)).toBeNull()
  })

  it('uses a table when there is one point or every value is missing', () => {
    const { rerender } = render(<Chart data={chart('line', { labels: ['Mon'], series: [{ name: 'This week', values: [2] }] })} />)
    expect(screen.getByText('One value is shown as a table.')).toBeInTheDocument()
    expect(document.querySelector('svg')).toBeNull()
    rerender(<Chart data={chart('line', { series: [{ name: 'This week', values: [null, null, null, null] }] })} />)
    expect(screen.getByText('Every value is missing, so this is a table.')).toBeInTheDocument()
    expect(screen.getAllByText('Missing').length).toBeGreaterThan(0)
  })

  it('aligns equal bars, shares zero across signs, and keeps a long label', () => {
    const bars: ChartReply = {
      v: 1, kind: 'bar', title: 'Balance', unit: 'USD',
      labels: ['Rent', 'Refund', 'Savings', 'A very long category name that still has to stay readable on a phone'],
      series: [{ name: 'Amount', values: [10, -10, 10, null] }],
      sources: [],
    }
    const { container } = render(<Chart data={bars} />)
    const widths = [...container.querySelectorAll('[data-sign]')].map((node) => (node as HTMLElement).style.width)
    expect(widths).toEqual(['100%', '100%', '100%'])
    expect(container.querySelector('[data-sign="negative"]')).toBeTruthy()
    expect(container.querySelector('[data-sign="positive"]')).toBeTruthy()
    expect(container.querySelectorAll('[data-zero]').length).toBe(bars.labels.length)
    expect(screen.getByText(bars.labels[3])).toBeInTheDocument()
    expect(screen.getByText('-10')).toBeInTheDocument()
    // The zero line splits every row alike: 10 down, 10 up.
    expect(new Set([...container.querySelectorAll<HTMLElement>('[data-zero]')].map((node) => node.style.gridTemplateColumns))).toEqual(new Set(['10fr 10fr']))
    expect(screen.getByText('Missing')).toBeInTheDocument()
  })

  it('activates inside a settled reply', async () => {
    const content = 'Thursday was the expensive day.\n\n```oad-ui\n' + JSON.stringify(week) + '\n```'
    render(<MarkdownBlock richReply content={content} />)
    expect(await screen.findByRole('heading', { name: 'Spending' })).toBeInTheDocument()
    expect(screen.getByText('USD')).toBeInTheDocument()
  })
})
