/**
 * GettingStartedCard: the first-run card after a model connects (and
 * whenever Getting started is asked for). Three things a newcomer would not
 * find alone: telling the agent about them (the ``/onboard`` form,
 * `components/onboard`; Saved once it was sent in this app run), asking for a
 * plan, and what runs without asking, changed right here.
 */
import { Check } from 'lucide-react'

import type { PermissionPreset } from '@/api/client'
import { Button } from '@/components/ui/button'
import { failureToast } from '@/lib/failure-toast'
import { usePermissionSettingsQuery, useUpdatePermissionSettingsMutation } from '@/queries/usePermissionSettingsQuery'
import { useGettingStartedStore } from '@/stores/useGettingStartedStore'
import { useOnboardStore } from '@/stores/useOnboardStore'
import { useToastStore } from '@/stores/useToastStore'
import { SetupCard, SetupRow } from './SetupCard'

/** What the agent may do unasked, and what Change switches it to. */
const RUNS: Record<PermissionPreset, { title: string; detail: string; change: PermissionPreset }> = {
  developer: { title: 'It runs everything without asking', detail: 'Change this if you want it to ask first.', change: 'ask_first' },
  ask_first: { title: 'It asks before running a command', detail: 'Also before deleting files or using the web.', change: 'developer' },
  restricted: { title: 'It runs no commands', detail: 'Change this if you want it to ask first.', change: 'ask_first' },
}

export function GettingStartedCard() {
  const offered = useGettingStartedStore((s) => s.offered)
  const close = useGettingStartedStore((s) => s.close)
  const preset = usePermissionSettingsQuery().data?.preset
  const update = useUpdatePermissionSettingsMutation()
  const onboardSent = useOnboardStore((s) => s.sent)
  if (!offered) return null
  const runs = preset && RUNS[preset]
  const change = () => {
    if (!runs) return
    update.mutate({ preset: runs.change }, { onError: (err) => useToastStore.getState().push(failureToast("Couldn't save permissions", err)) })
  }

  return (
    <SetupCard label="You're set" title="You're set">
      <ul className="mt-1 divide-y divide-(--color-border-subtle)">
        <SetupRow title="Tell it about you" detail="Your name, your work and how you like replies.">
          {onboardSent ? (
            <span role="status" className="inline-flex items-center gap-1 text-xs text-(--color-text-muted)">
              <Check size={16} aria-hidden="true" />
              Saved
            </span>
          ) : (
            <Button onClick={() => useOnboardStore.getState().show()}>Start</Button>
          )}
        </SetupRow>
        <SetupRow title="Ask for a plan first" detail="It writes the steps. You comment, then approve." />
        {runs && (
          <SetupRow title={runs.title} detail={runs.detail}>
            <Button aria-label="Change what it may do without asking" pending={update.isPending} disabled={update.isPending} onClick={change}>Change</Button>
          </SetupRow>
        )}
      </ul>
      <div className="mt-2 flex justify-end">
        <Button variant="primary" onClick={close}>Done</Button>
      </div>
    </SetupCard>
  )
}
