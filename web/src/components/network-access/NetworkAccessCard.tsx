/**
 * NetworkAccessCard — desktop-only switch that lets phones and other
 * computers on the LAN connect to the builtin backend with an access key,
 * without installing the CLI. Mounted by AppBackendPanel in the desktop shell
 * (Settings → Local servers and the Server dialog).
 */
import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { ConnectQrCode } from '@/components/ConnectQrCode'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Callout } from '@/components/ui/callout'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { PanelRow } from '@/components/ui/panel-row'
import { PanelSection } from '@/components/ui/panel-section'
import { TEXT } from '@/components/settings/tokens'
import { getPlatform, type OS } from '@/hooks/use-platform'
import { cn } from '@/lib/utils'
import { shake } from '@/lib/shake'
import {
  DEFAULT_NETWORK_ACCESS_PORT,
  getNetworkAccessKey,
  getNetworkAccessStatus,
  setNetworkAccess,
  setNetworkAccessKey,
  type NetworkAccessStatus,
} from '@/lib/app-network-access'
import { buildConnectLink } from '@/lib/links/connect-link'
import { accessKeyMachine, KEY_UNKNOWN, knownKey, shownKey, shownQrLink, type AccessKeyEvent } from './access-key-state'
import { CHANGE_IDLE, isChanging, networkChangeStep } from './network-change-state'

function message(err: unknown): string {
  if (err instanceof Error) return err.message
  return typeof err === 'string' ? err : 'Network access failed.'
}

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // Clipboard denied: the value stays visible for manual copying.
  }
}

/**
 * What to check when devices cannot connect. The app cannot see a firewall
 * block from this machine (connections to itself skip the firewall). A
 * command is kept apart from the sentence, so it shows as a code line.
 */
export function firewallHint(os: OS, port: number): { text: string; commands: string[] } | null {
  if (os === 'windows') {
    return { text: 'If devices can\u2019t connect, make sure this Wi-Fi is set to a Private network in Windows settings; the OpenAgentd firewall rule only covers Private networks.', commands: [] }
  }
  if (os === 'linux') {
    return {
      text: 'If devices can\u2019t connect, open the port in your firewall (ufw or firewalld):',
      commands: [`sudo ufw allow ${port}/tcp`, `sudo firewall-cmd --add-port=${port}/tcp`],
    }
  }
  if (os === 'macos') {
    return { text: 'If devices can\u2019t connect and the macOS firewall is on, allow incoming connections for openagentd in System Settings \u203a Network \u203a Firewall.', commands: [] }
  }
  return null
}

/** The firewall hint: its sentence, then each command as a code line with Copy. */
export function FirewallHint({ os, port }: { os: OS; port: number }) {
  const hint = firewallHint(os, port)
  if (!hint) return null
  return (
    <div className="space-y-1.5">
      <p>{hint.text}</p>
      {hint.commands.map((command) => (
        <div key={command} className="flex items-center gap-2">
          <code className={CODE_BOX}>{command}</code>
          <Button type="button" variant="secondary" size="sm" onClick={() => void copy(command)} aria-label={`Copy ${command}`}>
            Copy
          </Button>
        </div>
      ))}
    </div>
  )
}

