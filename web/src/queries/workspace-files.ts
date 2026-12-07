/**
 * Shared query options for the workspace file-listing endpoint.
 *
 * The listing is served by a backend walk: `git ls-files` when the
 * workspace is a git work tree, otherwise a directory walk + a `.gitignore`
 * match (capped at 5,000 entries and offloaded to a worker thread because it
 * stats every entry). Visible files come first; gitignored ones follow,
 * flagged `ignored`, minus noise dirs (`node_modules`, `.venv`, …) and
 * ignored dirs too big to browse (`target/`). Every consumer must therefore
 * share one cache entry per workspace/session rather than fetching its own copy.
 *
 * Consumers: `WorkspacePanel` (file tree), the preview tab, image chips, the
 * InputComposer `@`-mention picker (`useFileRefsQuery`), and the command
 * palette (`useCommandPalette`).
 *
 * Two invariants these factories exist to enforce:
 *
 * 1. **One key per endpoint.** The `coding_workspace` invalidation in
 *    `cache-invalidation-bridge.ts` targets exactly this key, so a consumer
 *    that invents its own key silently stops receiving
 *    post-write refreshes.
 * 2. **One cached shape per key.** Consumers that narrowed the payload (e.g.
 *    to `{ files }`) used to race the ones that stored the full response —
 *    whichever resolved last won, and fields like `truncated` became
 *    `undefined` for the other reader. Always cache the full response and let
 *    each consumer read the fields it needs.
 *
 * `staleTime` is deliberately *not* fixed here: it is a per-observer concern.
 * The always-visible trees use a short window; the on-demand pickers use a
 * longer one. Freshness after agent writes comes from explicit invalidation,
 * not from polling.
 */
import { listCodingWorkspaceFiles } from '@/api/client'
import type { CodingWorkspaceFilesResponse } from '@/api/types'
import { queryKeys } from './keys'

/** Default staleness for on-demand consumers (pickers, palettes). */
export const WORKSPACE_FILES_STALE_MS = 30_000
/** Default staleness for always-visible file trees. */
export const WORKSPACE_TREE_STALE_MS = 5_000

/** `GET /agent/workspace/files/list` — files of an attached workspace. */
export function workspaceFileListQueryOptions(workspace: string) {
  return {
    queryKey: queryKeys.coding.files(workspace),
    queryFn: ({ signal }: { signal: AbortSignal }): Promise<CodingWorkspaceFilesResponse> =>
      listCodingWorkspaceFiles(workspace, signal),
  }
}
