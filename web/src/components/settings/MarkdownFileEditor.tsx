/**
 * A Markdown file with a YAML header (an agent profile), edited as its text
 * with the syntax highlighted: the header as YAML, the rest as Markdown, in
 * the app's `th-*` colours (`utils/code-highlight`).
 *
 * A transparent textarea lies over the highlighted copy. Both sit in one
 * grid cell, wrap the same way and grow with the text, so the box around
 * them scrolls the two together and the caret stays over its letter. The
 * textarea keeps typing, selection, undo and the keyboard as they are.
 */
import type { Ref } from 'react'

import { cn } from '@/lib/utils'
import { tokenizeCode } from '@/utils/code-highlight'

/** The `---` header at the very top, through its closing `---` line. */
const HEADER = /^---\r?\n[\s\S]*?\r?\n---(?=\r?\n|$)/

/** What the copy and the textarea share, so they lay the text out alike. */
const LAYER = 'col-start-1 row-start-1 m-0 w-full min-w-0 border-0 px-4 py-3.5 font-mono leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]'

function Highlighted({ code, lang }: { code: string; lang: string }) {
  return tokenizeCode(code, lang).map((token, index) =>
    token.className ? (
      <span key={index} className={`th-token th-${token.className}`}>
        {token.value}
      </span>
    ) : (
      token.value
    ),
  )
}

export interface MarkdownFileEditorProps {
  value: string
  onChange: (text: string) => void
  readOnly?: boolean
  'aria-label': string
  /** The text size: `text-xs` beside a list, `text-code` full screen on a phone. */
  textClassName?: string
  className?: string
  textareaRef?: Ref<HTMLTextAreaElement>
}

export function MarkdownFileEditor({ value, onChange, readOnly = false, 'aria-label': ariaLabel, textClassName = 'text-xs', className, textareaRef }: MarkdownFileEditorProps) {
  const header = HEADER.exec(value)?.[0] ?? ''
  const body = value.slice(header.length)
  return (
    <div data-file-editor="" className={cn('min-h-0 flex-1 overflow-x-hidden overflow-y-auto', className)}>
      <div className="grid min-h-full">
        <pre aria-hidden="true" className={cn(LAYER, textClassName, 'pointer-events-none text-(--color-text)')}>
          {header && <Highlighted code={header} lang="yaml" />}
          <Highlighted code={body} lang="markdown" />
          {/* A last empty line still takes its height, as in the textarea. */}
          {'\n'}
        </pre>
        <textarea
          ref={textareaRef}
          aria-label={ariaLabel}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          readOnly={readOnly}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          className={cn(LAYER, textClassName, 'resize-none overflow-hidden bg-transparent text-transparent caret-(--color-text) outline-none selection:bg-(--color-fill-selected)')}
        />
      </div>
    </div>
  )
}
