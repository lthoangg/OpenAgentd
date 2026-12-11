/**
 * Whether the new-session screen offers the getting-started card
 * (`NewSession/GettingStartedCard`): set when the model setup card connects a model, so
 * the card follows it on the same screen, or when the user asks for it
 * (palette or Help menu: Getting started), and cleared by Done. Not
 * persisted: it is offered once after first setup, then only on request.
 */
import { create } from 'zustand'

interface GettingStartedStore {
  offered: boolean
  offer: () => void
  close: () => void
}

export const useGettingStartedStore = create<GettingStartedStore>((set) => ({
  offered: false,
  offer: () => set({ offered: true }),
  close: () => set({ offered: false }),
}))
