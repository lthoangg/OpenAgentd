/**
 * The pages a chat has named, for the Preview address bar's "Mentioned in
 * this chat" group: HTML files and local addresses in what the user and the
 * agent wrote, the pages the agent opened with `preview`, and the HTML files
 * it wrote with `patch`. Read from the transcript on screen, newest first.
 */
import type { ContentBlock } from '@/api/types'
import { type PreviewTarget, isLoopbackHost, recentPreviewUrls } from '@/api/preview'
import { useAgentStore } from '@/stores/useAgentStore'
import { MAX_PER_GROUP } from './preview-suggestions'
import { PREVIEW_TOOL } from './preview-events'

/** A local address: these are the only ones the Preview tab shows. */
const LOCAL_URL = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/[^\s)\]>"'`<]*)?/gi
/**
 * A relative HTML path (group 2). It may not start right after a path
 * character, a slash or a colon (group 1, consumed: the app avoids regex
 * lookbehind), which leaves out the paths inside a URL and absolute paths,
 * which are not workspace addresses.
 */
const HTML_PATH = /(^|[^\w./:@~-])((?:\.\/)?[\w.-]+(?:\/[\w.-]+)*\.html?)(?![\w/-])/gi
const PATCH_FILE = /^\*\*\* (?:Add File|Update File|Move to): (.+?\.html?)\s*$/gim

const isHtml = (path: string) => /\.html?$/i.test(path)
const clean = (path: string) => path.trim().replace(/^\.\//, '')

/** The addresses `text` names, in order of appearance. */
function inText(text: string): string[] {
  const found: { at: number; address: string }[] = []
  for (const m of text.matchAll(LOCAL_URL)) found.push({ at: m.index, address: m[0].replace(/[.,;:!?]+$/, '') })
  // Paths inside a matched URL are its own; group 1 keeps them out.
  for (const m of text.matchAll(HTML_PATH)) found.push({ at: m.index + m[1].length, address: clean(m[2]) })
  return found.sort((a, b) => a.at - b.at).map((f) => f.address)
}

function parse(args: string | undefined): Record<string, unknown> | null {
  if (!args) return null
  try {
    const v: unknown = JSON.parse(args)
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function localUrl(url: string): string | null {
  try {
    const u = new URL(url.includes('://') ? url : `http://${url}`)
    return isLoopbackHost(u.hostname) ? url : null
  } catch {
    return null
  }
}

/** The pages a tool call opened or wrote, in order. */
function inToolCall(block: ContentBlock): string[] {
  const args = parse(block.toolArgs)
  if (!args) return []
  if (block.toolName === PREVIEW_TOOL && args.action === 'open') {
    if (typeof args.url === 'string') return [localUrl(args.url)].filter((u): u is string => u !== null)
    if (typeof args.path === 'string' && !args.path.startsWith('/')) return [clean(args.path)]
    return []
  }
  if (block.toolName !== 'patch') return []
  if (typeof args.patch_text === 'string') return Array.from(args.patch_text.matchAll(PATCH_FILE), (m) => clean(m[1]))
  // A long patch comes from history as its file list.
  if (!Array.isArray(args.files)) return []
  const out: string[] = []
  for (const file of args.files as Record<string, unknown>[]) {
    const path = typeof file.move_to === 'string' ? file.move_to : file.path
    if (file.kind !== 'delete' && typeof path === 'string' && isHtml(path)) out.push(clean(path))
  }
  return out
}

function inBlock(block: ContentBlock): string[] {
  if (block.type === 'text' || block.type === 'user') return inText(block.content)
  if (block.type === 'tool') return inToolCall(block)
  return []
}

/** Up to `max` addresses `blocks` name, each once, the latest mention first. */
export function mentionedPages(blocks: readonly ContentBlock[], max = MAX_PER_GROUP): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (let i = blocks.length - 1; i >= 0 && out.length < max; i--) {
    const found = inBlock(blocks[i])
    for (let j = found.length - 1; j >= 0 && out.length < max; j--) {
      const address = found[j]
      if (!address.startsWith('/') && !seen.has(address)) {
        seen.add(address)
        out.push(address)
      }
    }
  }
  return out
}

/**
 * The pages the chat on screen named, when it is a chat in `workspace`;
 * read when the address field is focused, not on every streamed token.
 */
export function chatMentionedPages(workspace: string): string[] {
  const state = useAgentStore.getState()
  const lead = state.leadName ? state.agentStreams[state.leadName] : undefined
  if (state._workspace !== workspace || !lead) return []
  return mentionedPages([...lead.blocks, ...lead.currentBlocks])
}

/** Where a dev server most often listens, tried when nothing better is known. */
const DEFAULT_PREVIEW_URL = 'http://localhost:5173'

/**
 * What a new Preview tab opens: the page the chat named last, else the page
 * opened last in this workspace, else the usual dev server address.
 */
export function newPreviewTarget(workspace: string): PreviewTarget {
  const address = chatMentionedPages(workspace)[0] ?? recentPreviewUrls(workspace)[0]
  if (!address) return { kind: 'url', url: DEFAULT_PREVIEW_URL }
  return address.includes('://') ? { kind: 'url', url: address } : { kind: 'file', path: address }
}
