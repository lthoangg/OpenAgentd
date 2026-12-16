/** ⌘K lists each skill that declares a form (a pick opens it) and the user's command files. */
import { describe, expect, it, mock } from 'bun:test'
import { act, renderHook } from '@testing-library/react'
import type { CommandSummary } from '@/api/types'

const form = { title: 'Release notes', fields: [{ id: 'since', label: 'Since tag', type: 'text' as const, required: true }] }
const listed: CommandSummary[] = [
  { name: 'notes', description: 'Draft notes', source: 'skill', form },
  { name: 'review', description: 'Review the diff', source: 'global-openagentd' },
  { name: 'lint', description: 'Lint it', source: 'skill' },
]
mock.module('@/queries/useCommandsQuery', () => ({ useCommandsQuery: () => ({ data: { commands: listed } }) }))

const { usePaletteSkillForms } = await import('@/components/AgentChatView/usePaletteSkillForms')
const { useSkillFormStore } = await import('@/stores/useSkillFormStore')
const { onComposerInsert } = await import('@/lib/composer/composer-insert')

describe('usePaletteSkillForms', () => {
  it('lists skills with a form and command files, never a plain skill, and opens the form on pick', () => {
    const { result } = renderHook(() => usePaletteSkillForms('/tmp/project'))
    expect(result.current.map((c) => [c.group, c.label, c.description])).toEqual([
      ['Skills', 'Release notes', 'Draft notes'],
      ['Your commands', '/review', 'Review the diff'],
    ])
    act(() => result.current[0].action())
    expect(useSkillFormStore.getState().request).toEqual({ name: 'notes', description: 'Draft notes', form })
    useSkillFormStore.setState({ request: null })
  })

  it('a command file puts /name in the message box', () => {
    const { result } = renderHook(() => usePaletteSkillForms('/tmp/project'))
    const typed: string[] = []
    const off = onComposerInsert((text) => typed.push(text))
    result.current[1].action()
    off()
    expect(typed).toEqual(['/review '])
  })
})
