/**
 * In a narrow canvas Usage keeps the time range in the bar and folds the
 * other filters behind one "Filters" button, so the bar stays one row.
 */
import '@testing-library/jest-dom'
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

let barWidth = 470
mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => false }))
mock.module('@/hooks/use-element-width', () => ({
  useElementWidthSelect: (_ref: unknown, select: (width: number) => unknown) => select(barWidth),
}))

const { FilterBar, filterFold } = await import('@/components/Telemetry/FilterBar')

afterEach(() => {
  cleanup()
  barWidth = 470
})

function renderBar(errorsOnly = false) {
  return render(
    <FilterBar
      days={7}
      onDaysChange={() => {}}
      workspace={null}
      onWorkspaceChange={() => {}}
      model={null}
      onModelChange={() => {}}
      session={null}
      sessionLabel={null}
      onSessionChange={() => {}}
      facets={{ workspaces: ['/repo/app'], models: ['openai:gpt-5'] }}
      onClear={() => {}}
      fetching={false}
      errorsOnly={errorsOnly}
      onErrorsOnlyChange={() => {}}
    />,
  )
}

describe('FilterBar in a narrow canvas', () => {
  it('keeps the range in the bar and folds the rest behind Filters', () => {
    renderBar(true)
    expect(screen.getByRole('radiogroup', { name: 'Time range' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Failed only' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Filters · 1' }))
    expect(screen.getByRole('dialog', { name: 'Usage filters' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Failed only' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Workspace' })).toBeInTheDocument()
  })

  it('shows every filter in the bar when it is wide', () => {
    barWidth = 1000
    renderBar()
    expect(screen.queryByRole('button', { name: /^Filters/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Failed only' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('names one fold for each layout: a phone\'s sheet wins over the width', () => {
    expect(filterFold({ phone: true, narrow: false })).toBe('sheet')
    expect(filterFold({ phone: true, narrow: true })).toBe('sheet')
    expect(filterFold({ phone: false, narrow: true })).toBe('popover')
    expect(filterFold({ phone: false, narrow: false })).toBe('inline')
  })
})
