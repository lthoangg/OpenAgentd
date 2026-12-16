/**
 * The palette's Skills group: each skill that declares a form, which a pick
 * opens (`components/onboard/SkillForm`). And Your commands: each of the
 * user's command files, which a pick puts in the message box as `/name `.
 */
import { useMemo } from 'react'
import { useCommandsQuery } from '@/queries/useCommandsQuery'
import { requestComposerInsert } from '@/lib/composer/composer-insert'
import { useSkillFormStore } from '@/stores/useSkillFormStore'
import type { Command } from '../CommandPalette'

export function usePaletteSkillForms(workspace: string | null): Command[] {
  const { data } = useCommandsQuery(workspace)
  return useMemo(() => (data?.commands ?? []).flatMap((c): Command[] => {
    const form = c.form
    if (!form && c.source !== 'skill') {
      return [{
        id: `command-file:${c.name}`,
        group: 'Your commands',
        label: `/${c.name}`,
        description: c.description || `Puts /${c.name} in the message box`,
        keywords: `${c.name} command slash`,
        action: () => requestComposerInsert(`/${c.name} `),
      }]
    }
    if (!form) return []
    return [{
      id: `skill-form:${c.name}`,
      group: 'Skills',
      label: form.title ?? `/${c.name}`,
      description: c.description,
      keywords: `${c.name} skill form`,
      action: () => useSkillFormStore.getState().show({ name: c.name, description: c.description, form }),
    }]
  }), [data])
}
