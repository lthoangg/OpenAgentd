/**
 * A phone's canvas bar: ‹ Chat, the chat's title over "Canvas · <tab>" (with
 * the tab's status where it has one: the plan's), the "+", and a slot where
 * the open tab puts its own actions (the plan's ⋯).
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'
import { PhoneReviewBar } from '@/components/WorkspacePanel/PhoneReviewBar'

afterEach(cleanup)

describe('PhoneReviewBar', () => {
  it("says the open tab and its status under the chat's title", () => {
    render(<PhoneReviewBar phone items={[]} stripShown={false} chatTitle="Ship it" tabTitle="Plan" tabStatus="rev 2 · Needs you" />)
    expect(screen.getByText('Canvas · Plan · rev 2 · Needs you')).toBeTruthy()
  })

  it('hands its actions slot to the open tab', () => {
    const onSlot = mock((..._args: unknown[]) => {})
    render(<PhoneReviewBar phone items={[]} stripShown={false} chatTitle="Ship it" tabTitle="Plan" onActionsSlot={onSlot} />)
    const slot = onSlot.mock.calls.map(([node]) => node).find(Boolean) as HTMLElement | undefined
    expect(slot).toBeDefined()
    expect(document.body.contains(slot ?? null)).toBe(true)
  })
})
