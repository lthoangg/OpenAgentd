/**
 * Whether the ``/onboard`` form ("Tell the agent about you",
 * `components/onboard/OnboardForm`) is open. The ``/onboard`` command and the
 * getting-started card's Start button both open it; the form closes itself
 * on Cancel and on Send. ``sent`` turns true when the form sends and stays
 * true for this app run (it is not persisted); the getting-started card reads
 * it to show "Saved" in place of Start.
 */
import { create } from 'zustand'

interface OnboardStore {
  open: boolean
  sent: boolean
  show: () => void
  close: () => void
  markSent: () => void
}

export const useOnboardStore = create<OnboardStore>((set) => ({
  open: false,
  sent: false,
  show: () => set({ open: true }),
  close: () => set({ open: false }),
  markSent: () => set({ sent: true }),
}))
