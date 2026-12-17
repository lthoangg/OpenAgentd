/**
 * The Tools page is a top-level section with nothing to edit or delete. The
 * skill editor deletes from one "Delete <thing>" row at its bottom.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'

mock.module('@/queries', () => ({
  useRegistryQuery: () => ({ data: { tools: [{ name: 'read', description: 'Read a file.' }], skills: [], providers: [], models: [] }, isLoading: false, isError: false, isPlaceholderData: false, refetch: () => {} }),
  useSkillFileQuery: () => ({
    data: { name: 'mine', path: '/cfg/skills/mine/SKILL.md', content: '---\nname: mine\ndescription: x\n---\nDo.\n', editable: true, built_in: false, disabled: false, model_invocable: true },
    isLoading: false, isError: false, error: null, refetch: () => {},
  }),
  useUpdateSkillMutation: () => ({ mutateAsync: async () => ({}), isPending: false }),
  useDeleteSkillMutation: () => ({ mutateAsync: async () => {}, isPending: false }),
  useSetSkillDisabledMutation: () => ({ mutateAsync: async () => ({ name: 'mine', disabled: true }), isPending: false }),
}))
mock.module('@/queries/useLspSettingsQuery', () => ({
  useLspSettingsQuery: () => ({ data: { enabled: true } }),
  useUpdateLspSettingsMutation: () => ({ mutate: () => {}, isPending: false }),
}))

const { ToolsSettingsPage } = await import('@/components/settings/pages/settings.tools')
const { SkillEditorPage } = await import('@/components/settings/pages/settings.skills.$name')
const { mobileBackTarget, parentSection } = await import('@/components/settings/sections')

afterEach(cleanup)

describe('the Tools page', () => {
  it('has no list to pick from, no Back and no Delete', () => {
    render(<ToolsSettingsPage />)
    expect(screen.getByText('read')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Back to / })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete…' })).toBeNull()
    expect(document.querySelector('[data-editor-delete]')).toBeNull()
  })

  it('is a page of its own: the phone Back button returns to the list of pages', () => {
    expect(parentSection('tools')).toBe('tools')
    expect(mobileBackTarget('tools')).toBe('index')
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
