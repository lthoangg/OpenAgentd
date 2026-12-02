/**
 * A skill file the agent reads only after a safe repair (an unquoted `: `
 * in its description) shows as valid, with a lint note, not as broken.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'

const WARNING = 'Not standard YAML: quote values that contain \': \' (description: "…"). The agent reads it as is.'
const CONTENT = '---\nname: deploy\ndescription: Ship it safely: checks, push\n---\nDo.\n'

mock.module('@/queries', () => ({
  useSkillFilesQuery: () => ({
    data: { skills: [
      { name: 'deploy', description: 'Ship it safely: checks, push', valid: true, error: null, warning: WARNING, built_in: false, editable: true, source: 'project-agents' },
    ] },
    isLoading: false, isError: false, error: null, refetch: () => {},
  }),
  useSkillFileQuery: () => ({
    data: { name: 'deploy', path: '/p/.agents/skills/deploy/SKILL.md', content: CONTENT, description: 'Ship it safely: checks, push', error: null, warning: WARNING, editable: true, built_in: false, source: 'project-agents' },
    isLoading: false, isError: false, error: null, refetch: () => {},
  }),
  useUpdateSkillMutation: () => ({ mutateAsync: async () => ({}), isPending: false }),
  useDeleteSkillMutation: () => ({ mutateAsync: async () => {}, isPending: false }),
}))

const { SkillsListPage, skillSourceLabel } = await import('@/components/settings/pages/settings.skills')
const { SkillEditorPage } = await import('@/components/settings/pages/settings.skills.$name')

afterEach(cleanup)

describe('skillSourceLabel', () => {
  it('names the folder `npx skills add -g -a universal` writes', () => {
    expect(skillSourceLabel('global-universal', false)).toBe('From ~/.config/agents')
  })
})

describe('a skill with a lint warning', () => {
  it('is listed with its description and a lint note, not as invalid', () => {
    render(<SkillsListPage onSelect={() => {}} onNew={() => {}} />)
    expect(screen.getByText(/Ship it safely: checks, push/)).toBeTruthy()
    expect(screen.getByText(/Not standard YAML/)).toBeTruthy()
    expect(screen.queryByText('Invalid')).toBeNull()
  })

  it('says how to fix it in its editor', () => {
    render(<SkillEditorPage name="deploy" onBack={() => {}} />)
    expect(screen.getByText(WARNING)).toBeTruthy()
  })
})
