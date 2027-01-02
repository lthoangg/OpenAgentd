/** Comment on an open file: in its bar, or on a phone in the row at its foot, in thumb reach. */
import type { ReactNode } from 'react'
import { MessageSquare } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export function CommentTool({ phone = false, label, active, disabled = false, onClick }: {
  phone?: boolean
  /** What a press does, its keys included. */
  label: string
  active: boolean
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <Button
      type="button"
      variant={active && !phone ? 'secondary' : 'quiet'}
      size={phone ? undefined : 'xs'}
      aria-label={label}
      title={phone ? undefined : label}
      aria-pressed={active}
      disabled={disabled}
      // Selected words stay selected: they are what the press comments on.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={phone ? cn('h-11! gap-2 rounded-full! px-4 [&_svg]:size-5!', active && 'bg-(--bg-key) text-(--color-text)') : 'pointer-coarse:h-9'}
    >
      <MessageSquare aria-hidden="true" />
      Comment
    </Button>
  )
}

/** A phone's row at the foot of an open file. */
export function PhoneFileTools({ children }: { children: ReactNode }) {
  return (
    <div data-page-tools="" className="order-last flex min-h-11 shrink-0 items-center justify-center gap-2 border-t border-(--color-border-subtle) bg-(--bg-page) px-2 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))]">
      {children}
    </div>
  )
}
