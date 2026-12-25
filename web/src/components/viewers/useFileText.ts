/**
 * Reads a text file for a view (the file tab's text, an attachment): the
 * read's state is ``file-text-state``, held here, with the read as its
 * effect. ``url`` ``null`` reads nothing (the text came with the item, or
 * the view shows something else). A new ``version`` (the file changed on
 * disk) reads again with the old text still shown; Retry reads again after
 * a failure. A read that was overtaken is dropped.
 */
import { useEffect, useReducer, useState } from 'react'

import { FILE_TEXT_LOADING, fileTextStep, type FileText } from './file-text-state'

export interface FileTextRead {
  fileContents: FileText
  /** Read again after a failure. */
  retry: () => void
}

const initialState = (text: string | null): FileText => (text === null ? FILE_TEXT_LOADING : { kind: 'shown', text })

export function useFileText({ url, version = '', initialText = null }: {
  url: string | null
  version?: string
  /** Text the view already has (an attachment that carries it): shown, never read. */
  initialText?: string | null
}): FileTextRead {
  const [fileContents, sendFileText] = useReducer(fileTextStep, initialText, initialState)
  // Bumped by Retry: the read effect runs again.
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (url === null) return
    let cancelled = false
    // Fetches directly (the `no-restricted-globals` exception in
    // `.oxlintrc.json`): callers pass attachment URLs that may be
    // `data:`/`blob:` URLs the browser made, not backend URLs; `src/api/`
    // owns backend URLs only.
    fetch(url)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.text()
      })
      .then((text) => {
        if (!cancelled) sendFileText({ type: 'loaded', text })
      })
      .catch((e) => {
        if (!cancelled) sendFileText({ type: 'failed', message: e instanceof Error ? e.message : String(e) })
      })
    return () => {
      cancelled = true
    }
  }, [url, version, attempt])

  const retry = () => {
    sendFileText({ type: 'retry' })
    setAttempt((n) => n + 1)
  }
  return { fileContents, retry }
}
