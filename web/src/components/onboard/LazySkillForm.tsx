/**
 * The skill form, loaded on first use. It mounts once first opened and then
 * stays mounted so closing still fades out. A chunk that fails to load shows
 * its own card over the app.
 */
import type { ComponentProps } from 'react'
import { useState } from 'react'

import { lazySurface, useSurfaceMounted } from '@/lib/lazy-surface'
import { ViewErrorBoundary } from '@/components/ViewErrorBoundary'
import { useSkillFormStore } from '@/stores/useSkillFormStore'

const Form = lazySurface(() => import('./SkillForm'), 'SkillForm')

export function SkillForm(props: ComponentProps<typeof Form>) {
  const open = useSkillFormStore((s) => s.request !== null)
  const close = useSkillFormStore((s) => s.close)
  const [failed, setFailed] = useState(false)
  if (!useSurfaceMounted(open)) return null
  return (
    <ViewErrorBoundary
      resetKey={open}
      title="Couldn't show the skill form"
      description="The rest of the app still works."
      onClose={close}
      onCaught={() => setFailed(true)}
    >
      {(open || !failed) && <Form {...props} />}
    </ViewErrorBoundary>
  )
}
