/**
 * A coding workspace's files: the listing (Quick Open, the `@` picker, the
 * dock) and the URL that serves a file's bytes.
 */

import { apiBaseUrl, apiUrl } from '../base-url'
import { withTokenParam } from '../auth'
import { fetchJsonWithEtag } from './_shared'
import type { CodingWorkspaceFilesResponse } from '../types'

export async function listCodingWorkspaceFiles(
  workspace: string,
  signal?: AbortSignal,
): Promise<CodingWorkspaceFilesResponse> {
  const params = new URLSearchParams({ workspace })
  return fetchJsonWithEtag(`${apiBaseUrl()}/agent/workspace/files/list?${params}`, 'listCodingWorkspaceFiles', signal)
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
