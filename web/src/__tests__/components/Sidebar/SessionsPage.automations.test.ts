import { describe, expect, it } from 'bun:test'

import type { ScheduledTaskResponse } from '@/api/types'
import { automationsLine } from '@/components/Sidebar/SessionsPage'

function task(name: string, next: Date | null, enabled = true): ScheduledTaskResponse {
  return { name, enabled, next_fire_at: next ? next.toISOString() : null } as ScheduledTaskResponse
}

describe('the Sessions screen automations line', () => {
  const now = new Date(2024, 0, 15, 1, 0)

  it('names the next run with the time later today, as the Automations list does', () => {
    expect(automationsLine([task('Nightly tests', new Date(2024, 0, 15, 2, 0))], now)).toBe('Next: Nightly tests · 02:00')
  })

  it('names the day of a run later in the week, so tomorrow never reads as today', () => {
    expect(automationsLine([task('Weekly report', new Date(2024, 0, 17, 9, 30))], now)).toBe('Next: Weekly report · Wed 09:30')
  })

  it('takes the soonest enabled task', () => {
    const tasks = [task('Later', new Date(2024, 0, 15, 5, 0)), task('Off', new Date(2024, 0, 15, 1, 30), false), task('Soon', new Date(2024, 0, 15, 3, 0))]
    expect(automationsLine(tasks, now)).toBe('Next: Soon · 03:00')
  })
})
