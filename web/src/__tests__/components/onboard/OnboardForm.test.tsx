/**
 * The /onboard form: a dialog on desktop, Send waits for an answer, and the
 * message it sends is `/onboard` and a line per answer.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const agentState: { sessionId: string | null; accepts: boolean } = { sessionId: null, accepts: true }
// The server's answer to the send: a new session gets its id once accepted.
const sendMessage = mock(async (..._args: unknown[]) => {
  if (agentState.accepts) agentState.sessionId ??= 'new-session'
  return agentState.accepts
})
const setState = mock((_patch: unknown) => {})
mock.module('@/stores/useAgentStore', () => ({
  useAgentStore: {
    getState: () => ({ ...agentState, sendMessage, sessionModel: '', sessionThinkingLevel: '', sessionFastMode: false }),
    setState,
  },
}))
const updateSessionTitle = mock(async (...args: unknown[]) => ({ id: args[0], title: args[1] }))
mock.module('@/api/client', () => ({ updateSessionTitle, pauseSessionGoal: async () => {} }))

const { OnboardForm } = await import('@/components/onboard/OnboardForm')
const { useOnboardStore } = await import('@/stores/useOnboardStore')

const realLanguage = Object.getOwnPropertyDescriptor(window.navigator, 'language')

beforeEach(() => {
  sendMessage.mockClear()
  updateSessionTitle.mockClear()
  agentState.sessionId = null
  agentState.accepts = true
  Object.defineProperty(window.navigator, 'language', { value: 'en-US', configurable: true })
  useOnboardStore.setState({ open: true, sent: false })
})
afterEach(() => {
  cleanup()
  if (realLanguage) Object.defineProperty(window.navigator, 'language', realLanguage)
})

const send = () => screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

describe('OnboardForm', () => {
  it('asks the five questions, with the browser language filled in and no reply style chosen', () => {
    render(<OnboardForm workspace="/tmp/project" />)
    expect(screen.getByRole('dialog', { name: 'Tell the agent about you' })).toBeTruthy()
    expect((screen.getByLabelText('What should I call you?') as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText('What do you work on?') as HTMLInputElement).placeholder).toBe('Backend engineer, mostly Rust')
    expect((screen.getByLabelText('Which language should I reply in?') as HTMLInputElement).value).toBe('English')
    const styles = screen.getAllByRole('radio')
    expect(styles.map((radio) => radio.textContent)).toEqual(['Short', 'Balanced', 'Detailed'])
    expect(styles.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false'])
    expect(screen.getByLabelText('Anything I should always do or never do?')).toBeTruthy()
  })

  it('keeps Send off until a field differs from where it started: the language alone does not count', () => {
    render(<OnboardForm workspace="/tmp/project" />)
    expect(send().disabled).toBe(true)
    type('Which language should I reply in?', 'English ')
    expect(send().disabled).toBe(true)
    type('Which language should I reply in?', 'Vietnamese')
    expect(send().disabled).toBe(false)
    type('Which language should I reply in?', '')
    expect(send().disabled).toBe(true)
    type('What should I call you?', 'Alex')
    expect(send().disabled).toBe(false)
  })

  it('sends /onboard with every answer, closes, and sends nothing before that', async () => {
    render(<OnboardForm workspace="/tmp/project" />)
    type('What should I call you?', 'Alex')
    type('What do you work on?', 'Backend engineer, mostly Rust')
    fireEvent.click(screen.getByRole('radio', { name: 'Short' }))
    type('Anything I should always do or never do?', "Run the tests before saying it's done.\nNever push.")
    expect(sendMessage).not.toHaveBeenCalled()
    fireEvent.click(send())
    expect(sendMessage).toHaveBeenCalledTimes(1)
    const [content, files, options] = sendMessage.mock.calls[0] as [string, unknown, { workspace: string }]
    expect(content).toBe([
      '/onboard',
      '- Call me: Alex',
      '- Work: Backend engineer, mostly Rust',
      '- Reply in: English',
      '- Replies: short',
      "- Always/never: Run the tests before saying it's done. Never push.",
    ].join('\n'))
    expect(files).toBeUndefined()
    expect(options.workspace).toBe('/tmp/project')
    expect(useOnboardStore.getState().open).toBe(false)
    await waitFor(() => expect(useOnboardStore.getState().sent).toBe(true))
  })

  it('titles the session it starts "About you"', async () => {
    render(<OnboardForm workspace="/tmp/project" />)
    type('What should I call you?', 'Alex')
    fireEvent.click(send())
    await waitFor(() => expect(updateSessionTitle).toHaveBeenCalledTimes(1))
    expect(updateSessionTitle).toHaveBeenCalledWith('new-session', 'About you')
  })

  it('leaves the title of a session that already exists', async () => {
    agentState.sessionId = 'old-session'
    render(<OnboardForm workspace="/tmp/project" />)
    type('What should I call you?', 'Alex')
    fireEvent.click(send())
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1))
    await act(async () => { await Promise.resolve() })
    expect(updateSessionTitle).not.toHaveBeenCalled()
  })

  it('leaves the title and `sent` alone when the server refuses the send', async () => {
    agentState.accepts = false
    render(<OnboardForm workspace="/tmp/project" />)
    type('What should I call you?', 'Alex')
    fireEvent.click(send())
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1))
    await act(async () => { await Promise.resolve() })
    expect(updateSessionTitle).not.toHaveBeenCalled()
    expect(useOnboardStore.getState().sent).toBe(false)
  })

  it('leaves out the lines nobody answered', () => {
    render(<OnboardForm workspace="/tmp/project" />)
    type('Which language should I reply in?', '')
    fireEvent.click(screen.getByRole('radio', { name: 'Detailed' }))
    fireEvent.click(send())
    expect(sendMessage.mock.calls[0][0]).toBe('/onboard\n- Replies: detailed')
  })

  it('sends on Enter in a field, and Cancel closes without sending', () => {
    const { unmount } = render(<OnboardForm workspace="/tmp/project" />)
    type('What should I call you?', 'Alex')
    fireEvent.submit(screen.getByLabelText('What should I call you?').closest('form')!)
    expect(sendMessage.mock.calls[0][0]).toBe('/onboard\n- Call me: Alex\n- Reply in: English')
    unmount()

    sendMessage.mockClear()
    useOnboardStore.setState({ open: true, sent: false })
    render(<OnboardForm workspace="/tmp/project" />)
    type('What should I call you?', 'Alex')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(sendMessage).not.toHaveBeenCalled()
    expect(useOnboardStore.getState().open).toBe(false)
    expect(useOnboardStore.getState().sent).toBe(false)
  })

  it('starts empty each time it opens', async () => {
    render(<OnboardForm workspace="/tmp/project" />)
    type('What should I call you?', 'Alex')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 250)) })
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => { useOnboardStore.getState().show() })
    expect((screen.getByLabelText('What should I call you?') as HTMLInputElement).value).toBe('')
  })
})
