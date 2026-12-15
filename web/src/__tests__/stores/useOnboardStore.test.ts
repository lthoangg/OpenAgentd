/** `sent` records that the /onboard form was sent, for this app run only. */
import { beforeEach, describe, expect, it } from 'bun:test'

import { useOnboardStore } from '@/stores/useOnboardStore'

beforeEach(() => useOnboardStore.setState({ open: false, sent: false }))

describe('useOnboardStore', () => {
  it('starts closed and not sent', () => {
    expect(useOnboardStore.getState().open).toBe(false)
    expect(useOnboardStore.getState().sent).toBe(false)
  })

  it('markSent sets sent; opening or closing the form does not', () => {
    useOnboardStore.getState().show()
    useOnboardStore.getState().close()
    expect(useOnboardStore.getState().sent).toBe(false)
    useOnboardStore.getState().markSent()
    expect(useOnboardStore.getState().sent).toBe(true)
    useOnboardStore.getState().show()
    expect(useOnboardStore.getState().sent).toBe(true)
  })
})
