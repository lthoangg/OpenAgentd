/**
 * Whether the ``/onboard`` form ("Tell the agent about you",
 * `components/onboard/OnboardForm`) is open. The ``/onboard`` command and the
 * getting-started card's Start button both open it; the form closes itself
 * on Cancel and on Send.
 */
import { create } from 'zustand'

interface OnboardStore {
  open: boolean
  show: () => void
  close: () => void
}

export const useOnboardStore = create<OnboardStore>((set) => ({
  open: false,
  show: () => set({ open: true }),
  close: () => set({ open: false }),
}))
