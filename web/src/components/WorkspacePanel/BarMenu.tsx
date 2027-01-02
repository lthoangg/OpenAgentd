/**
 * The ⋯ at the end of a canvas tab's own row: what the row has no room for.
 * The same items go to ``TabMoreActions`` where the tab draws no row.
 */
import { MoreHorizontal } from 'lucide-react'
import type { ActionSheetItem } from '@/components/ui/action-sheet'
import { buttonVariants } from '@/components/ui/button'
import { Dropdown, DropdownItem } from '@/components/ui/menu/dropdown'
import { cn } from '@/lib/utils'

export function BarMenu({ label, title, items, className }: {
  label: string
  /** A phone's sheet is titled with this. */
  title?: string
  items: ActionSheetItem[]
  className?: string
}) {
  return (
    <Dropdown
      aria-label={label}
      title={title}
      align="end"
      // Drawn as the icon button it stands among, not as a select.
      bare
      trigger={<MoreHorizontal size={16} aria-hidden="true" />}
      className={cn(buttonVariants({ variant: 'quiet', size: 'icon' }), 'shrink-0 pointer-coarse:size-9 [&>svg]:hidden', className)}
      panelClassName="w-56"
    >
      {items.map((item) => (
        <DropdownItem
          key={item.id}
          active={item.role ? item.checked === true : undefined}
          separatorBefore={item.separatorBefore}
          disabled={item.disabled}
          onSelect={item.run}
        >
          <span className="flex items-center gap-2">
            <span className="flex-1">{item.label}</span>
            {item.detail && <span className="text-(--color-text-muted)">{item.detail}</span>}
          </span>
        </DropdownItem>
      ))}
    </Dropdown>
  )
}
