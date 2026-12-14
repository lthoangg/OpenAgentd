/**
 * UsageProfileCard — the one question after first setup: "How will you use
 * OpenAgentd?". Writing software keeps Developer (every tool runs without
 * asking); Other work picks Ask first, so the agent asks before running a
 * command, deleting files or using the web. Skip changes nothing. The
 * answer is the permission preset itself (Settings → Permissions): nothing
 * else is stored, and no job title is asked for; the roles are examples.
 *
 * At first setup it shows only while the permissions are untouched, so
 * someone who already chose a preset or wrote rules is not asked; the
 * getting-started card follows either way. Asked again on request (Settings
 * → About), it always shows, marks the preset in force and saves a change.
 */
import { useEffect } from 'react'

import type { PermissionPreset } from '@/api/client'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { failureToast } from '@/lib/failure-toast'
import { usePermissionSettingsQuery, useUpdatePermissionSettingsMutation } from '@/queries/usePermissionSettingsQuery'
import { useAgentSettingsQuery } from '@/queries'
import { useGettingStartedStore } from '@/stores/useGettingStartedStore'
import { useToastStore } from '@/stores/useToastStore'

const OPTION = cn(
  'flex min-w-0 flex-1 flex-col gap-0.5 rounded-control bg-(--bg-key) px-3 py-2.5 text-left transition-colors',
  'hover:bg-(--color-fill-key-hover) disabled:opacity-50 phone:min-h-(--phone-control)',
  'aria-pressed:ring-2 aria-pressed:ring-(--color-accent)',
)

export function UsageProfileCard() {
  const answer = useGettingStartedStore((s) => s.answerProfile)
  const again = useGettingStartedStore((s) => s.again)
  const permissions = usePermissionSettingsQuery()
  const model = useAgentSettingsQuery().data?.model
  const update = useUpdatePermissionSettingsMutation()
  const push = useToastStore((s) => s.push)
  const data = permissions.data
  const touched = !again && data !== undefined && (data.preset !== 'developer' || data.presets.developer.rules.length > 0)

  useEffect(() => {
    // A failed load must not hold the first run behind a question.
    if (touched || permissions.isError) answer()
  }, [touched, permissions.isError, answer])

  if (!data || touched) return null

  // Developer is what a first run starts on, so only a change writes.
  const choose = (preset: PermissionPreset) => {
    if (data.preset === preset) return answer()
    update.mutate({ preset }, {
      onSuccess: answer,
      onError: (err) => push(failureToast("Couldn't save permissions", err)),
    })
  }
  const marked = (preset: PermissionPreset) => (again ? data.preset === preset : undefined)

  return (
    <section
      aria-label="How will you use OpenAgentd?"
      className="w-full rounded-surface border border-(--color-border-subtle) bg-(--bg-card) p-3 text-left"
    >
      <h2 className="text-xs font-semibold text-(--color-text)">How will you use OpenAgentd?</h2>
      <p className="mt-0.5 text-xs text-(--color-text-muted)">
        This sets what the agent may do without asking. You can change it in Settings → Permissions.
      </p>
      {model && <p className="mt-1.5 text-meta text-(--color-text-muted)">Replies use {model}.</p>}
      <div className="mt-2.5 flex flex-col gap-2 min-[560px]:flex-row">
        <button type="button" className={OPTION} aria-pressed={marked('developer')} disabled={update.isPending} onClick={() => choose('developer')}>
          <span className="text-xs font-semibold text-(--color-text)">Writing software</span>
          <span className="text-xs text-(--color-text-muted)">Runs commands and edits files without asking.</span>
          <span className="mt-1 text-meta text-(--color-text-muted)">Software engineer, data scientist, DevOps, student learning to code</span>
        </button>
        <button type="button" className={OPTION} aria-pressed={marked('ask_first')} disabled={update.isPending} onClick={() => choose('ask_first')}>
          <span className="text-xs font-semibold text-(--color-text)">Other work</span>
          <span className="text-xs text-(--color-text-muted)">Asks before running a command, deleting files or using the web.</span>
          <span className="mt-1 text-meta text-(--color-text-muted)">Designer, analyst, marketer, researcher, writer, founder, operations</span>
        </button>
      </div>
      <div className="mt-2.5 flex justify-end">
        <Button type="button" size="sm" variant="quiet" disabled={update.isPending} onClick={answer} className="pointer-coarse:min-h-9 phone:min-h-(--phone-control)">
          Skip
        </Button>
      </div>
    </section>
  )
}
