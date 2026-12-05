/**
 * The Agents page is the editor of the one agent, called Default agent (not
 * its file, "code"); it has no list and nothing to delete. The skill editor
 * deletes from one "Delete <thing>" row at its bottom.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'

mock.module('@/components/settings/AgentForm', () => ({ AgentForm: () => <div>form</div> }))
mock.module('@/components/SessionTools', () => ({ SessionTools: () => null }))
mock.module('@/queries/useAgentsQuery', () => ({ useAgentsQuery: () => ({ data: undefined }) }))

const AGENT = (name: string) => ({ name, path: `/cfg/agents/${name}.md`, content: `---\nname: ${name}\n---\nHi\n`, config: { tools: [] } })
mock.module('@/queries', () => ({
  useCodeAgentQuery: () => ({ data: AGENT('code'), isLoading: false, isError: false, error: null, refetch: () => {} }),
  useUpdateAgentMutation: () => ({ mutateAsync: async () => ({}), isPending: false }),
  useSkillFileQuery: () => ({
    data: { name: 'mine', path: '/cfg/skills/mine/SKILL.md', content: '---\nname: mine\ndescription: x\n---\nDo.\n', editable: true, built_in: false },
    isLoading: false, isError: false, error: null, refetch: () => {},
  }),
  useUpdateSkillMutation: () => ({ mutateAsync: async () => ({}), isPending: false }),
  useDeleteSkillMutation: () => ({ mutateAsync: async () => {}, isPending: false }),
}))

const { AgentEditorPage } = await import('@/components/settings/pages/settings.agents')
const { SkillEditorPage } = await import('@/components/settings/pages/settings.skills.$name')
const { mobileBackTarget, parentSection } = await import('@/components/settings/sections')

afterEach(cleanup)

describe('the default agent', () => {
  it('is the page itself, titled Default agent, with no list, no Back and no Delete', () => {
    render(<AgentEditorPage />)
    expect(screen.getByText('Default agent')).toBeTruthy()
    expect(screen.queryByText('code')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Back to list' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete…' })).toBeNull()
    expect(document.querySelector('[data-editor-delete]')).toBeNull()
    expect(screen.queryByText(/profile/i)).toBeNull()
  })

  it('is a top-level section: the phone Back button returns to the section list', () => {
    expect(parentSection('agents')).toBe('agents')
    expect(mobileBackTarget('agents')).toBe('index')
  })
})

describe('one Delete row at the bottom of the skill editor', () => {
  it('for a skill', () => {
    const { container } = render(<SkillEditorPage name="mine" onBack={() => {}} />)
    const row = container.querySelector('[data-editor-delete]') as HTMLElement
    expect(row).not.toBeNull()
    expect(row.textContent).toContain('Delete skill')
    expect(row.querySelector('button')?.textContent).toBe('Delete…')
  })
})
