/** A sent prompt as unsent text again: what an undo or a failed Retry puts back in the composer. */
import type { MessageAttachment } from '@/api/types'
import { restoredPromptText } from '@/lib/goal'

export interface PromptDraft {
  content: string
  /** The ``@path`` tokens in ``content`` that attach their files. */
  mentions?: string[]
  /** Uploads only: a mention's file is attached again from its token. */
  attachments: MessageAttachment[]
}

interface Prompt {
  content?: string | null
  extra?: Record<string, unknown> | null
  attachments?: MessageAttachment[] | null
}

/** ``null``: a goal's own turn, which the user did not write. */
export function promptDraft({ content, extra, attachments }: Prompt): PromptDraft | null {
  const text = restoredPromptText(content ?? '', extra ?? undefined)
  if (text === null) return null
  const mentions = Array.isArray(extra?.mentions) ? extra.mentions as string[] : undefined
  return { content: text, ...(mentions ? { mentions } : {}), attachments: (attachments ?? []).filter((att) => att.source !== 'mention') }
}
