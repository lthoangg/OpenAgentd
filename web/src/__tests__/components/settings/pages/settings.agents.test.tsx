import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))
mock.module('@/queries', () => ({
  useCodeAgentQuery: () => ({ data: undefined, isLoading: false, isError: true, error: new Error('agent not found'), refetch: () => {} }),
  useUpdateAgentMutation: () => ({ mutateAsync: async () => ({}), isPending: false }),
}))

import { AgentEditorPage } from '@/components/settings/pages/settings.agents'

afterEach(cleanup)

describe('AgentEditorPage — load failure', () => {
  it('shows the error message without the "Error:" type prefix', () => {
    render(<AgentEditorPage />)

    expect(screen.getByText("Couldn't load Default agent")).toBeTruthy()
    expect(screen.getByText('agent not found')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(screen.queryByText(/Error: agent not found/)).toBeNull()
  })
})
