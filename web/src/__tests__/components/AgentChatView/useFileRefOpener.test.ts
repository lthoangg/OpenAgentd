import { describe, expect, it, mock } from 'bun:test'
import { renderHook } from '@testing-library/react'

import { useFileRefOpener } from '@/components/AgentChatView/useFileRefOpener'

const WS = '/repo/project'

function openers() {
  return {
    handleFileRefOpen: mock(async (..._args: unknown[]) => {}),
    handleDiffOpen: mock(async (..._args: unknown[]) => {}),
    handleOpenPreview: mock((..._args: unknown[]) => {}),
    handleOpenAttachment: mock((..._args: unknown[]) => {}),
  }
}

describe('useFileRefOpener', () => {
  it('opens a linked .html page as a file, as it does any other', () => {
    const o = openers()
    const { result } = renderHook(() => useFileRefOpener(WS, true, o as never))
    result.current?.open({ path: 'docs/site.html' } as never)
    result.current?.open({ path: 'src/app.ts' } as never)
    expect(o.handleOpenPreview).not.toHaveBeenCalled()
    expect(o.handleFileRefOpen).toHaveBeenCalledTimes(2)
  })
})
