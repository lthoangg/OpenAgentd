import { describe, expect, it } from 'bun:test'

import { plural } from '@/lib/plural'

describe('plural', () => {
  it('writes a count with its noun, irregular plurals included', () => {
    expect(plural(1, 'skill')).toBe('1 skill')
    expect(plural(3, 'skill')).toBe('3 skills')
    expect(plural(0, 'rule')).toBe('0 rules')
    expect(plural(2, 'entry', 'entries')).toBe('2 entries')
  })
})
