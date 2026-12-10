/**
 * The touch form of a transcript surface's menu: the same items as a phone
 * action sheet. Its own module, loaded when the first long press asks for it
 * (``ChatContextMenu``), so every code block and message in the transcript
 * does not carry the sheet and its motion code with it.
 */
import type { LucideIcon } from 'lucide-react'

import { ActionSheet } from '@/components/ui/action-sheet'

export interface ChatMenuSheetItem {
  label: string
  icon?: LucideIcon
  hint?: string
  afterClose?: boolean
  run: () => void
}

interface ChatMenuSheetProps {
  open: boolean
  label: string
  /** Draw ``label`` as a heading; off, it only names the sheet. */
  showTitle?: boolean
  items: ChatMenuSheetItem[]
  onClose: () => void
}

export default function ChatMenuSheet({ open, label, showTitle = true, items, onClose }: ChatMenuSheetProps) {
  return (
    <ActionSheet
      open={open}
      onClose={onClose}
      title={label}
      showTitle={showTitle}
      items={items.map((item) => ({ id: item.label, label: item.label, icon: item.icon, hint: item.hint, afterClose: item.afterClose, run: item.run }))}
    />
  )
}
