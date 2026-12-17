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

const { skillSourceLabel } = await import('@/components/settings/pages/settings.skills')
const { SkillEditorPage } = await import('@/components/settings/pages/settings.skills.$name')

afterEach(cleanup)

describe('skillSourceLabel', () => {
  it('names the folder `npx skills add -g -a universal` writes', () => {
    expect(skillSourceLabel('global-universal', false)).toBe('From ~/.config/agents')
  })
})

describe('a skill with a lint warning', () => {
  it('says how to fix it in its editor', () => {
    render(<SkillEditorPage name="deploy" onBack={() => {}} />)
    expect(screen.getByText(WARNING)).toBeTruthy()
  })
})

describe('the skill editor', () => {
  it('says how to turn a skill off without deleting it', () => {
    render(<SkillEditorPage name="deploy" onBack={() => {}} />)
    expect(screen.getByText(/To turn it off without deleting it, add/).textContent).toContain(
      'disable-model-invocation: "true" and user-invocable: "false" under metadata:',
    )
  })
})
