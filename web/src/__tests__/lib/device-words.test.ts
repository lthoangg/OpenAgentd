import { describe, expect, it } from 'bun:test'

import { kindNoun } from '@/lib/device-words'

describe('device words', () => {
  it('names an Android device in the account', () => {
    expect(kindNoun('android')).toBe('Android phone')
  })
})
