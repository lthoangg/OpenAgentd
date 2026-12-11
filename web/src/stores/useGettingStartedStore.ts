/**
 * What the new-session screen offers after setup: the getting-started card
 * (`NewSession/GettingStartedCard`), and before it, once, the question
 * "How will you use OpenAgentd?" (`NewSession/UsageProfileCard`).
 *
 * The model setup card starts both when it connects a model, so they follow
 * it on the same screen; the palette or Help menu (Getting started) offers
 * the card alone. Done closes it. Not persisted: offered once after first
 * setup, then only on request (those also ask the question again, with the
 * current choice marked: Settings → About, the palette, the Help menu).
 */
import { create } from 'zustand'

interface GettingStartedStore {
  offered: boolean
  /** The question comes first; the card waits behind it. */
  profile: boolean
  /** Asked on request, not at first setup: shown even after permissions were changed. */
  again: boolean
  /** First setup: the question, then the card. */
  offerAfterSetup: () => void
  /** On request: the question again, then the card. */
  offer: () => void
  /** The question is answered or skipped: the card shows. */
  answerProfile: () => void
  close: () => void
}

export const useGettingStartedStore = create<GettingStartedStore>((set) => ({
  offered: false,
  profile: false,
  again: false,
  offerAfterSetup: () => set({ offered: true, profile: true, again: false }),
  offer: () => set({ offered: true, profile: true, again: true }),
  answerProfile: () => set({ profile: false }),
  close: () => set({ offered: false, profile: false, again: false }),
}))
