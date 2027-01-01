/**
 * A canvas tab's own actions behind one ⋯ and its sheet, where the tab draws no
 * row of its own (``phone-bar-slot.ts``): in a phone's navigation bar, or in
 * the tab strip of a covering canvas on a touch tablet.
 */
import { useState } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { PhoneBarButton } from '@/components/phone/PhoneNavBar'
import { ActionSheet, type ActionSheetItem } from '@/components/ui/action-sheet'
import { IconButton } from '@/components/ui/icon-button'
import { usePhoneBarSlot } from './phone-bar-slot'

export function TabMoreActions({ label, title, items }: { label: string; title: string; items: ActionSheetItem[] }) {
  const [open, setOpen] = useState(false)
  const Trigger = usePhoneBarSlot() ? PhoneBarButton : IconButton
  return (
    <>
      <Trigger label={label} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        <MoreHorizontal aria-hidden="true" />
      </Trigger>
      <ActionSheet open={open} onClose={() => setOpen(false)} title={title} items={items} />
    </>
  )
}
