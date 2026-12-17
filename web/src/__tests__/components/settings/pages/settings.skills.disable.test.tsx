/**
 * A skill's editor switches it off for this app from its own Enabled row,
 * outside the Delete row: the state is the switch's side, so "on" is the
 * skill being available. A built-in gets the switch too, and a file that
 * hides the skill from every tool says so.
 */
import '@testing-library/jest-dom'

import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

const CONTENT = '---\nname: self-healing\ndescription: Fix what breaks\n---\nDo.\n'

let skill: Record<string, unknown> = {}
const setDisabled = mock(async () => ({}))

mock.module('@/queries', () => ({
  useSkillFileQuery: () => ({ data: skill, isLoading: false, isError: false, error: null, refetch: () => {} }),
  useUpdateSkillMutation: () => ({ mutateAsync: async () => ({}), isPending: false }),
  useDeleteSkillMutation: () => ({ mutateAsync: async () => {}, isPending: false }),
  useSetSkillDisabledMutation: () => ({ mutateAsync: setDisabled, isPending: false }),
}))

const { SkillEditorPage } = await import('@/components/settings/pages/settings.skills.$name')

const detail = (over: Record<string, unknown> = {}) => ({
  name: 'self-healing',
  path: '/cache/skills/self-healing/SKILL.md',
  content: CONTENT,
  description: 'Fix what breaks',
  error: null,
  built_in: true,
  editable: false,
  source: 'builtin',
  disabled: false,
  model_invocable: true,
  plugin: null,
  ...over,
})

beforeEach(() => {
  setDisabled.mockClear()
})

afterEach(cleanup)

describe('the Enabled row', () => {
  it('is on for a skill this app shows its agents, a built-in included', () => {
    skill = detail()
    render(<SkillEditorPage name="self-healing" onBack={() => {}} />)
    const toggle = screen.getByRole('switch', { name: 'Turn off self-healing' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText(/Off hides it from this app's agents from your next message/)).toBeInTheDocument()
    // A built-in has no Delete row: the switch is the only control that quiets it.
    expect(document.querySelector('[data-editor-delete]')).toBeNull()
  })

  it('is off for a disabled skill, and turning it on writes disabled: false', async () => {
    skill = detail({ disabled: true })
    render(<SkillEditorPage name="self-healing" onBack={() => {}} />)
    const toggle = screen.getByRole('switch', { name: 'Turn on self-healing' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)
    expect(setDisabled).toHaveBeenCalledWith({ name: 'self-healing', disabled: false })
  })

  it('sits outside the Delete row of a skill the user owns', () => {
    skill = detail({ built_in: false, editable: true, source: 'global-openagentd' })
    render(<SkillEditorPage name="self-healing" onBack={() => {}} />)
    const toggle = screen.getByRole('switch', { name: 'Turn off self-healing' })
    expect(toggle.closest('[data-editor-delete]')).toBeNull()
    expect(document.querySelector('[data-editor-delete]')).toBeInTheDocument()
  })

  it('says when the file hides the skill from every tool', () => {
    skill = detail({ model_invocable: false })
    render(<SkillEditorPage name="self-healing" onBack={() => {}} />)
    expect(screen.getByText(/other tools hide it too/)).toBeInTheDocument()
  })
})
