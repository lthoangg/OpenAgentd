import { useRef } from 'react'
import { TerminalSquare } from 'lucide-react'

import { isShellLanguage, requestTerminalRun, useTerminalRunAvailable } from '@/lib/terminal-run'
import { useClippedEnd } from '@/hooks/use-clipped-end'
import { COPY_BUTTON_CLASS, CopyButton } from '@/components/ui/copy-button'

interface CodeBlockProps {
  children: React.ReactNode
  language?: string
  rawText: string
  /** False while the block is still being written: a half command must not run. */
  runnable?: boolean
}

const RUN_LABEL = 'Run in terminal'

/**
 * Runs a shell block's command in the workspace's terminal (the Review dock
 * shows it). Only where a terminal exists, so it renders nothing otherwise.
 */
function RunInTerminalButton({ command }: { command: string }) {
  const available = useTerminalRunAvailable()
  if (!available || command.trim() === '') return null
  return (
    <button
      type="button"
      aria-label={RUN_LABEL}
      title={RUN_LABEL}
      onClick={(event) => {
        event.stopPropagation()
        requestTerminalRun(command)
      }}
      className={COPY_BUTTON_CLASS}
    >
      <TerminalSquare size={16} aria-hidden />
    </button>
  )
}

/**
 * Code in a reply: one block on the wash, every character as written. A mouse
 * finds Copy (and Run, for a shell block) over its corner on hover or focus;
 * touch has no hover, so there the language and the buttons sit in a row above.
 */
export function CodeBlock({ children, language, rawText, runnable = true }: CodeBlockProps) {
  const preRef = useRef<HTMLPreElement>(null)
  useClippedEnd(preRef)
  return (
    <div data-slot="code-block" className="group/code relative overflow-hidden rounded-control bg-(--bg-key)">
      <div
        data-copy-skip=""
        className="absolute top-1 right-1 z-1 flex select-none items-center rounded-md bg-(--bg-key) opacity-0 transition-opacity duration-(--motion-instant) group-hover/code:opacity-100 focus-within:opacity-100 pointer-coarse:static pointer-coarse:justify-between pointer-coarse:pr-1 pointer-coarse:pl-3 pointer-coarse:opacity-100"
      >
        <span className="hidden text-xs text-(--color-text-muted) pointer-coarse:inline">{language || 'text'}</span>
        <span className="flex shrink-0 items-center">
          {runnable && isShellLanguage(language) && <RunInTerminalButton command={rawText} />}
          <CopyButton label="Copy code" text={rawText} />
        </span>
      </div>
      <pre
        ref={preRef}
        role="group"
        aria-label={language ? `Code, ${language}` : 'Code'}
        className="overflow-auto px-4 py-3 font-mono text-xs phone:text-subhead leading-relaxed text-(--color-text) pointer-coarse:px-3 pointer-coarse:pt-0"
      >
        <code>{children}</code>
      </pre>
    </div>
  )
}
