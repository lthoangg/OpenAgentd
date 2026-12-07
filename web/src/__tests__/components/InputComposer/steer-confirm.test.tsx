/**
 * Steering while a question waits: a typed message sent over the agent's
 * open question asks once before replacing it. Send delivers it; Cancel
 * keeps the question and gives the draft back.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { useRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => false }))

const { InputComposer } = await import('@/components/InputComposer')
const { useSteerConfirm } = await import('@/components/InputComposer/steer-confirm')
type Handle = import('@/components/InputComposer').InputComposerHandle

afterEach(cleanup)

function Harness({ waits, deliver, giveBack }: {
  waits: () => boolean
  deliver: (content: string) => void
  giveBack: (content: string) => void
}) {
  const ref = useRef<Handle | null>(null)
  const steer = useSteerConfirm<string>({
    waits,
    deliver,
    giveBack: (content) => {
      ref.current?.setValue(content)
      giveBack(content)
    },
  })
  return (
    <>
      {steer.dialog}
      <InputComposer ref={ref} onSubmit={(content) => { void steer.submit(content) }} />
    </>
  )
}

function typeAndSend(text: string) {
  const box = screen.getByRole('textbox')
  fireEvent.change(box, { target: { value: text } })
  fireEvent.keyDown(box, { key: 'Enter' })
}

describe('steering while a question waits', () => {
  it('sends straight away when no question waits', async () => {
    const delivered: string[] = []
    render(<Harness waits={() => false} deliver={(c) => { delivered.push(c) }} giveBack={() => {}} />)
    typeAndSend('go on')
    await waitFor(() => expect(delivered).toEqual(['go on']))
    expect(screen.queryByText('Replace the question?')).toBeNull()
  })

  it('typing then sending asks once, and Replace question delivers the message', async () => {
    const delivered: string[] = []
    render(<Harness waits={() => true} deliver={(c) => { delivered.push(c) }} giveBack={() => {}} />)
    typeAndSend('use the other file')
    expect(await screen.findAllByText('Replace the question?')).toHaveLength(1)
    expect(delivered).toEqual([])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Replace question' })) })
    await waitFor(() => expect(delivered).toEqual(['use the other file']))
    await waitFor(() => expect(screen.queryByText('Replace the question?')).toBeNull())
  })

  it('Cancel keeps the question and gives the draft back', async () => {
    const delivered: string[] = []
    const givenBack: string[] = []
    render(<Harness waits={() => true} deliver={(c) => { delivered.push(c) }} giveBack={(c) => { givenBack.push(c) }} />)
    typeAndSend('use the other file')
    await screen.findByText('Replace the question?')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })) })
    expect(delivered).toEqual([])
    expect(givenBack).toEqual(['use the other file'])
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('use the other file')
  })
})
