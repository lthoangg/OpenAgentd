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
  it('opens a linked .html page in the Preview tab, where it renders', () => {
    const o = openers()
    const { result } = renderHook(() => useFileRefOpener(WS, true, o as never))
    result.current?.open({ path: 'docs/site.html' } as never)
    expect(o.handleOpenPreview).toHaveBeenCalledWith({ kind: 'file', path: 'docs/site.html' })
    expect(o.handleFileRefOpen).not.toHaveBeenCalled()
  })

  it('opens the source for a link to a line of a page, and other files as files', () => {
    const o = openers()
    const { result } = renderHook(() => useFileRefOpener(WS, true, o as never))
    result.current?.open({ path: 'docs/site.html', line: 12 } as never)
    result.current?.open({ path: 'src/app.ts' } as never)
    expect(o.handleOpenPreview).not.toHaveBeenCalled()
    expect(o.handleFileRefOpen).toHaveBeenCalledTimes(2)
  })
})
