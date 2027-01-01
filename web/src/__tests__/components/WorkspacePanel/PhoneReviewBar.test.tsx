/**
 * A phone's canvas bar: ‹ Chat, the chat's title over "Canvas" (with
 * the open tab's status where it has one: the plan's), the "+", and a slot where
 * the open tab puts its own actions (the plan's ⋯).
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'
import { PhoneReviewBar } from '@/components/WorkspacePanel/PhoneReviewBar'

afterEach(cleanup)

describe('PhoneReviewBar', () => {
  it("says Canvas and the open tab's status under the chat's title", () => {
    render(<PhoneReviewBar phone items={[]} stripShown={false} chatTitle="Ship it" tabStatus="revision 2" />)
    expect(screen.getByText('Canvas, revision 2')).toBeTruthy()
  })

  it('hands its actions slot to the open tab', () => {
    const onSlot = mock((..._args: unknown[]) => {})
    render(<PhoneReviewBar phone items={[]} stripShown={false} chatTitle="Ship it" onActionsSlot={onSlot} />)
    const slot = onSlot.mock.calls.map(([node]) => node).find(Boolean) as HTMLElement | undefined
    expect(slot).toBeDefined()
    expect(document.body.contains(slot ?? null)).toBe(true)
  })
})
