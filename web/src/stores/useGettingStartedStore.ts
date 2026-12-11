/**
 * What the new-session screen offers after setup: the getting-started card
 * (`NewSession/GettingStartedCard`), and before it, once, the question
 * "How will you use OpenAgentd?" (`NewSession/UsageProfileCard`).
 *
 * The model setup card starts both when it connects a model, so they follow
 * it on the same screen; the palette or Help menu (Getting started) offers
 * the card alone. Done closes it. Not persisted: offered once after first
 * setup, then only on request.
 */
import { create } from 'zustand'

interface GettingStartedStore {
  offered: boolean
  /** The question comes first; the card waits behind it. */
  profile: boolean
  /** First setup: the question, then the card. */
  offerAfterSetup: () => void
  offer: () => void
  /** The question is answered or skipped: the card shows. */
  answerProfile: () => void
  close: () => void
}

export const useGettingStartedStore = create<GettingStartedStore>((set) => ({
  offered: false,
  profile: false,
  offerAfterSetup: () => set({ offered: true, profile: true }),
  offer: () => set({ offered: true, profile: false }),
  answerProfile: () => set({ profile: false }),
  close: () => set({ offered: false, profile: false }),
}))
