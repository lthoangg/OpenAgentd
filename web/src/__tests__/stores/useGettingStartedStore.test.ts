import { beforeEach, describe, expect, it } from 'bun:test'

import { useGettingStartedStore } from '@/stores/useGettingStartedStore'

beforeEach(() => useGettingStartedStore.setState({ offered: false, profile: false }))

describe('useGettingStartedStore', () => {
  it('puts the question before the card after first setup, and the card alone on request', () => {
    useGettingStartedStore.getState().offerAfterSetup()
    expect(useGettingStartedStore.getState()).toMatchObject({ offered: true, profile: true })
    useGettingStartedStore.getState().answerProfile()
    expect(useGettingStartedStore.getState()).toMatchObject({ offered: true, profile: false })
    useGettingStartedStore.getState().close()
    useGettingStartedStore.getState().offer()
    expect(useGettingStartedStore.getState()).toMatchObject({ offered: true, profile: false })
  })

  it('closes both at once', () => {
    useGettingStartedStore.getState().offerAfterSetup()
    useGettingStartedStore.getState().close()
    expect(useGettingStartedStore.getState()).toMatchObject({ offered: false, profile: false })
  })
})
