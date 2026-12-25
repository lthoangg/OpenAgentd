/**
 * What a Markdown media ``src`` names and the URL it loads from. The pieces
 * drawn from it are in ``components/media/MarkdownMedia``.
 */
import { withTokenParam } from '@/api/auth'
import { apiUrl } from '@/api/base-url'
import { resolveApiUrl } from '@/api/client'
import { workspaceRelativePath } from '@/utils/file-refs'

const _VIDEO_EXTENSIONS = ['.mp4', '.webm', '.mov', '.m4v']
const _AUDIO_EXTENSIONS = ['.mp3', '.m4a', '.wav', '.ogg', '.oga', '.opus', '.flac', '.aac', '.weba']

export type MediaKind = 'image' | 'video' | 'audio'

/** Return true if ``src`` references a file with a video extension. */
export function isVideoSrc(src: string | undefined): boolean {
  return src !== undefined && mediaKind(src) === 'video'
}

/** What to draw ``src`` with, by its extension: an image unless it names a video or audio file. */
export function mediaKind(src: string): MediaKind {
  // Strip query string / fragment before extension check so
  // ``/api/agent/abc/media/clip.mp4?cache=123`` still matches.
  const cleaned = src.split(/[?#]/, 1)[0].toLowerCase()
  if (_VIDEO_EXTENSIONS.some((ext) => cleaned.endsWith(ext))) return 'video'
  if (_AUDIO_EXTENSIONS.some((ext) => cleaned.endsWith(ext))) return 'audio'
  return 'image'
}

/**
 * Extract the display filename from a markdown media ``src`` or raw markdown URL.
 *
 * Examples:
 * - "chart.png" -> "chart.png"
 * - "output/plots/density.png" -> "density.png"
 * - "http://example.com/demo.mp4?v=1#t=0" -> "demo.mp4"
 * - "my%20file.png" -> "my file.png"
 * - "data:image/png;base64,..." -> null
 * - "blob:..." -> null
 */
export function extractFileName(rawSrc?: string, resolvedSrc?: string): string | null {
  const target = rawSrc || resolvedSrc
  if (!target) return null
  if (target.startsWith('data:') || target.startsWith('blob:')) return null
  const pathOnly = target.split('?')[0].split('#')[0]
  if (!pathOnly) return null
  const cleaned = pathOnly.replace(/\/+$/, '')
  if (!cleaned) return null
  const lastSegment = cleaned.substring(cleaned.lastIndexOf('/') + 1)
  if (!lastSegment) return null
  try {
    return decodeURIComponent(lastSegment)
  } catch {
    return lastSegment
  }
}

/** A full path inside ``workspace`` as a URL path relative to it, else null. */
function insideWorkspace(src: string, workspace: string | undefined): string | null {
  if (!workspace || !src.startsWith('/')) return null
  const [, path, suffix] = /^([^?#]*)(.*)$/s.exec(src) ?? []
  let decoded = path
  try {
    decoded = decodeURIComponent(path)
  } catch {
    // A bare "%" in a file name: the path was never encoded.
  }
  const relative = workspaceRelativePath(decoded, workspace)
  return relative && relative.split('/').map(encodeURIComponent).join('/') + suffix
}

/**
 * Rewrite a markdown media ``src`` for rendering.
 *
 * Images, videos and audio all arrive as ``![alt](file.ext)``;
 * ``components/media/MarkdownMedia`` picks the element with ``mediaKind``.
 *
 * Rules:
 * - Absolute URLs (http/https), data:, blob:, and protocol-relative (`//...`)
 *   pass through unchanged.
 * - Bare relative paths are resolved against the agent workspace via the
 *   backend media proxy: ``/api/agent/{sessionId}/media/{src}``.
 * - A full path inside ``workspace`` is made relative to it first, as file
 *   links are. Any other leading ``/`` means the workspace root.
 * - When no ``sessionId`` is available (e.g. standalone previews), the raw
 *   src is returned — the browser will show a broken image, which is the
 *   correct signal that the renderer lacks a session context.
 *
 * Exported for direct unit testing.
 */
export function resolveImageSrc(src: string | undefined, sessionId?: string, workspace?: string): string | undefined {
  if (!src) return src
  // Absolute / external / inline — passthrough.
  if (/^(https?:)?\/\//i.test(src)) return src
  if (src.startsWith('data:') || src.startsWith('blob:')) return src
  // Already points at our API — passthrough (avoid double-prefixing).
  if (src.startsWith('/api/')) return resolveApiUrl(src)
  // Bare path but no session to anchor against — passthrough (broken image).
  if (!sessionId) return src
  // Strip any leading ``./`` and any leading ``/`` to keep the proxy URL clean.
  const cleaned = insideWorkspace(src, workspace) ?? src.replace(/^\.\//, '').replace(/^\/+/, '')
  return withTokenParam(apiUrl(`/agent/${encodeURIComponent(sessionId)}/media/${cleaned}`))
}

/** A bare path that ``resolveImageSrc`` would anchor to a workspace. */
export function isRelativeMediaSrc(src: string): boolean {
  return !/^(https?:)?\/\//i.test(src) && !/^(data|blob):/i.test(src) && !src.startsWith('/api/')
}
