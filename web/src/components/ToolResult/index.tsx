/**
 * Rich tool result renderers: this file picks one; each tool's renderer
 * lives in its own file beside it.
 *
 * Each renderer receives the raw `result` string emitted by the backend and
 * the `toolName` so it can pick the right display strategy. Fall back to the
 * generic text view when nothing more specific applies.
 *
 * Visual language matches the `ToolCall` aside: no opaque dark fills, no
 * boxed-in containers. Results flow under the same left-rule indentation
 * as the args. When a code-like block is needed (file contents, shell
 * output), we use a quiet `--bg-key` tint and a thin border
 * rather than an overlay. Theme-aware, no hard-coded rgba.
 */

import { FileReadResult } from './FileResults'
import { GenericResult } from './GenericResult'
import { LspDiagnosticsView, parseLspDiagnostics } from './LspDiagnostics'
import { ScheduleTaskListResult } from './ScheduleTaskListResult'
import { ShellResult } from './ShellResult'
import { TeamToolResult } from './TeamToolResult'
import { WebSearchResult } from './WebSearchResult'

function ToolResultInner({ toolName, result }: { toolName: string; result: string }) {
  // `web` calls arrive as the half they ran (ToolCall picks it from the arguments).
  if (toolName === 'web_search') {
    return <WebSearchResult result={result} />
  }
  if (toolName === 'schedule') {
    return <ScheduleTaskListResult result={result} />
  }
  if (toolName === 'shell') {
    return <ShellResult result={result} />
  }
  if (toolName === 'read') {
    return <FileReadResult result={result} />
  }
  if (toolName === 'team') {
    return <TeamToolResult result={result} />
  }
  // web_fetch, date, math, skill, etc.
  return <GenericResult result={result} />
}

export function ToolResult({ toolName, result }: { toolName: string; result: string }) {
  const lspData = parseLspDiagnostics(result)

  if (lspData) {
    return (
      <div className="flex flex-col gap-1">
        <ToolResultInner toolName={toolName} result={lspData.cleanText} />
        <LspDiagnosticsView diagnostics={lspData.diagnostics} overflowCount={lspData.overflowCount} />
      </div>
    )
  }

  return <ToolResultInner toolName={toolName} result={result} />
}
