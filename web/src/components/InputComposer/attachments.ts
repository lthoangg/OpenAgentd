/**
 * Attachment strip state + handlers for InputComposer — file selection, paste,
 * and drag-and-drop.
 *
 * Kept in a separate module (not a `.tsx` component) so the component's
 * render tree stays focused on layout/markup; this hook owns all the
 * `files` state transitions and DOM event wiring around them.
 */
import { useCallback, useMemo, useRef, useState, useEffect } from 'react'
import type { AgentCapabilities } from '@/api/types'
import {
  MAX_TOTAL_ATTACHMENT_BYTES,
  filesFromDataTransfer,
  noteDroppedFolder,
  isFileTypeAllowed,
  splitFilesByBudget,
} from './files'
import { useToastStore } from '@/stores/useToastStore'
import { formatBytes } from '@/utils/format'

interface UseInputComposerAttachmentsOptions {
  capabilities?: AgentCapabilities
}

export function useInputComposerAttachments({ capabilities }: UseInputComposerAttachmentsOptions) {
  const [files, setFiles] = useState<File[]>([])
  const fileInputRef = useRef<HTMLInputElement>(null)
  const pushToast = useToastStore((s) => s.push)

  // One preview address per file, made when the file first shows and kept
  // while it stays: adding or removing another file must not reload the
  // images already in the strip.
  const urlOfFile = useRef(new Map<File, string>())
  const blobUrls = useMemo(() => {
    const urls = new Map<number, string>()
    files.forEach((file, idx) => {
      let url = urlOfFile.current.get(file)
      if (url === undefined) {
        url = URL.createObjectURL(file)
        urlOfFile.current.set(file, url)
      }
      urls.set(idx, url)
    })
    return urls
  }, [files])

  // Revoke the address of a file that left, and all of them on unmount.
  useEffect(() => {
    const live = new Set(files)
    for (const [file, url] of urlOfFile.current) {
      if (!live.has(file)) {
        URL.revokeObjectURL(url)
        urlOfFile.current.delete(file)
      }
    }
  }, [files])
  useEffect(() => {
    const addresses = urlOfFile.current
    return () => {
      addresses.forEach((url) => URL.revokeObjectURL(url))
      addresses.clear()
    }
  }, [])

  const removeFile = useCallback((index: number) => {
    // The effect on `files` revokes the address of the file that leaves.
    setFiles((prev) => prev.filter((_, i) => i !== index))
  }, [])

  /**
   * The single funnel for every attach path — drop, paste, and file picker.
   * Enforces the request-size budget here rather than at submit time, because
   * by then the composer has already been cleared and a rejected upload takes
   * the message down with it.
   */
  const addFiles = useCallback((nextFiles: File[]) => {
    const allowed = nextFiles.filter((file) => isFileTypeAllowed(file, capabilities))
    if (allowed.length === 0) return

    const { accepted, rejected } = splitFilesByBudget(files, allowed)

    if (rejected.length > 0) {
      pushToast({
        tone: 'error',
        title: rejected.length === 1 ? 'File too large to attach' : 'Files too large to attach',
        description:
          `${rejected.map((f) => f.name).join(', ')}: a message can carry ` +
          `${formatBytes(MAX_TOTAL_ATTACHMENT_BYTES)} of attachments in total.`,
      })
    }

    if (accepted.length === 0) return
    setFiles((prev) => [...prev, ...accepted])
  }, [capabilities, files, pushToast])

  /** Extract file items from a paste event's clipboard data, filtered by type. */
  const extractPastedFiles = useCallback((items: DataTransferItemList): File[] => {
    const pastedFiles: File[] = []
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (item.kind === 'file') {
        const file = item.getAsFile()
        if (file && isFileTypeAllowed(file, capabilities)) {
          pastedFiles.push(file)
        }
      }
    }
    return pastedFiles
  }, [capabilities])

  // The drag overlay is owned by the surrounding chat column
  // (AgentChatView/useDragDrop), which needs these events to keep bubbling —
  // these handlers only mark the pill as a valid drop target.
  const handleDragEnter = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
  }, [])

  const handleDragLeave = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
  }, [])

  const handleDragOver = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
  }, [])

  const handleDrop = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    noteDroppedFolder(e.dataTransfer)
    const dropped = filesFromDataTransfer(e.dataTransfer)
    if (dropped.length === 0) return
    // ``addFiles`` filters and commits in one state update — a per-file loop
    // queued one update per dropped file for no benefit.
    addFiles(dropped)
  }, [addFiles])

  const handlePaste = useCallback((e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items
    if (!items) return
    const pastedFiles = extractPastedFiles(items)
    if (pastedFiles.length > 0) {
      e.preventDefault()
      // Routed through ``addFiles`` (not a raw ``setFiles``) so pasted
      // files go through the same size budget as dropped and picked ones.
      addFiles(pastedFiles)
      return
    }
  }, [extractPastedFiles, addFiles])

  const handleFileSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = e.currentTarget.files
    if (!selectedFiles) return
    // One batch: the budget is checked against everything picked together.
    addFiles(Array.from(selectedFiles))
    e.currentTarget.value = ''
  }, [addFiles])

  return {
    files,
    setFiles,
    fileInputRef,
    blobUrls,
    removeFile,
    addFiles,
    handleDragEnter,
    handleDragLeave,
    handleDragOver,
    handleDrop,
    handleFileSelect,
    handlePaste,
  }
}
