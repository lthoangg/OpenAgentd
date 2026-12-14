import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronDown } from 'lucide-react'

import type { AgentProfile } from '@/api/types'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { MENU_ITEM_CLASS } from '@/components/ui/menu/menu-styles'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { hoverIntent } from '@/hooks/use-hover-intent'
import { cn } from '@/lib/utils'

/** The same keyed-list rows as the workspace picker: only the active row is lit. */
const ROW_CLASS = cn(MENU_ITEM_CLASS, 'oa-menu-item-keyed items-start gap-3 text-(--color-text-2)')

const TRIGGER_CLASS =
  'h-7 max-w-full items-center gap-1 rounded-control px-2 text-sm text-(--color-text) transition-colors hover:bg-(--color-fill-hover) aria-expanded:bg-(--bg-key) pointer-coarse:h-9 phone:h-(--phone-control)'

/**
 * The agent a new session starts as: a chip beside the workspace chip
 * ("Agent: openagentd") and the list it opens, each agent with its
 * description and the current one checked. A popover on desktop, a bottom
 * sheet on a phone. The screen shows it only when there is a choice.
 */
export function AgentPicker({
  profiles,
  current,
  phone,
  onSelect,
}: {
  /** The agents you can start, the default one first. */
  profiles: readonly AgentProfile[]
  /** The chosen agent's name. */
  current: string
  phone: boolean
  onSelect: (name: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const listId = useId()
  const optionId = (index: number) => `${listId}-${index}`

  const show = () => {
    setActiveIndex(Math.max(0, profiles.findIndex((p) => p.name === current)))
    setOpen(true)
  }
  const choose = (index: number) => {
    setOpen(false)
    const picked = profiles[index]
    if (picked) onSelect(picked.name)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowDown') setActiveIndex((i) => Math.min(i + 1, profiles.length - 1))
    else if (event.key === 'ArrowUp') setActiveIndex((i) => Math.max(i - 1, 0))
    else if (event.key === 'Home') setActiveIndex(0)
    else if (event.key === 'End') setActiveIndex(profiles.length - 1)
    else if (event.key === 'Enter' || event.key === ' ') choose(activeIndex)
    else return
    event.preventDefault()
  }

  // The list takes focus as it opens, so the arrows work at once.
  useEffect(() => {
    if (open && !phone) listRef.current?.focus()
  }, [open, phone])

  const list = (
    <div
      ref={listRef}
      id={listId}
      role="listbox"
      aria-label="Agent"
      aria-activedescendant={optionId(activeIndex)}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="max-h-80 scroll-y outline-none"
    >
      {profiles.map((p, index) => {
        const selected = p.name === current
        return (
          <div
            key={p.name}
            id={optionId(index)}
            role="option"
            aria-selected={selected}
            {...hoverIntent(() => setActiveIndex(index))}
            onClick={() => choose(index)}
            data-highlighted={index === activeIndex ? '' : undefined}
            className={cn(ROW_CLASS, selected && 'text-(--color-text)')}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate">{p.name}</span>
              <span className="block text-meta leading-snug text-(--color-text-muted) line-clamp-2">{p.description}</span>
            </span>
            {selected && <Check size={13} aria-hidden="true" className="mt-0.5 shrink-0" />}
          </div>
        )
      })}
    </div>
  )

  const label = `Agent: ${current}. Change agent`
  const chipBody = (
    <>
      <span className="shrink-0 font-normal text-(--color-text-muted)" aria-hidden="true">Agent:</span>
      <span className="min-w-0 truncate font-semibold">{current}</span>
      <ChevronDown size={12} aria-hidden="true" className="shrink-0 text-(--color-text-muted)" />
    </>
  )

  if (phone) {
    return (
      <>
        <button type="button" aria-label={label} aria-haspopup="dialog" aria-expanded={open} onClick={show} className={cn('flex', TRIGGER_CLASS)}>
          {chipBody}
        </button>
        <BottomSheet open={open} onClose={() => setOpen(false)} label="Agent">
          <div className="px-3 pb-3">{list}</div>
        </BottomSheet>
      </>
    )
  }

  return (
    <Popover open={open} onOpenChange={(next) => (next ? show() : setOpen(false))}>
      <PopoverTrigger aria-label={label} aria-haspopup="listbox" className={TRIGGER_CLASS}>
        {chipBody}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(20rem,calc(100vw-1rem))] gap-0 p-1">
        <p className="px-2 pt-1 pb-0.5 text-meta text-(--color-text-subtle) select-none">Agent</p>
        {list}
      </PopoverContent>
    </Popover>
  )
}
