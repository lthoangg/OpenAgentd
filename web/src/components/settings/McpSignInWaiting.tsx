/**
 * While a connector's sign-in is open in the browser: say so, let the person
 * call it off, and take the address the sign-in ended on when it could not
 * come back by itself (a browser that blocked the app link, a localhost page
 * on another machine).
 */
import { useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { TEXT } from '@/components/settings/tokens'
import { deliverSignInCode } from '@/lib/mcp-sign-in'
import { errorMessage } from '@/utils/errors'
import { cn } from '@/lib/utils'
import { PASTE_CLOSED, pasteAddressMachine, type PasteAddressEvent } from './paste-address-state'

export function McpSignInWaiting({ onCancel, className }: { onCancel: () => void; className?: string }) {
  const [value, setValue] = useState('')
  // The pasted address's way (paste-address-state). A ref, so Enter and
  // Finish in the same frame send it once; ``view`` mirrors it.
  const pasteAddress = useRef(PASTE_CLOSED)
  const [view, setView] = useState(PASTE_CLOSED)
  const move = (event: PasteAddressEvent) => {
    pasteAddress.current = pasteAddressMachine.transition(pasteAddress.current, event)
    setView(pasteAddress.current)
  }
  const pasting = view.kind !== 'closed'
  const busy = view.kind === 'delivering'
  const error = view.kind === 'pasting' ? view.error : null

  const submit = async () => {
    if (!pasteAddressMachine.can(pasteAddress.current, { type: 'submit' })) return
    move({ type: 'submit' })
    try {
      await deliverSignInCode({ url: value.trim() })
      move({ type: 'delivered' })
    } catch (err) {
      move({ type: 'failed', error: errorMessage(err) })
    }
  }

  return (
    <div className={cn('space-y-2', className)} role="status">
      <div className="flex flex-wrap items-center gap-2">
        <span className={TEXT.hint}>Waiting for sign-in in your browser…</span>
        <Button type="button" variant="quiet" size="sm" onClick={onCancel}>Cancel</Button>
        {!pasting && (
          <Button type="button" variant="quiet" size="sm" onClick={() => move({ type: 'open' })}>Paste address</Button>
        )}
      </div>
      {pasting && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <Input
            aria-label="Address the sign-in ended on"
            placeholder="Paste the address the sign-in ended on"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            autoFocus
          />
          <Button type="submit" size="sm" disabled={busy || !value.trim()}>{busy ? 'Finishing…' : 'Finish'}</Button>
        </form>
      )}
      {error && <p className="text-meta text-(--color-error)">{error}</p>}
    </div>
  )
}
