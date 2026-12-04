import { memo, useMemo } from 'react'

import { tokenizeCode } from '@/utils/code-highlight'

/**
 * Syntax-highlights a shell command string.
 *
 * Rendered inline inside a `<pre>` terminal block — sits right after the
 * `$ ` prompt, in the chat's shell row and the dock's command tab. Commands
 * are short, so tokens are rendered as React elements rather than injected
 * HTML — the text is escaped by React, and the element count stays trivial.
 */
export const ShellCommand = memo(function ShellCommand({ command }: { command: string }) {
  const highlighted = useMemo(
    () =>
      tokenizeCode(command, 'shell').map((token, index) =>
        token.className ? (
          <span key={index} className={`th-token th-${token.className}`}>
            {token.value}
          </span>
        ) : (
          token.value
        ),
      ),
    [command],
  )

  return <code>{highlighted}</code>
})
