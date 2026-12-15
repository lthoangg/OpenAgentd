/**
 * The ``/onboard`` form, loaded on first use. It mounts once first opened, or
 * once the idle prefetch has run, and then stays mounted so closing still
 * fades out.
 */
import type { ComponentProps } from 'react'

import { lazySurface, useSurfaceMounted } from '@/lib/lazy-surface'
import { useOnboardStore } from '@/stores/useOnboardStore'

const Form = lazySurface(() => import('./OnboardForm'), 'OnboardForm')

export function OnboardForm(props: ComponentProps<typeof Form>) {
  const open = useOnboardStore((s) => s.open)
  return useSurfaceMounted(open) ? <Form {...props} /> : null
}
