import { afterEach, describe, expect, it } from 'bun:test'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { ChangeEvent } from 'react'

import { useInputComposerAttachments } from '@/components/InputComposer/attachments'
import { MAX_TOTAL_ATTACHMENT_BYTES } from '@/components/InputComposer/files'
import { useToastStore } from '@/stores/useToastStore'

afterEach(() => {
  cleanup()
  useToastStore.setState({ toasts: [] })
})

/** A file that reports `size` without holding that many bytes. */
function fileOfSize(name: string, size: number): File {
  const file = new File(['x'], name, { type: 'text/plain' })
  Object.defineProperty(file, 'size', { value: size })
  return file
}

function picked(...files: File[]): ChangeEvent<HTMLInputElement> {
  return { currentTarget: { files, value: 'x' } } as unknown as ChangeEvent<HTMLInputElement>
}

describe('attachments picked together', () => {
  it('stop at the size budget as one batch, not each against an empty strip', () => {
    const third = Math.floor(MAX_TOTAL_ATTACHMENT_BYTES / 3) + 1
    const { result } = renderHook(() => useInputComposerAttachments({}))
    act(() => result.current.handleFileSelect(picked(fileOfSize('a.txt', third), fileOfSize('b.txt', third), fileOfSize('c.txt', third))))
    expect(result.current.files.map((f) => f.name)).toEqual(['a.txt', 'b.txt'])
    expect(useToastStore.getState().toasts[0]?.description).toContain('c.txt')
  })
})
