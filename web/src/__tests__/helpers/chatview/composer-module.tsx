/**
 * `@/components/composer/Composer` as a stub for the chat view tests: its
 * ref is the given handle, and it draws `view(props)`, nothing by default.
 */
import { forwardRef, useImperativeHandle, type ReactNode } from 'react'

export type ComposerStubProps = {
  onSubmit: (content: string, files?: File[], mentions?: string[]) => void | Promise<void>
  [prop: string]: unknown
}

export function composerModule(handle: object, view: (props: ComposerStubProps) => ReactNode = () => null) {
  return {
    Composer: forwardRef<object, ComposerStubProps>(function ComposerMock(props, ref) {
      useImperativeHandle(ref, () => handle)
      return <>{view(props as ComposerStubProps)}</>
    }),
  }
}

/** A composer that is one button sending `content`, as a submit does. */
export const submitsOnClick = (content: string) => ({ onSubmit }: ComposerStubProps) => (
  <button type="button" onClick={() => void onSubmit(content)}>
    submit
  </button>
)
