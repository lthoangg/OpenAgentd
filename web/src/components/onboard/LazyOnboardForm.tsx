/**
 * The ``/onboard`` form, loaded on first use. It mounts once first opened, or
 * once the idle prefetch has run, and then stays mounted so closing still
 * fades out. A chunk that fails to load shows its own card over the app.
 */
import type { ComponentProps } from 'react'
import { useState } from 'react'

import { lazySurface, useSurfaceMounted } from '@/lib/lazy-surface'
import { ViewErrorBoundary } from '@/components/ViewErrorBoundary'
import { useOnboardStore } from '@/stores/useOnboardStore'

const Form = lazySurface(() => import('./OnboardForm'), 'OnboardForm')

export function OnboardForm(props: ComponentProps<typeof Form>) {
  const open = useOnboardStore((s) => s.open)
  const close = useOnboardStore((s) => s.close)
  const [failed, setFailed] = useState(false)
  if (!useSurfaceMounted(open)) return null
  return (
    <ViewErrorBoundary
      resetKey={open}
      title="Couldn't show the onboarding form"
      description="The rest of the app still works."
      onClose={close}
      onCaught={() => setFailed(true)}
    >
      {/* The form stays mounted so closing fades it out; a surface that
          failed has nothing to fade, and stays unmounted after Close until
          it is opened again — which tries the load once more. */}
      {(open || !failed) && <Form {...props} />}
    </ViewErrorBoundary>
  )
}
