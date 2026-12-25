/**
 * A coding workspace's files: the listing (Quick Open, the `@` picker, the
 * dock), one file's entry by path for what the listing leaves out, and the
 * URL that serves a file's bytes.
 */

import { apiBaseUrl, apiUrl } from '../base-url'
import { withTokenParam } from '../auth'
import { fetchJsonWithEtag, parseDetailOrThrow } from './_shared'
import type { CodingWorkspaceFilesResponse, WorkspaceFileInfo } from '../types'

export async function listCodingWorkspaceFiles(
  workspace: string,
  signal?: AbortSignal,
): Promise<CodingWorkspaceFilesResponse> {
  const params = new URLSearchParams({ workspace })
  return fetchJsonWithEtag(`${apiBaseUrl()}/agent/workspace/files/list?${params}`, 'listCodingWorkspaceFiles', signal)
}

/** One workspace file's listing entry by its workspace-relative path, for a
 *  file the listing leaves out (a big gitignored folder); ``null`` when no
 *  such file exists. */
export async function statCodingWorkspaceFile(workspace: string, path: string): Promise<WorkspaceFileInfo | null> {
  const params = new URLSearchParams({ workspace, path })
  const res = await fetch(`${apiBaseUrl()}/agent/workspace/files/stat?${params}`)
  if (res.status === 404) return null
  if (!res.ok) await parseDetailOrThrow(res, 'statCodingWorkspaceFile')
  return res.json()
}

/** Build the URL for serving a raw file from a *coding* workspace (not a
 *  session workspace).  Hits ``GET /api/agent/workspace/files/read``.
 *
 *  Each segment is encoded individually so ``/`` separators survive and
 *  path-traversal sequences (``../``) are rejected by the server.
 */
export function codingWorkspaceFileUrl(workspace: string, path: string, options?: { download?: boolean }): string {
  const params = new URLSearchParams({ workspace, path })
  if (options?.download) params.set('download', '1')
  return withTokenParam(apiUrl(`/agent/workspace/files/read?${params}`))
}

/** Read a coding workspace file's text through the served URL (the file
 *  tab's Copy). Throws {@link ApiValidationError} when the server refuses. */
export async function readCodingWorkspaceFileText(workspace: string, path: string): Promise<string> {
  const res = await fetch(codingWorkspaceFileUrl(workspace, path))
  if (!res.ok) await parseDetailOrThrow(res, 'readCodingWorkspaceFileText')
  return res.text()
}
