/**
 * A live work row whose step waits on an approval card says so instead of
 * "Working".
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'

import type { ContentBlock } from '@/api/types'
import { WorkSummaryRow } from '@/components/ReaderTurn'
import { useApprovalStore } from '@/stores/useApprovalStore'

const step = { id: 'b1', type: 'tool', toolName: 'shell', toolArgs: '{"command":"git push"}', toolCallId: 'c1' } as ContentBlock

beforeEach(() => useApprovalStore.setState({ open: {} }))
afterEach(cleanup)

describe('WorkSummaryRow while a step waits for approval', () => {
  it('reads Working until a card opens for one of its steps', () => {
    render(<WorkSummaryRow blocks={[step]} live currentStep={step}>steps</WorkSummaryRow>)
    expect(screen.getByText('Working')).toBeTruthy()
  })

  it('reads Waiting for approval while the card is open', () => {
    useApprovalStore.getState().requested({ approval_id: 'a1', session_id: 's1', tool_call_id: 'c1', tool: 'shell', subject: 'git push' })
    render(<WorkSummaryRow blocks={[step]} live currentStep={step}>steps</WorkSummaryRow>)
    expect(screen.getByText('Waiting for approval')).toBeTruthy()
    expect(screen.queryByText('Working')).toBeNull()
  })
})
