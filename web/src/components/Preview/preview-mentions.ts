/**
 * The local addresses a chat has named, for the Preview address bar's
 * "Mentioned in this session" group: in what the user and the agent wrote,
 * and the ones the agent opened with `preview`. Read from the transcript on
 * screen, newest first.
 */
import type { ContentBlock } from '@/api/types'
import { type PreviewTarget, isLoopbackHost, recentPreviewUrls } from '@/api/preview'
import { useAgentStore } from '@/stores/useAgentStore'
import { MAX_PER_GROUP } from './preview-suggestions'
import { PREVIEW_TOOL } from './preview-events'

/** A local address: these are the only ones the Preview tab shows. */
const LOCAL_URL = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/[^\s)\]>"'`<]*)?/gi
/** The addresses `text` names, in order of appearance. */
const inText = (text: string) => Array.from(text.matchAll(LOCAL_URL), (m) => m[0].replace(/[.,;:!?]+$/, ''))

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
    return isLoopbackHost(u.hostname) ? (url.includes('://') ? url : u.href) : null
  } catch {
    return null
  }
}

/** The address a tool call opened. */
function inToolCall(block: ContentBlock): string[] {
  if (block.toolName !== PREVIEW_TOOL) return []
  const args = parse(block.toolArgs)
  const url = args?.action === 'open' && typeof args.url === 'string' ? localUrl(args.url) : null
  return url ? [url] : []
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
      if (!seen.has(address)) {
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
  return { kind: 'url', url: chatMentionedPages(workspace)[0] ?? recentPreviewUrls(workspace)[0] ?? DEFAULT_PREVIEW_URL }
}
