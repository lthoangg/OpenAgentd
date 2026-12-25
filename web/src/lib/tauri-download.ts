/**
 * Shared Tauri download helper.
 *
 * - http/https/data URLs → passed directly to Rust (reqwest fetches on device)
 * - blob: URLs           → read to base64 in JS (Rust can't reach browser-only blob URLs)
 * - Non-Tauri            → plain anchor download
 */
import { failureToast } from '@/lib/failure-toast'
import { getPlatform } from '@/hooks/use-platform'
import { useToastStore } from '@/stores/useToastStore'

/** Chunk size for `String.fromCharCode`, comfortably inside the engine's
 *  argument limit. */
const BASE64_CHUNK_SIZE = 0x8000

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  // Appending one character at a time builds a rope node per byte — tens
  // of millions of them for a large attachment, which stalls the webview
  // and thrashes GC. Encoding in chunks does the same work in a few
  // thousand calls.
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_SIZE) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK_SIZE)))
  }
  return btoa(chunks.join(''))
}

function anchorDownload(url: string, filename: string): void {
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
}

/** Hands off a download; false if the shell cancels or fails (failures show a toast). */
export async function tauriDownload(url: string, filename: string): Promise<boolean> {
  if (getPlatform().isTauri) {
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      if (url.startsWith('blob:')) {
        // Fetches directly (the `no-restricted-globals` exception in
        // `.oxlintrc.json`): a `blob:` URL is browser-local — Rust cannot
        // fetch it — and is not a backend call `src/api/` owns.
        const blob = await fetch(url).then((r) => r.blob())
        const base64 = await blobToBase64(blob)
        return await invoke<boolean>('save_workspace_file', { request: { base64, filename } })
      }
      return await invoke<boolean>('save_workspace_file', { request: { url, filename } })
    } catch (e) {
      console.error('[tauri-download] invoke failed:', e)
      useToastStore.getState().push(failureToast("Couldn't download the file", e))
      return false
    }
  }
  anchorDownload(url, filename)
  return true
}