export function NetworkAccessCard({ extraRows }: {
  /**
   * More ways in, as rows of the same section (Settings → Local servers adds the
   * account's devices connecting directly).
   */
  extraRows?: ReactNode
} = {}) {
  const [status, setStatus] = useState<NetworkAccessStatus | null>(null)
  const [port, setPort] = useState(String(DEFAULT_NETWORK_ACCESS_PORT))
  // The access key (``access-key-state``), in a ref so a read that answers
  // can tell whether the key changed meanwhile; ``keyView`` mirrors it for drawing.
  const accessKey = useRef(KEY_UNKNOWN)
  const [keyView, setKeyView] = useState(KEY_UNKNOWN)
  const moveKey = useCallback((event: AccessKeyEvent) => {
    accessKey.current = accessKeyMachine.transition(accessKey.current, event)
    setKeyView(accessKey.current)
  }, [])
  const keyReads = useRef(0)
  const [customKey, setCustomKey] = useState('')
  const [networkChange, sendChange] = useReducer(networkChangeStep, CHANGE_IDLE)
  const pending = isChanging(networkChange)
  // Each flow says its own failure where it happened: the switch, port and
  // status under the network rows; reading or replacing the key beside the key.
  const [networkError, setNetworkError] = useState<string | null>(null)
  const [keyError, setKeyError] = useState<string | null>(null)
  const [confirmKey, setConfirmKey] = useState<{ next: string | null } | null>(null)
  const portRef = useRef<HTMLInputElement>(null)
  const customKeyRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let cancelled = false
    getNetworkAccessStatus()
      .then((next) => {
        if (cancelled) return
        setStatus(next)
        setPort(String(next.requested_port))
      })
      .catch((err: unknown) => {
        if (!cancelled) setNetworkError(message(err))
      })
    return () => { cancelled = true }
  }, [])

  /** Runs a change; resolves true when it succeeded (no error came back). */
  async function run(action: () => Promise<NetworkAccessStatus>, setError: (error: string | null) => void): Promise<boolean> {
    // Every control that sends a change is disabled while one is out.
    if (pending) return false
    sendChange({ type: 'send' })
    setError(null)
    try {
      const next = await action()
      setStatus(next)
      setPort(String(next.requested_port))
      if (next.error) {
        setError(next.error)
        return false
      }
      return true
    } catch (err) {
      setError(message(err))
      return false
    } finally {
      sendChange({ type: 'settle' })
    }
  }

  function toggle(enabled: boolean) {
    const parsed = Number(port)
    if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
      setNetworkError(PORT_RANGE_ERROR)
      shake(portRef.current)
      return
    }
    moveKey({ type: 'forget' })
    void run(() => setNetworkAccess(enabled, parsed), setNetworkError)
  }

  /** The key, read once; null when the read failed or the key changed meanwhile. */
  async function loadKey(): Promise<string | null> {
    const known = knownKey(accessKey.current)
    if (known) return known
    const seq = ++keyReads.current
    moveKey({ type: 'read', seq })
    try {
      const stored = await getNetworkAccessKey()
      moveKey(stored ? { type: 'readDone', seq, key: stored } : { type: 'readFailed', seq })
      if (stored) setKeyError(null)
    } catch (err) {
      moveKey({ type: 'readFailed', seq })
      setKeyError(message(err))
    }
    return knownKey(accessKey.current)
  }

  async function toggleReveal() {
    if (shownKey(accessKey.current)) {
      moveKey({ type: 'hide' })
      return
    }
    if (await loadKey()) moveKey({ type: 'reveal' })
  }

  async function copyKey() {
    const value = await loadKey()
    if (value) await copy(value)
  }

  async function toggleQr() {
    if (shownQrLink(accessKey.current)) {
      moveKey({ type: 'hideQr' })
      return
    }
    const urls = status?.lan_urls ?? []
    if (!urls.length) return
    const value = await loadKey()
    if (value) moveKey({ type: 'showQr', link: buildConnectLink({ urls, key: value }) })
  }

  function replaceKey(next: string | null) {
    moveKey({ type: 'forget' })
    void run(() => setNetworkAccessKey(next), setKeyError).then((ok) => {
      // A refused key shakes the field and stays in it to be fixed.
      if (ok) setCustomKey('')
      else shake(customKeyRef.current)
    })
  }

  const enabled = status?.enabled ?? false
  const listening = status?.listening ?? false
  const sidecarRunning = status?.sidecar_running ?? false
  const switchOn = enabled || listening
  const hintPort = listening && status?.port ? status.port : null
  const revealedKey = shownKey(keyView)
  const qrLink = shownQrLink(keyView)

  return (
    <div className="space-y-8">
      <PanelSection
        title="Local network"
        description="Let phones and other computers on your local network use this computer."
        flush
      >
        <PanelRow
          label="Allow devices on your network to connect"
          labelId="network-access-label"
          description={sidecarRunning
            ? 'Phones and other computers connect to this computer with the access key below.'
            : 'Start OpenAgentd on this computer first.'}
        >
          <Switch
            aria-labelledby="network-access-label"
            checked={switchOn}
            onCheckedChange={toggle}
            disabled={pending || !status || !sidecarRunning}
          />
        </PanelRow>

        <PanelRow
          label="Port"
          htmlFor="network-access-port"
          description={
            status?.fallback && status.port ? (
              <span role="status">Port {status.requested_port} was in use; listening on {status.port}.</span>
            ) : (
              'Used when network access turns on. Turn it off to change the port.'
            )
          }
        >
          <Input
            ref={portRef}
            id="network-access-port"
            value={port}
            onChange={(event) => {
              setPort(event.target.value.replace(/\D/g, ''))
              // The port's own complaint goes with the next keystroke; a refused change stays said.
              if (networkError === PORT_RANGE_ERROR) setNetworkError(null)
            }}
            inputMode="numeric"
            className="h-9 w-28 font-mono"
            disabled={pending || switchOn}
          />
        </PanelRow>

        {networkError ? (
          <div className="px-4 py-3">
            <Callout tone="error" role="alert">{networkError}</Callout>
          </div>
        ) : null}

        {extraRows}
      </PanelSection>

      {listening ? (
        <PanelSection title="Connect a device" flush>
            <PanelRow
              label="Address"
              description="Open it on the other device, or scan the QR code."
              stack
            >
              <div className="space-y-2">
                {status?.lan_urls.length ? (
                  status.lan_urls.map((url) => (
                    <div key={url} className="flex items-center gap-2">
                      <code className={CODE_BOX}>{url}</code>
                      <Button type="button" variant="secondary" size="sm" onClick={() => void copy(url)} aria-label={`Copy ${url}`}>
                        Copy
                      </Button>
                    </div>
                  ))
                ) : (
                  <p className={TEXT.hint}>
                    Listening on port {status?.port}. No local network address was found; use this computer&apos;s IP address.
                  </p>
                )}
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => void toggleQr()}
                  disabled={pending || !status?.lan_urls.length}
                >
                  {qrLink ? 'Hide QR' : 'Show QR'}
                </Button>
                {qrLink ? (
                  <div className="flex flex-col items-center gap-3 rounded-control border border-(--color-border-subtle) bg-(--bg-page) p-5">
                    <ConnectQrCode value={qrLink} />
                    <p className={cn('max-w-xs text-center', TEXT.hint)}>
                      Scan with your phone&apos;s camera to open OpenAgentd and connect. The code contains the access key.
                    </p>
                  </div>
                ) : null}
              </div>
            </PanelRow>

            <PanelRow
              label="This computer's access key"
              description="Every device needs it. Changing it disconnects devices that use the old one."
              stack
            >
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <code data-testid="network-access-key" className={CODE_BOX}>
                    {revealedKey ?? '••••••••••••••••'}
                  </code>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button type="button" variant="secondary" size="sm" onClick={() => void toggleReveal()} disabled={pending}>
                      {revealedKey ? 'Hide' : 'Show'}
                    </Button>
                    <Button type="button" variant="secondary" size="sm" onClick={() => void copyKey()} disabled={pending} aria-label="Copy key">
                      Copy
                    </Button>
                    <Button type="button" variant="danger" size="sm" onClick={() => setConfirmKey({ next: null })} disabled={pending}>
                      Regenerate…
                    </Button>
                  </div>
                </div>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    ref={customKeyRef}
                    aria-label="Custom access key"
                    value={customKey}
                    onChange={(event) => setCustomKey(event.target.value)}
                    placeholder="Or use your own key (16+ characters)"
                    type="password"
                    className="h-9 min-w-0 flex-1"
                    disabled={pending}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="h-9"
                    onClick={() => setConfirmKey({ next: customKey })}
                    disabled={pending || customKey.trim().length === 0}
                  >
                    Use key…
                  </Button>
                </div>
                {keyError ? <Callout tone="error" role="alert">{keyError}</Callout> : null}
              </div>
            </PanelRow>
        </PanelSection>
      ) : null}

      <ConfirmDialog
        open={confirmKey !== null}
        onOpenChange={(open) => { if (!open) setConfirmKey(null) }}
        title={confirmKey?.next === null ? 'Regenerate the access key?' : 'Replace the access key?'}
        description="Every device that uses the old key disconnects and needs the new key to connect again."
        confirmLabel={confirmKey?.next === null ? 'Regenerate key' : 'Use new key'}
        onConfirm={() => { if (confirmKey) replaceKey(confirmKey.next) }}
      />

      <Callout tone="warning" title="Before you share access">
        <div className="space-y-2">
          {hintPort ? <FirewallHint os={getPlatform().os} port={hintPort} /> : null}
          <p>
            Anyone with the key controls this computer&apos;s agents, and traffic is plain HTTP: use it only on
            networks you trust. Access ends when the app quits.
          </p>
        </div>
      </Callout>
    </div>
  )
}

const PORT_RANGE_ERROR = 'Choose a port between 1024 and 65535.'

const CODE_BOX = 'min-w-0 flex-1 truncate rounded-control border border-(--color-border-subtle) bg-(--bg-page) px-2.5 py-2 font-mono text-xs text-(--color-text) select-text'
