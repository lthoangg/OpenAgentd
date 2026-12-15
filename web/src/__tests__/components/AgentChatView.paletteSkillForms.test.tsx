/** ⌘K lists each skill that declares a form, and a pick opens it. */
import { describe, expect, it, mock } from 'bun:test'
import { act, renderHook } from '@testing-library/react'
import type { CommandSummary } from '@/api/types'

const form = { title: 'Release notes', fields: [{ id: 'since', label: 'Since tag', type: 'text' as const, required: true }] }
const listed: CommandSummary[] = [
  { name: 'notes', description: 'Draft notes', source: 'skill', form },
  { name: 'review', description: 'Review the diff', source: 'global-openagentd' },
]
mock.module('@/queries/useCommandsQuery', () => ({ useCommandsQuery: () => ({ data: { commands: listed } }) }))

const { usePaletteSkillForms } = await import('@/components/AgentChatView/usePaletteSkillForms')
const { useSkillFormStore } = await import('@/stores/useSkillFormStore')

describe('usePaletteSkillForms', () => {
  it('lists only skills with a form, in the Skills group, and opens the form on pick', () => {
    const { result } = renderHook(() => usePaletteSkillForms('/tmp/project'))
    expect(result.current.map((c) => [c.group, c.label, c.description])).toEqual([['Skills', 'Release notes', 'Draft notes']])
    act(() => result.current[0].action())
    expect(useSkillFormStore.getState().request).toEqual({ name: 'notes', description: 'Draft notes', form })
    useSkillFormStore.setState({ request: null })
  })
})
