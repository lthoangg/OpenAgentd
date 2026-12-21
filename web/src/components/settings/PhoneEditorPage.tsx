/**
 * A file editor pushed inside Settings on a phone (an agent's file, a memory
 * page): a page over the section, inside the Settings sheet, with the sheet's
 * bar (‹ list · name · Save). It is part of the sheet, so a pull down closes
 * Settings as from any other page, with no empty band above the bar.
 *
 * Back is one decision. ‹, Android Back and Escape (this page is the top
 * keyboard layer while open) leave it at once when nothing changed, and ask
 * "Discard changes?" once when something did: Discard drops the edits and
 * leaves, Cancel stays. A pull that closes Settings asks through Settings'
 * own unsaved-changes check, as every page does.
 */
import { useLayoutEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { OverlayHeader } from '@/components/ui/app-overlay'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { useModalFocus } from '@/hooks/useModalFocus'

export function PhoneEditorPage({ open, list, title, dirty, onLeave, onDiscard, actions, children, ...data }: {
  open: boolean
  /** The list it goes back to ("Agents"). */
  list: string
  /** The file's name, the page's title. */
  title: string
  dirty: boolean
  /** Leave the page (the caller stops showing it). */
  onLeave: () => void
  /** Drop the unsaved edits. */
  onDiscard: () => void
  /** Bar buttons after the title: More, Save. */
  actions?: ReactNode
  children: ReactNode
  /** ``data-*`` attributes for the page element. */
  [key: `data-${string}`]: string
}) {
  const [asking, setAsking] = useState(false)
  const back = () => {
    if (dirty) setAsking(true)
    else onLeave()
  }
  useModalFocus(open, back, undefined, { kind: 'overlay' })
  // Found after mount: the Settings root may mount in the same commit.
  const [host, setHost] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    setHost(open ? document.querySelector<HTMLElement>('[data-settings-modal]') : null)
  }, [open])
  if (!open || !host) return null
  return createPortal(
    <div {...data} data-modal-focus="true" role="region" aria-label={title} className="absolute inset-0 z-30 flex flex-col bg-(--bg-page)">
      <OverlayHeader title={title} back={{ label: list, onBack: back }} actions={actions} />
      {children}
      <ConfirmDialog
        open={asking}
        onOpenChange={(next) => { if (!next) setAsking(false) }}
        title="Discard changes?"
        description={`Your unsaved changes to ${title} will be lost.`}
        confirmLabel="Discard changes"
        onConfirm={() => {
          setAsking(false)
          onDiscard()
          onLeave()
        }}
      />
    </div>,
    host,
  )
}
