/** Facts about a workspace file that every preview shares. */
import type { WorkspaceFileInfo } from '@/api/types'

/** Largest text file the viewer reads and shows (its lines are windowed). */
export const MAX_TEXT_PREVIEW_BYTES = 8 * 1024 * 1024
/**
 * A file whose type is only guessed (an unknown extension, no text MIME) is
 * shown as text up to this size; past it, it is more likely binary.
 */
export const MAX_GUESSED_TEXT_BYTES = 512 * 1024
/** Rendered markdown is not windowed: past this, the file opens as source. */
const MAX_RENDERED_MARKDOWN_BYTES = 512 * 1024

/** Extensions previewed rendered by default (``.mdx`` carries JSX, so it stays source). */
const MARKDOWN_EXTENSIONS = new Set(['md', 'markdown'])

/** Delimited text, shown as a table by default. */
const TABLE_EXTENSIONS = new Set(['csv', 'tsv', 'psv'])

/** How a file that can be rendered is shown: prose or a table, or the line-numbered source. */
export type FileView = 'rendered' | 'source'

export function extOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i >= 0 ? name.slice(i + 1).toLowerCase() : ''
}

/** A live markdown file small enough to preview, which can show rendered. */
export function isMarkdownFile(file: WorkspaceFileInfo): boolean {
  return MARKDOWN_EXTENSIONS.has(extOf(file.name)) && file.deleted !== true && file.size <= MAX_RENDERED_MARKDOWN_BYTES
}

/** A web page: its tab shows the page, and its source on request. */
export function isHtmlFile(file: Pick<WorkspaceFileInfo, 'path'>): boolean {
  return /\.html?$/i.test(file.path)
}

/** A live delimited file; its rows are windowed, so the text limit is its only one. */
export function isTableFile(file: WorkspaceFileInfo): boolean {
  return TABLE_EXTENSIONS.has(extOf(file.name)) && file.deleted !== true && file.size <= MAX_TEXT_PREVIEW_BYTES
}
