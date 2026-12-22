/** A composer handle whose methods do nothing unless a test passes its own. */
import { createRef, type RefObject } from 'react'
import type { InputComposerHandle } from '@/components/InputComposer'

export function composerHandle(overrides: Partial<InputComposerHandle> = {}): InputComposerHandle {
  return {
    focus: () => {},
    setValue: () => {},
    appendValue: () => {},
    insertText: () => {},
    setFiles: () => {},
    addFiles: () => {},
    restoreLastSubmission: () => {},
    isEmpty: () => true,
    addDesignFeedback: () => {},
    addPlanComments: () => {},
    ...overrides,
  }
}

/** `composerHandle(overrides)` in a ref, as `inputRef` props take it. */
export function composerRef(overrides: Partial<InputComposerHandle> = {}): RefObject<InputComposerHandle | null> {
  const ref = createRef<InputComposerHandle>()
  ref.current = composerHandle(overrides)
  return ref
}
