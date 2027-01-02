/**
 * RunThinkingMenu — the run chip's thinking menu: the levels of the model
 * that runs, one row each by its whole name ("Extra high"), as a radio list.
 * "Auto" (no level set: the model's own) leads while the agent sets none on
 * this model; the agent's own level is marked "default" and saves as no
 * override.
 *
 * ↑/↓ move, Enter or a click picks and closes, and a digit picks the row at
 * that position and closes, so ``⌘⇧. 3`` sets a level in two keys. ←/→ and
 * Tab move to the neighbouring run menu (``onStep``).
 */
import { Check } from 'lucide-react'
import type { KeyboardEvent } from 'react'

import { MenuShortcut } from '@/components/ui/kbd'
import { MENU_GROUP_HEADING_CLASS, MENU_ITEM_CLASS } from '@/components/ui/menu/menu-styles'
import { selectionHapticFeedback } from '@/lib/haptics'
import { splitModelId, thinkingLevelLabel } from '@/lib/run-settings'
import { cn } from '@/lib/utils'
import { useAgentStore } from '@/stores/useAgentStore'
import { runLevels } from './run-menus'
import type { RunMenuProps } from './RunPicker'
import { radioMenuKeyDown, useRadioMenu } from './radio-menu'

/** The "Auto" row's value: no level set, the model's own applies. */
const AUTO = ''

export function RunThinkingMenu({ settings, onDone, onStep, touch = false }: RunMenuProps) {
  const setRun = useAgentStore((s) => s.setSessionRunSettings)
  const { listRef, radios } = useRadioMenu(touch)
  const model = settings.model ?? ''
  const agentDefault = model !== '' && model === settings.agentModel ? settings.agentThinkingLevel : null
  const options = [...(agentDefault ? [] : [AUTO]), ...runLevels(settings)]
  const current = settings.thinkingLevel ?? agentDefault ?? AUTO

  const pick = (level: string) => {
    selectionHapticFeedback()
    // Auto and the agent's own level are stored as none, so the session is back on its defaults.
    if (level !== current) void setRun({ thinkingLevel: level === AUTO || level === agentDefault ? null : level })
    if (!touch) onDone()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    radioMenuKeyDown(event, radios(), (at) => pick(options[at]), onStep, false)
    if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return
    if (/^[0-9]$/.test(event.key)) {
      const option = options[Number(event.key)]
      if (option === undefined) return
      event.preventDefault()
      pick(option)
    }
  }

  return (
    <div data-run-picker="" data-run-menu="thinking" className="flex min-w-0 flex-col">
      <div aria-hidden="true" className={cn(MENU_GROUP_HEADING_CLASS, 'flex min-w-0 gap-1')}>
        <span className="shrink-0">Thinking</span>
        {!touch && <span className="min-w-0 truncate font-mono">{splitModelId(model).model}</span>}
      </div>
      <div ref={listRef} role="radiogroup" aria-label={`Thinking for ${model}`} className="flex flex-col" onKeyDown={onKeyDown}>
        {options.map((level, index) => {
          const checked = level === current
          const name = level === AUTO ? 'Auto' : thinkingLevelLabel(level)
          const note = level === AUTO ? "model's own" : level === agentDefault ? 'default' : null
          return (
            <button
              key={level || 'auto'}
              type="button"
              role="radio"
              aria-checked={checked}
              aria-label={note ? `${name}, ${note}` : name}
              tabIndex={checked ? 0 : -1}
              onClick={() => pick(level)}
              className={cn(MENU_ITEM_CLASS, touch ? 'min-h-(--phone-control) text-sm' : 'min-h-8')}
            >
              <span className="min-w-0 flex-1 truncate text-(--color-text)">{name}</span>
              {note && <span className="shrink-0 text-meta text-(--color-text-muted)">{note}</span>}
              {!touch && index < 10 && <MenuShortcut>{index}</MenuShortcut>}
              <Check size={12} aria-hidden="true" className={cn('shrink-0', checked ? 'opacity-100' : 'opacity-0')} />
            </button>
          )
        })}
      </div>
    </div>
  )
}
