import { describe, expect, it } from 'bun:test'
import { act, renderHook } from '@testing-library/react'
import { useSidebarHoldsRoom } from '@/components/Sidebar/useSidebarFrame'

// Step 6.6 (motion review): hiding the sidebar moved the chat header's
// sidebar buttons and title at once, while the chat body moved only after
// the panel's leave, so the chat reflowed twice. The header follows the
// column's room instead: on at once when shown, off once the leave is over.
describe('useSidebarHoldsRoom', () => {
  it('holds the room through the leave, then lets go with the column', async () => {
    const { result, rerender } = renderHook(({ shown }) => useSidebarHoldsRoom(shown), { initialProps: { shown: true } })
    expect(result.current).toBe(true)

    rerender({ shown: false })
    expect(result.current).toBe(true)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)) })
    expect(result.current).toBe(false)

    rerender({ shown: true })
    expect(result.current).toBe(true)
  })

  it('starts without room when the sidebar starts hidden', () => {
    const { result } = renderHook(() => useSidebarHoldsRoom(false))
    expect(result.current).toBe(false)
  })
})
