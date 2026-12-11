/**
 * Whether the new-session screen offers the read-only agents' model
 * (`ReadOnlyModelStep`): set when the model setup card connects a model, so
 * the step follows it on the same screen, and cleared by Skip or Done. Not
 * persisted: it is offered once, right after first setup.
 */
import { create } from 'zustand'

interface ReadOnlyStepStore {
  offered: boolean
  offer: () => void
  close: () => void
}

export const useReadOnlyStepStore = create<ReadOnlyStepStore>((set) => ({
  offered: false,
  offer: () => set({ offered: true }),
  close: () => set({ offered: false }),
}))
