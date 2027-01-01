/**
 * Shape returned by ``getToolDisplay`` — the per-tool renderer.
 *
 * Most fields default to "show the tool name and pretty-printed JSON args";
 * a tool only needs to populate the fields where the default is unhelpful.
 */

import type { ReactNode } from 'react'

export interface ToolDisplay {
  /** Header replacing the tool name; arg values are italicised via `<Arg>`. `null` falls back to the tool name. */
  header: ReactNode | null
  /** Plain-text version of the header, uncut (the row's ``data-tool-label``). */
  headerTitle: string | null
  /** Set when the target is one file's name: the row cuts it in its middle. */
  fileName?: string | null
  /**
   * The target uncut, set only when the header had to cut it (a long URL,
   * query or pattern) and the details would not show it otherwise. Rows have
   * no tooltip: the open row shows this in its arguments section.
   */
  fullTarget?: string | null
  /** Simplified args body; ``null`` hides the args section entirely. */
  formattedArgs: string | null
  /** When set, render args as a code block with this language label. */
  language?: 'bash' | null
  /**
   * Hide the result section entirely, for a tool whose result says nothing
   * the row and the reply do not.
   */
  suppressResult?: boolean
}

export type ToolCallState = 'start' | 'running' | 'success'
