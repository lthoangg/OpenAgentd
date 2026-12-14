/**
 * DirectSessionsRow — the Settings → Local servers switch for direct sessions:
 * the account's devices reach this computer on the home network with their
 * account keys instead of through the relay. Shown only while this
 * computer is in an account as a server, as a row of "Let other devices
 * connect" (`NetworkAccessCard`). It is not network access (the access key)
 * and shares nothing with it.
 */
import { useEffect, useReducer } from 'react'

import { getDirectSetting, setDirectSetting, type DirectSetting } from '@/api/cloud'
import { ApiValidationError } from '@/api/client/_shared'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { PanelRow } from '@/components/ui/panel-row'
import { Switch } from '@/components/ui/switch'
import { TEXT } from '@/components/settings/tokens'
import { getPlatform, type OS } from '@/hooks/use-platform'
import { cn } from '@/lib/utils'
import { useCloudStatusQuery } from '@/queries/cloud'
import { DIRECT_IDLE, directSessionsStep } from './direct-sessions-state'

/** What the OS may ask the first time, per platform. */
export function directFirewallNote(os: OS): string | null {
  if (os === 'macos') return 'If the macOS firewall is on, macOS asks once to accept incoming connections. Allow it, or devices use your account instead.'
  if (os === 'windows') return 'Windows asks once to allow OpenAgentd on private networks. If it\u2019s refused, devices use your account instead.'
  return null
}

export function DirectSessionsRow() {
  const status = useCloudStatusQuery().data
  const server = status?.state === 'connected' && status.server !== false
  const [directSessions, send] = useReducer(directSessionsStep, DIRECT_IDLE)

  // Read the setting while this computer is a server; forget it when it stops being one.
  useEffect(() => {
    if (!server) send({ type: 'serverLost' })
    else if (directSessions.kind === 'idle') send({ type: 'load' })
  }, [server, directSessions.kind])

  // The read runs while the state says loading (the first one, and each Retry).
  useEffect(() => {
    if (directSessions.kind !== 'loading') return
    let cancelled = false
    getDirectSetting()
      .then((setting) => { if (!cancelled) send({ type: 'loaded', setting }) })
      .catch((err: unknown) => {
        // An older server without the route (404): nothing to show. Anything else may pass: Retry.
        if (!cancelled) send({ type: 'loadFailed', missing: err instanceof ApiValidationError && err.status === 404, message: errorText(err, 'Couldn\u2019t read the setting.') })
      })
    return () => { cancelled = true }
  }, [directSessions.kind])

  if (!server || directSessions.kind === 'unsupported') return null

  const setting: DirectSetting | null = directSessions.kind === 'ready' || directSessions.kind === 'saving' ? directSessions.setting : null
  const error = directSessions.kind === 'ready' ? directSessions.error : directSessions.kind === 'failed' ? directSessions.message : null

  function toggle(on: boolean) {
    send({ type: 'toggle' })
    setDirectSetting(on)
      .then((next) => send({ type: 'saved', setting: next }))
      .catch((err: unknown) => send({ type: 'saveFailed', message: errorText(err, 'Couldn\u2019t change the setting.') }))
  }

  const note = directFirewallNote(getPlatform().os)
  const description = setting?.on
    ? setting.port
      ? `Only devices in your account can connect, with their account keys. Listening on port ${setting.port}.`
      : 'Only devices in your account can connect, with their account keys. Waiting for a local network.'
    : 'Your devices connect through your account.'

  return (
    <>
      <PanelRow
        label="Let your account's devices connect directly on this network"
        labelId="direct-sessions-label"
        description={description}
      >
        <Switch
          aria-labelledby="direct-sessions-label"
          checked={setting?.on ?? false}
          onCheckedChange={toggle}
          disabled={directSessions.kind !== 'ready'}
        />
      </PanelRow>
      {setting?.on && note ? <p className={cn('px-4 pb-3', TEXT.hint)}>{note}</p> : null}
      {error ? (
        <div className="flex items-start gap-2 px-4 py-3">
          <Callout tone="error" role="alert">{error}</Callout>
          {directSessions.kind === 'failed' ? (
            <Button variant="secondary" size="sm" onClick={() => send({ type: 'load' })}>Retry</Button>
          ) : null}
        </div>
      ) : null}
    </>
  )
}

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback
}
