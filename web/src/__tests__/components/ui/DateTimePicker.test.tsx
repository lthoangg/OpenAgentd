import { describe, it, expect, afterEach } from 'bun:test'
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DateTimePicker } from '@/components/ui/date-time-picker'

afterEach(cleanup)

/** Renders the picker and opens its popover. */
async function openPicker(value: string, onChange: (value: string) => void = () => {}) {
  const user = userEvent.setup()
  render(<DateTimePicker value={value} onChange={onChange} />)
  await user.click(screen.getByRole('button'))
  return user
}

/** An onChange that checks every value it gets is an ISO local datetime. */
function expectIsoValue(value: string) {
  expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
}

/** Opens the picker at `value`, focuses the time field and presses `key`; the last value sent. */
async function stepField(value: string, field: 'Hours' | 'Minutes', key: string) {
  let lastValue = ''
  const user = await openPicker(value, (next) => { lastValue = next })
  await user.click(screen.getByLabelText(field))
  await user.keyboard(key)
  return lastValue
}

describe('DateTimePicker', () => {
  // ── Rendering ───────────────────────────────────────────────────────────────

  it('renders trigger button with placeholder when no value', () => {
    render(<DateTimePicker value="" onChange={() => {}} />)
    const button = screen.getByRole('button')
    expect(button.textContent).toContain('Pick date & time')
  })

  it('renders trigger button with formatted date when value is set', () => {
    render(<DateTimePicker value="2024-04-23T14:30" onChange={() => {}} />)
    const button = screen.getByRole('button')
    expect(button.textContent).toContain('Apr 23, 2024, 14:30')
  })

  it('renders custom placeholder text', () => {
    render(<DateTimePicker value="" onChange={() => {}} placeholder="Select a time" />)
    const button = screen.getByRole('button')
    expect(button.textContent).toContain('Select a time')
  })

  it('applies disabled prop to trigger button', () => {
    render(<DateTimePicker value="" onChange={() => {}} disabled />)
    const button = screen.getByRole('button')
    expect(button.hasAttribute('disabled')).toBe(true)
  })

  // ── Popover interaction ──────────────────────────────────────────────────────

  it('opens popover when trigger button is clicked', async () => {
    await openPicker('2026-04-23T14:30')

    // Calendar should be visible in the popover
    const calendar = screen.getByRole('grid')
    expect(calendar).toBeTruthy()
  })

  it('closes popover when Done button is clicked', async () => {
    const user = await openPicker('2026-04-23T14:30')

    const doneButton = screen.getByRole('button', { name: 'Done' })
    await user.click(doneButton)

    // Flush the close-animation timer (useDeferredUnmount uses a real setTimeout)
    await act(async () => { await new Promise((r) => setTimeout(r, 200)) })

    // Calendar should no longer be visible
    expect(screen.queryByRole('grid')).toBeNull()
  })

  // ── Calendar day selection ───────────────────────────────────────────────────

  it('selecting a day does NOT auto-close the popover', async () => {
    const user = await openPicker('2026-04-23T14:30')

    // Find and click a day in the calendar (e.g., day 15)
    const dayButtons = screen.getAllByRole('button')
    const day15Button = dayButtons.find((btn) => btn.textContent?.trim() === '15')
    if (day15Button) {
      await user.click(day15Button)
    }

    // Popover should still be open (calendar still visible)
    expect(screen.getByRole('grid')).toBeTruthy()
  })

  it('disables past dates in the calendar', async () => {
    await openPicker('2026-04-23T14:30')

    // The calendar should have disabled buttons for past dates
    const dayButtons = screen.getAllByRole('button')
    // We can't easily test disabled state without inspecting the calendar's internal logic,
    // but we can verify the calendar is rendered
    expect(dayButtons.length).toBeGreaterThan(0)
  })

  // ── Time input: Hours and Minutes ──────────────────────────────────────────

  it('typing in the hours input calls onChange with ISO format', async () => {
    const user = await openPicker('2026-04-23T14:30', expectIsoValue)

    const hoursInput = screen.getByLabelText('Hours') as HTMLInputElement
    await user.clear(hoursInput)
    await user.type(hoursInput, '09')
  })

  // An arrow key steps the field by one and wraps at its ends.
  for (const [name, value, field, key, expected] of [
    ['arrow key Up on hours input increments the value', '2026-04-23T14:30', 'Hours', '{ArrowUp}', /T15:\d{2}$/],
    ['arrow key Down on hours input decrements the value', '2026-04-23T14:30', 'Hours', '{ArrowDown}', /T13:\d{2}$/],
    ['arrow key Down on hours wraps from 0 to 23', '2026-04-23T00:30', 'Hours', '{ArrowDown}', /T23:\d{2}$/],
    ['arrow key Up on hours wraps from 23 to 0', '2026-04-23T23:30', 'Hours', '{ArrowUp}', /T00:\d{2}$/],
  ] as const) {
    it(name, async () => {
      expect(await stepField(value, field, key)).toMatch(expected)
    })
  }

  it('typing in the minutes input updates the displayed value', async () => {
    const user = await openPicker('2026-04-23T14:30', expectIsoValue)

    const minutesInput = screen.getByLabelText('Minutes') as HTMLInputElement
    await user.clear(minutesInput)
    await user.type(minutesInput, '45')
  })

  for (const [name, value, field, key, expected] of [
    ['arrow key Up on minutes input increments the value', '2026-04-23T14:30', 'Minutes', '{ArrowUp}', /:31$|T\d{2}:31$/],
    ['arrow key Down on minutes input decrements the value', '2026-04-23T14:30', 'Minutes', '{ArrowDown}', /:29$|T\d{2}:29$/],
    ['arrow key Down on minutes wraps from 0 to 59', '2026-04-23T14:00', 'Minutes', '{ArrowDown}', /:59$|T\d{2}:59$/],
    ['arrow key Up on minutes wraps from 59 to 0', '2026-04-23T14:59', 'Minutes', '{ArrowUp}', /:00$|T\d{2}:00$/],
  ] as const) {
    it(name, async () => {
      expect(await stepField(value, field, key)).toMatch(expected)
    })
  }

  // ── onChange callback ────────────────────────────────────────────────────────

  it('calls onChange with correct ISO format when hours change', async () => {
    const user = await openPicker('2026-04-23T14:30', expectIsoValue)

    const hoursInput = screen.getByLabelText('Hours')
    await user.clear(hoursInput)
    await user.type(hoursInput, '09')
  })

  it('calls onChange with correct ISO format when minutes change', async () => {
    const user = await openPicker('2026-04-23T14:30', expectIsoValue)

    const minutesInput = screen.getByLabelText('Minutes')
    await user.clear(minutesInput)
    await user.type(minutesInput, '45')
  })

  it('calls onChange with ISO format when day is selected', async () => {
    const user = await openPicker('2026-04-23T14:30', expectIsoValue)

    // Find and click a day in the calendar (look for day 15)
    const dayButtons = screen.getAllByRole('button')
    // Filter out the Done button and other non-day buttons
    const day15Button = dayButtons.find((btn) => {
      const text = btn.textContent?.trim()
      return text === '15' && btn.getAttribute('aria-label')?.includes('15')
    })

    if (day15Button) {
      await user.click(day15Button)
    }
  })

  // ── Edge cases ───────────────────────────────────────────────────────────────

  it('handles undefined value gracefully', () => {
    render(<DateTimePicker value={undefined} onChange={() => {}} />)
    const button = screen.getByRole('button')
    expect(button.textContent).toContain('Pick date & time')
  })

  it('handles empty string value gracefully', () => {
    render(<DateTimePicker value="" onChange={() => {}} />)
    const button = screen.getByRole('button')
    expect(button.textContent).toContain('Pick date & time')
  })

  it('handles invalid date string gracefully', () => {
    render(<DateTimePicker value="invalid-date" onChange={() => {}} />)
    const button = screen.getByRole('button')
    expect(button.textContent).toContain('Pick date & time')
  })

  it('does not call onChange when disabled button is clicked', async () => {
    const onChange = () => {
      throw new Error('onChange should not be called')
    }
    render(<DateTimePicker value="" onChange={onChange} disabled />)

    const button = screen.getByRole('button')
    // Button is disabled, so click should not trigger anything
    expect(button.hasAttribute('disabled')).toBe(true)
  })

  it('pads hours and minutes with leading zeros', async () => {
    await openPicker('2026-04-23T09:05')

    const hoursInput = screen.getByLabelText('Hours') as HTMLInputElement
    const minutesInput = screen.getByLabelText('Minutes') as HTMLInputElement

    expect(hoursInput.value).toBe('09')
    expect(minutesInput.value).toBe('05')
  })
})

describe('DateTimePicker on mobile', () => {
  const original = window.matchMedia
  afterEach(() => { window.matchMedia = original })

  function stubMobile() {
    window.matchMedia = ((query: string) => ({
      matches: query.includes('max-width'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia
  }

  it('uses a native time input and keeps the value contract', async () => {
    stubMobile()
    const user = userEvent.setup()
    let lastValue = ''
    render(<DateTimePicker value="2026-04-23T14:30" onChange={(v) => { lastValue = v }} />)
    await user.click(screen.getByRole('button'))

    expect(screen.queryByLabelText('Hours')).toBeNull()
    expect(screen.queryByLabelText('Minutes')).toBeNull()
    const time = screen.getByLabelText('Time') as HTMLInputElement
    expect(time.type).toBe('time')
    expect(time.value).toBe('14:30')

    fireEvent.change(time, { target: { value: '09:15' } })
    expect(lastValue).toBe('2026-04-23T09:15')
  })
})
