import { memo, useMemo } from 'react'

import { tokenizeCode } from '@/utils/code-highlight'

/**
 * Syntax-highlights a short code string in the given language (`shell`,
 * `ts`, `json`; see `utils/code-highlight`).
 *
 * Rendered inline inside a `<pre>`: a shell command after its `$ ` prompt in
 * the chat's shell row, the dock's command tab and the approval card; a
 * script's source. These strings are short, so tokens are rendered as React
 * elements rather than injected HTML: the text is escaped by React, and the
 * element count stays trivial. The `<pre>`'s text stays the code itself, so
 * copying gets it unchanged.
 */
export const HighlightedCode = memo(function HighlightedCode({ code, language }: { code: string; language: string }) {
  const highlighted = useMemo(
    () =>
      tokenizeCode(code, language).map((token, index) =>
        token.className ? (
          <span key={index} className={`th-token th-${token.className}`}>
            {token.value}
          </span>
        ) : (
          token.value
        ),
      ),
    [code, language],
  )

  return <code>{highlighted}</code>
})
