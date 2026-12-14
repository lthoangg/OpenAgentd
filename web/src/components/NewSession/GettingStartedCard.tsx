/**
 * GettingStartedCard — the first-run card after a model connects (and
 * whenever Getting started is asked for): a few things that save time, and
 * Done to close it.
 *
 * On a touch screen there are no keys to name, so the tips say where to
 * find the same things instead (the + menu). One row, "Tell it about you",
 * has a Start button that opens the ``/onboard`` form (`components/onboard`);
 * once the form was sent (this app run) it says Saved instead.
 */
import { Check } from 'lucide-react'

import type { PermissionPreset } from '@/api/client'
import { usePermissionSettingsQuery } from '@/queries/usePermissionSettingsQuery'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { usePlatform } from '@/hooks/use-platform'
import { APP_SHORTCUTS, shortcutLabel } from '@/lib/app-shortcuts'
import { hasFinePointer } from '@/lib/pointer'
import { useGettingStartedStore } from '@/stores/useGettingStartedStore'
import { useOnboardStore } from '@/stores/useOnboardStore'
import { cn } from '@/lib/utils'

interface Tip {
  /** The key or word that leads the row; none on a touch screen. */
  lead?: string
  key?: boolean
  title: string
  detail: string
  /** The row has a Start button: it opens the ``/onboard`` form. */
  onboard?: boolean
}

/** What the agent may do unasked, in the user's words. */
const PRESET_NOW: Record<PermissionPreset, string> = {
  developer: 'runs everything without asking',
  ask_first: 'asks before running a command',
  restricted: 'the shell is off',
}

function tipsFor(keys: boolean, searchKeys: string, preset: PermissionPreset | undefined): Tip[] {
  const plan: Tip = { lead: 'Plan', title: 'Ask for a plan first', detail: 'The agent writes it, and you comment and approve it in the Plan tab.' }
  const folder: Tip = { lead: 'Folder', title: 'Choose a workspace', detail: 'Pick a folder above the message box so the agent can read and edit its files.' }
  const rules: Tip = {
    lead: 'Rules',
    title: 'You decide what runs',
    detail: `${preset ? `Currently ${PRESET_NOW[preset]}. ` : ''}Change it in Settings → Permissions.`,
  }
  if (!keys) {
    return [
      { title: 'Point at a file', detail: 'Mention it from the + menu.' },
      { title: 'Tell it about you', detail: 'Name, work, reply style. Commands are in the + menu.', onboard: true },
      plan,
      folder,
      rules,
    ]
  }
  return [
    { lead: searchKeys, key: true, title: 'Search anything', detail: 'Sessions, files and commands, from one box.' },
    { lead: '@', key: true, title: 'Point at a file', detail: 'Type @ in a message to mention it.' },
    {
      lead: '/',
      key: true,
      title: 'Tell it about you',
      detail: 'Type /onboard: your name, your work, how you like replies. / lists every command and skill.',
      onboard: true,
    },
    plan,
    folder,
    rules,
  ]
}

export function GettingStartedCard() {
  const offered = useGettingStartedStore((s) => s.offered)
  const close = useGettingStartedStore((s) => s.close)
  const { os } = usePlatform()
  const permissions = usePermissionSettingsQuery()
  const onboardSent = useOnboardStore((s) => s.sent)
  if (!offered) return null
  const keys = hasFinePointer()
  const tips = tipsFor(keys, shortcutLabel(APP_SHORTCUTS.commandPalette, os), permissions.data?.preset)

  return (
    <section
      aria-label="You're set"
      className="w-full rounded-surface border border-(--color-border-subtle) bg-(--bg-card) p-3 text-left"
    >
      <h2 className="text-xs font-semibold text-(--color-text)">You're set</h2>
      <p className="mt-0.5 text-xs text-(--color-text-muted)">A few things that save time.</p>
      <ul className="mt-2 divide-y divide-(--color-border-subtle)">
        {tips.map((tip) => (
          <li key={tip.title} className={cn('flex gap-3 py-2', tip.onboard && 'items-center')}>
            {keys && (
              <span className="w-14 shrink-0 text-xs text-(--color-text-2)">
                {tip.key ? <Kbd>{tip.lead}</Kbd> : tip.lead}
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-semibold text-(--color-text)">{tip.title}</span>
              <span className="block text-xs text-(--color-text-muted)">{tip.detail}</span>
            </span>
            {tip.onboard && onboardSent && (
              <span role="status" className="inline-flex shrink-0 items-center gap-1 px-1 text-xs text-(--color-text-muted)">
                <Check size={14} aria-hidden="true" />
                Saved
              </span>
            )}
            {tip.onboard && !onboardSent && (
              <Button
                type="button"
                size="xs"
                variant="secondary"
                onClick={() => useOnboardStore.getState().show()}
                className="shrink-0 pointer-coarse:min-h-9 phone:min-h-(--phone-control)"
              >
                Start
              </Button>
            )}
          </li>
        ))}
      </ul>
      <div className="mt-2.5 flex items-center justify-between gap-2 text-meta text-(--color-text-muted)">
        <span className="min-w-0">
          {keys ? <>All shortcuts: <Kbd>{shortcutLabel(APP_SHORTCUTS.shortcutsHelp, os)}</Kbd></> : 'Change the model later in Settings → Model providers.'}
        </span>
        <Button type="button" size="sm" variant="primary" onClick={close} className="pointer-coarse:min-h-9 phone:min-h-(--phone-control)">
          Done
        </Button>
      </div>
    </section>
  )
}
