import { describe, expect, test } from 'bun:test'
import { pageRoom, shownChars } from '@/components/settings/pages/memory-room'

describe('shownChars', () => {
  test('counts the body after frontmatter, trimmed', () => {
    expect(shownChars('---\nsummary: x\n---\n\n  abc  \n')).toBe(3)
  })

  test('counts an emoji as one character, as the backend does', () => {
    expect(shownChars('a😀b')).toBe(3)
  })
})

describe('pageRoom', () => {
  test('marks a pinned page past its limit', () => {
    expect(pageRoom({ name: 'preferences.md', chars: 1574, limit: 1500 } as never)).toEqual({ label: '1,574 / 1,500', over: true })
  })

  test('shows other pages by size', () => {
    expect(pageRoom({ name: 'projects/a.md', bytes: 21020 } as never)).toEqual({ label: '21 KB', over: false })
  })
})
