/**
 * The loading screen: the logo splash on a desktop, the app's own shape
 * (PhoneShellSkeleton) on a phone, so the native splash hands over to
 * something that already looks like the app. Route fallbacks and the
 * deep-link routes that open a modal and hand the URL back draw this.
 */
import type { ReactNode } from 'react'

import { PhoneShellSkeleton } from '@/components/phone/PhoneShellSkeleton'
import { Splash } from '@/components/ui/splash'
import { useIsPhone } from '@/hooks/use-is-phone'

export function LoadingSplash({ label = 'Loading OpenAgentd', message = 'Loading OpenAgentd…', back, actions }: {
  label?: string
  message?: ReactNode
  /** Back, in the phone bar's leading slot or with the actions elsewhere. */
  back?: ReactNode
  actions?: ReactNode
}) {
  const isPhone = useIsPhone()
  if (isPhone) return <PhoneShellSkeleton label={label} message={message} back={back} />
  return <Splash label={label} pulse message={message} actions={back || actions ? <>{back}{actions}</> : undefined} />
}
