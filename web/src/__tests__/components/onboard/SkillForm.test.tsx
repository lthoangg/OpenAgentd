/**
 * A skill's form: each field type, Send waits for the required answers, and
 * the message is `/name` and a `- Label: answer` line per answer.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import type { SkillFormSpec } from '@/api/types'

const sendMessage = mock(async (..._args: unknown[]) => true)
mock.module('@/stores/useAgentStore', () => ({
  useAgentStore: {
    getState: () => ({ sessionId: 's1', sendMessage, sessionModel: '', sessionThinkingLevel: '', sessionFastMode: false }),
    setState: () => {},
  },
}))

const { SkillForm, skillFormMessage } = await import('@/components/onboard/SkillForm')
const { useSkillFormStore } = await import('@/stores/useSkillFormStore')

const form: SkillFormSpec = {
  title: 'Release notes',
  submit: 'Draft',
  fields: [
    { id: 'since', label: 'Since tag', type: 'text', required: true, placeholder: 'v1.2.0' },
    { id: 'notes', label: 'Extra notes', type: 'text-long', required: false },
    { id: 'tone', label: 'Tone', type: 'choice', options: ['Plain', 'Upbeat'], default: 'Plain', required: false },
    { id: 'breaking', label: 'Breaking only', type: 'toggle', required: false },
  ],
}

beforeEach(() => {
  sendMessage.mockClear()
  act(() => useSkillFormStore.getState().show({ name: 'notes', description: 'Draft notes', form }))
})
afterEach(() => {
  cleanup()
  useSkillFormStore.setState({ request: null })
})

const draft = () => screen.getByRole('button', { name: 'Draft' }) as HTMLButtonElement

describe('SkillForm', () => {
  it('shows the fields, and Send waits for the required answer', () => {
    render(<SkillForm workspace="/tmp/project" />)
    expect(screen.getByRole('dialog', { name: 'Release notes' })).toBeTruthy()
    // The form has a title of its own: the skill's description would say it again.
    expect(screen.queryByText('Draft notes')).toBeNull()
    expect((screen.getByLabelText(/Since tag/) as HTMLInputElement).placeholder).toBe('v1.2.0')
    expect(screen.getByRole('radio', { name: 'Plain' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('switch', { name: 'Breaking only' }).getAttribute('aria-checked')).toBe('false')
    expect(draft().disabled).toBe(true)
    fireEvent.change(screen.getByLabelText(/Since tag/), { target: { value: '  ' } })
    expect(draft().disabled).toBe(true)
  })

  it('sends /name and a line per answer, then closes', () => {
    render(<SkillForm workspace="/tmp/project" />)
    fireEvent.change(screen.getByLabelText(/Since tag/), { target: { value: 'v1.2.0' } })
    fireEvent.change(screen.getByLabelText('Extra notes'), { target: { value: 'two\nlines' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Upbeat' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Breaking only' }))
    fireEvent.click(draft())
    expect(sendMessage.mock.calls[0][0]).toBe('/notes\n- Since tag: v1.2.0\n- Extra notes: two lines\n- Tone: Upbeat\n- Breaking only: Yes')
    expect(useSkillFormStore.getState().request).toBeNull()
  })

  it('Cancel closes without sending, and runs the opener\'s cancel', () => {
    const onCancel = mock(() => {})
    act(() => useSkillFormStore.getState().show({ name: 'notes', description: 'Draft notes', form, onCancel }))
    render(<SkillForm workspace="/tmp/project" />)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(sendMessage).not.toHaveBeenCalled()
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(useSkillFormStore.getState().request).toBeNull()
  })

  it('Send does not run the opener\'s cancel', () => {
    const onCancel = mock(() => {})
    act(() => useSkillFormStore.getState().show({ name: 'notes', description: 'Draft notes', form, onCancel }))
    render(<SkillForm workspace="/tmp/project" />)
    fireEvent.change(screen.getByLabelText(/Since tag/), { target: { value: 'v1' } })
    fireEvent.click(draft())
    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('a select starts on its placeholder and shows the option picked', () => {
    const form: SkillFormSpec = { fields: [{ id: 'who', label: 'Audience', type: 'select', options: ['Users', 'Both'], required: false, placeholder: 'Pick one' }] }
    act(() => useSkillFormStore.getState().show({ name: 'a', description: '', form }))
    render(<SkillForm workspace="/tmp/project" />)
    const trigger = screen.getByRole('button', { name: 'Audience' })
    expect(trigger.textContent).toBe('Pick one')
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('option', { name: 'Both' }))
    expect(trigger.textContent).toBe('Both')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(sendMessage.mock.calls[0][0]).toBe('/a\n- Audience: Both')
  })
})

describe('skillFormMessage', () => {
  it('answers a toggle Yes or No, drops empty answers, and sends a plugin skill as plugin:skill', () => {
    expect(skillFormMessage('kit/notes', form, { since: 'v1', notes: '', tone: 'Plain', breaking: false }))
      .toBe('/kit:notes\n- Since tag: v1\n- Tone: Plain\n- Breaking only: No')
  })
})
