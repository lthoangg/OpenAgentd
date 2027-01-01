/**
 * The files attached to the message, as chips (``AttachmentChip``). A picture
 * shows itself, small. Opening one opens the viewer on all of them, so the
 * arrow keys or a swipe go through every file.
 */
import { useEffect, useMemo, useState } from 'react'

import { MiddleCut } from '@/components/ui/text/middle-cut'
import { TEXT_FILE_EXTENSIONS } from '@/utils/file-extensions'
import { FileTypeIcon } from '../FileTypeIcon'
import type { FileLightboxItem, FileLightboxItemType } from '../FileLightbox'
import { FileLightbox } from '../LazyFileLightbox'
import { AttachmentChip, CHIP_BODY_CLASS } from './AttachmentChip'

function extOf(name: string): string {
  const lower = name.toLowerCase()
  const i = lower.lastIndexOf('.')
  return i >= 0 ? lower.slice(i + 1) : ''
}

function itemTypeOf(file: File): FileLightboxItemType {
  if (file.type.startsWith('image/')) return 'image'
  if (file.type.startsWith('video/')) return 'video'
  if (file.type.startsWith('audio/')) return 'audio'
  if (file.type === 'application/pdf') return 'pdf'
  if (
    file.type.startsWith('text/') ||
    file.type === 'application/json' ||
    file.type === 'application/x-yaml' ||
    file.type === 'application/toml' ||
    TEXT_FILE_EXTENSIONS.has(extOf(file.name))
  ) return 'text'
  return 'file'
}

/**
 * For text files we read the full content once so FileLightbox can show it
 * without re-fetching. Only runs when the file list changes.
 */
function useTextContents(files: File[]): Map<number, string> {
  const [contents, setContents] = useState<Map<number, string>>(new Map())
  useEffect(() => {
    const next = new Map<number, string>()
    let pending = 0
    files.forEach((file, idx) => {
      if (itemTypeOf(file) !== 'text') return
      pending++
      const reader = new FileReader()
      reader.onload = () => {
        next.set(idx, reader.result as string)
        pending--
        if (pending === 0) setContents(new Map(next))
      }
      reader.onerror = () => {
        next.set(idx, '')
        pending--
        if (pending === 0) setContents(new Map(next))
      }
      reader.readAsText(file)
    })
    if (pending === 0) setContents(new Map())
  }, [files])
  return contents
}

function Picture({ src, name }: { src: string; name: string }) {
  const [failed, setFailed] = useState(false)
  if (failed) return <FileTypeIcon name={name} />
  return <img src={src} alt="" decoding="async" onError={() => setFailed(true)} className="-ml-1 size-6 shrink-0 rounded-xs object-cover" />
}

export function FileChips({ files, blobUrls, onRemove }: {
  files: File[]
  blobUrls: Map<number, string>
  onRemove: (index: number) => void
}) {
  const [openIndex, setOpenIndex] = useState<number | null>(null)
  const textContents = useTextContents(files)
  const items = useMemo<FileLightboxItem[]>(() =>
    files.map((file, index) => ({
      type: itemTypeOf(file),
      src: blobUrls.get(index) ?? '',
      name: file.name,
      textContent: textContents.get(index),
    })),
  [files, blobUrls, textContents])

  return (
    <>
      {items.map((item, index) => (
        <AttachmentChip key={index} removeLabel={`Remove ${item.name}`} onRemove={() => onRemove(index)}>
          <button type="button" aria-label={`Open ${item.name}`} title={item.name} onClick={() => setOpenIndex(index)} className={CHIP_BODY_CLASS}>
            {item.type === 'image' ? <Picture src={item.src} name={item.name} /> : <FileTypeIcon name={item.name} />}
            <MiddleCut text={item.name} />
          </button>
        </AttachmentChip>
      ))}
      <FileLightbox items={items} index={openIndex ?? 0} isOpen={openIndex !== null} onClose={() => setOpenIndex(null)} />
    </>
  )
}
