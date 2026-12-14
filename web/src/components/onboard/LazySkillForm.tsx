/**
 * The skill form, loaded on first use. It mounts once first opened and then
 * stays mounted so closing still fades out.
 */
import type { ComponentProps } from 'react'

import { lazySurface, useSurfaceMounted } from '@/lib/lazy-surface'
import { useSkillFormStore } from '@/stores/useSkillFormStore'

const Form = lazySurface(() => import('./SkillForm'), 'SkillForm')

export function SkillForm(props: ComponentProps<typeof Form>) {
  const open = useSkillFormStore((s) => s.request !== null)
  return useSurfaceMounted(open) ? <Form {...props} /> : null
}
