/**
 * The skill form on screen (`components/onboard/SkillForm`): the skill a
 * pick from the `/` menu or the palette asked for, or `null`. The form
 * closes itself on Send and cancels on Cancel.
 */
import { create } from 'zustand'

import type { SkillFormSpec } from '@/api/types'

export interface SkillFormRequest {
  /** The skill's name, sent as `/name` (`plugin/skill` sends as `plugin:skill`). */
  name: string
  /** The skill's description, shown when the form has neither a title nor one. */
  description: string
  form: SkillFormSpec
  /** Runs when the user cancels the form rather than sending it. */
  onCancel?: () => void
}

interface SkillFormStore {
  request: SkillFormRequest | null
  show: (request: SkillFormRequest) => void
  close: () => void
}

export const useSkillFormStore = create<SkillFormStore>((set) => ({
  request: null,
  show: (request) => set({ request }),
  close: () => set({ request: null }),
}))
