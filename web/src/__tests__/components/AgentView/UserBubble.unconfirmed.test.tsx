/**
 * A sent message whose POST has had no answer after 5 s says so on its own
 * row ("Not sent yet"); the server answering clears it, and a failed send
 * keeps the behaviour it has now (the store tests cover that).
 */
import '@testing-library/jest-dom'
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

import { UserBubble } from '@/components/AgentView/UserBubble'
import { AgentView } from '@/components/AgentView'

afterEach(cleanup)

describe('UserBubble: not sent yet', () => {
  it('says so on the prompt row while the server has not answered', () => {
    render(<UserBubble content="Fix the build" unconfirmed />)
    expect(screen.getByText('Not sent yet')).toBeTruthy()
  })

  it('says nothing once the server has answered', () => {
    render(<UserBubble content="Fix the build" />)
    expect(screen.queryByText('Not sent yet')).toBeNull()
  })
})

describe('the transcript passes the mark through', () => {
  it('renders a user block marked unconfirmed with the notice', () => {
    render(
      <AgentView
        blocks={[{ id: 'u1', type: 'user', content: 'Fix the build', extra: { unconfirmed: true } }]}
        currentBlocks={[]}
        isWorking={false}
      />,
    )
    expect(screen.getByText('Not sent yet')).toBeTruthy()
  })
})
