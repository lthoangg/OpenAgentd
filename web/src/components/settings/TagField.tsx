/**
 * TagField — a list of names as removable chips, with a menu that adds one of
 * the names still on offer (the tools, skills or connectors an agent may
 * use). A value the options no longer list keeps its chip, so a file that
 * names a missing skill shows it and can drop it. The chips are 24px, a
 * button's height; 32px on a phone.
 */
import { Plus, X } from 'lucide-react'

import { Dropdown, DropdownItem } from '@/components/ui/menu/dropdown'
import { cn } from '@/lib/utils'

export interface TagOption {
  name: string
  /** What it is, in the menu's tooltip. */
  description?: string
}

export function TagField({
  label,
  values,
  options,
  addLabel,
  empty,
  onChange,
}: {
  /** Names the field for assistive technology. */
  label: string
  values: readonly string[]
  options: readonly TagOption[]
  addLabel: string
  /** Shown when `values` is empty. */
  empty?: string
  onChange: (next: string[]) => void
}) {
  const choices = options.filter((option) => !values.includes(option.name))
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-1.5 phone:gap-2">
      {values.length === 0 && empty && <span className="text-xs text-(--color-text-muted)">{empty}</span>}
      {values.map((value) => (
        <span
          key={value}
          className={cn(
            'inline-flex h-6 max-w-full items-center gap-1.5 rounded-full bg-(--bg-key) pr-1 pl-2.5 font-mono text-meta text-(--color-text-2)',
            'phone:h-8 phone:pr-2 phone:pl-3 phone:font-sans phone:text-xs',
          )}
        >
          <span className="min-w-0 truncate">{value}</span>
          <button
            type="button"
            aria-label={`Remove ${value}`}
            onClick={() => onChange(values.filter((v) => v !== value))}
            className="touch-hit relative flex size-4 shrink-0 items-center justify-center rounded-full text-(--color-text-muted) transition-colors hover:text-(--color-text) phone:size-5"
          >
            <X size={12} aria-hidden="true" />
          </button>
        </span>
      ))}
      {choices.length > 0 && (
        <Dropdown
          aria-label={addLabel}
          trigger={<><Plus size={12} aria-hidden="true" />{addLabel}</>}
          panelClassName="max-h-72 min-w-56 scroll-y"
          className="h-6 phone:h-8"
          dense
        >
          {choices.map((option) => (
            <DropdownItem key={option.name} title={option.description} onSelect={() => onChange([...values, option.name])}>
              {option.name}
            </DropdownItem>
          ))}
        </Dropdown>
      )}
    </div>
  )
}
