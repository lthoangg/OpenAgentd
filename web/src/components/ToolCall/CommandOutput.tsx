/**
 * What a command printed, as the chat's shell card and the dock's command
 * tab show it: coloured by ``utils/output-highlight`` (errors, warnings,
 * passes, numbers, diff lines) with file paths linked where an opener is in
 * context. The text is tokenized once per change; React escapes it.
 */
import { memo, useCallback, useMemo } from 'react'

import { LinkifiedText } from '../FileRefLink'
import { sliceTokens, tokenizeOutput } from '@/utils/output-highlight'

export const CommandOutput = memo(function CommandOutput({ text }: { text: string }) {
  const tokens = useMemo(() => tokenizeOutput(text), [text])
  const renderText = useCallback(
    (piece: string, start: number) =>
      sliceTokens(tokens, start, start + piece.length).map((token, index) =>
        token.kind ? <span key={index} className={`out-${token.kind}`}>{token.value}</span> : token.value,
      ),
    [tokens],
  )
  return <LinkifiedText text={text} renderText={renderText} />
})
