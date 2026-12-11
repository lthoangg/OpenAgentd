/**
 * UsageProfileCard — the one question after first setup: "How will you use
 * OpenAgentd?". Writing software keeps Developer (every tool runs without
 * asking); Other work picks Ask first, so the agent asks before running a
 * command, deleting files or using the web. Skip changes nothing. The
 * answer is the permission preset itself (Settings → Permissions): nothing
 * else is stored, and no job title is asked for; the roles are examples.
 *
 * Shown only while the permissions are untouched, so someone who already
 * chose a preset or wrote rules is not asked again; the getting-started
 * card follows either way.
 */
import { useEffect } from 'react'

import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { failureToast } from '@/lib/failure-toast'
import { usePermissionSettingsQuery, useUpdatePermissionSettingsMutation } from '@/queries/usePermissionSettingsQuery'
import { useGettingStartedStore } from '@/stores/useGettingStartedStore'
import { useToastStore } from '@/stores/useToastStore'

const OPTION = cn(
  'flex min-w-0 flex-1 flex-col gap-0.5 rounded-control bg-(--bg-key) px-3 py-2.5 text-left transition-colors',
  'hover:bg-(--color-fill-key-hover) disabled:opacity-50 phone:min-h-(--phone-control)',
)

export function UsageProfileCard() {
  const answer = useGettingStartedStore((s) => s.answerProfile)
  const permissions = usePermissionSettingsQuery()
  const update = useUpdatePermissionSettingsMutation()
  const push = useToastStore((s) => s.push)
  const data = permissions.data
  const touched = data !== undefined && (data.preset !== 'developer' || data.presets.developer.rules.length > 0)

  useEffect(() => {
    // A failed load must not hold the first run behind a question.
    if (touched || permissions.isError) answer()
  }, [touched, permissions.isError, answer])

  if (!data || touched) return null

  const otherWork = () => {
    update.mutate({ preset: 'ask_first' }, {
      onSuccess: answer,
      onError: (err) => push(failureToast("Couldn't save permissions", err)),
    })
  }

  return (
    <section
      aria-label="How will you use OpenAgentd?"
      className="w-full rounded-surface border border-(--color-border-subtle) bg-(--bg-card) p-3 text-left"
    >
      <h2 className="text-xs font-semibold text-(--color-text)">How will you use OpenAgentd?</h2>
      <p className="mt-0.5 text-xs text-(--color-text-muted)">
        This sets what the agent may do without asking. You can change it in Settings → Permissions.
      </p>
      <div className="mt-2.5 flex flex-col gap-2 min-[560px]:flex-row">
        <button type="button" className={OPTION} disabled={update.isPending} onClick={answer}>
          <span className="text-xs font-semibold text-(--color-text)">Writing software</span>
          <span className="text-xs text-(--color-text-muted)">Runs commands and edits files without asking.</span>
          <span className="mt-1 text-meta text-(--color-text-muted)">Software engineer, data scientist, DevOps, student learning to code</span>
        </button>
        <button type="button" className={OPTION} disabled={update.isPending} onClick={otherWork}>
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
