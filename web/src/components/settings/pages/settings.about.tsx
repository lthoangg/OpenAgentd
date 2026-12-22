/**
 * Settings → About OpenAgentd — app identity, this app's version, app
 * updates (desktop and mobile shells), the first-run intro on request, and
 * community links. The server's
 * version and its update sit on its row in Settings → Local servers.
 */
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { AlertTriangle } from 'lucide-react'

import { PRIVACY_URL } from '@/components/AiDataConsent'

import { ReleaseNotesButton } from '@/components/ReleaseNotesDialog'
import { SettingsPage } from '@/components/settings/SettingsPage'
import { PanelRow } from '@/components/ui/panel-row'
import { PanelSection } from '@/components/ui/panel-section'
import { TEXT } from '@/components/settings/tokens'
import { Button } from '@/components/ui/button'
import { Chip, type ChipTone } from '@/components/ui/chip'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { PanelLinkRow } from '@/components/ui/link-row'
import { SectionCard } from '@/components/ui/section-card'
import { Mark, Wordmark } from '@/components/brand/Logo'
import { isMobileApp } from '@/lib/mobile-app'
import { getPlatform } from '@/hooks/use-platform'
import { clientLabel, clientVersion, versionSkew, WEB_BUILD_VERSION } from '@/lib/app-version'
import { checkForUpdates, downloadUpdate, hasInAppUpdates, installUpdate, updatesByPackage, type UpdateStatus } from '@/lib/updater'
import { openExternalUrl } from '@/lib/open-external'
import { cn } from '@/lib/utils'
import { useHealthQuery } from '@/queries/useHealthQuery'
import { useUpdateUsageCountMutation, useUsageCountQuery } from '@/queries/useUsageCountQuery'
import { Switch } from '@/components/ui/switch'
import { dispatchAppEvent, APP_EVENTS } from '@/lib/app-events'
import { failureToast } from '@/lib/failure-toast'
import { useGettingStartedStore } from '@/stores/useGettingStartedStore'
import { useIsPhone } from '@/hooks/use-is-phone'
import { startNewSession } from '@/lib/new-session'
import { getChatWorkspaceEntry, loadLastWorkspace } from '@/utils/workspace'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useToastStore } from '@/stores/useToastStore'
import { errorMessage } from '@/utils/errors'
import { ErrorDetails } from '@/components/ui/error-details'
import { aboutUpdateMachine, UPDATE_IDLE, type AboutUpdateEvent, type UpdateAction } from './about-update-state'

// ── Identity ──────────────────────────────────────────────────────────────

const TAGLINE = 'The coding agent that shows its work'
const WEBSITE_URL = 'https://openagentd.dev'
const RELEASES_URL = 'https://github.com/lthoangg/openagentd/releases/latest'

/** "See release notes" reads as the link it is, like every other link in Settings. */
const RELEASE_NOTES_LINK = 'mt-1.5 underline decoration-(--color-border-strong) hover:decoration-current'

function IdentityCard({ version }: { version?: string }) {
  return (
    <SectionCard>
      <div className="flex items-center gap-4 px-4 py-5 sm:px-5">
        <Mark size={56} className="shrink-0 text-(--color-text)" />
        <div className="min-w-0 flex-1">
          <Wordmark mark={false} height={20} title="OpenAgentd" className="block text-(--color-text)" />
          <p className={cn('mt-0.5', TEXT.hint)}>{TAGLINE}</p>
          {/* The version itself is under Version, once. */}
          {version && <ReleaseNotesButton className={RELEASE_NOTES_LINK} version={version} />}
        </div>
      </div>
    </SectionCard>
  )
}

// ── Version ───────────────────────────────────────────────────────────────

function useClientVersion(): string | undefined {
  const [version, setVersion] = useState<string | undefined>(WEB_BUILD_VERSION)
  useEffect(() => {
    let cancelled = false
    void clientVersion().then((v) => { if (!cancelled && v) setVersion(v) })
    return () => { cancelled = true }
  }, [])
  return version
}

/** What an app older than its server does about it, where this app gets its updates. */
function appUpdateAdvice(): string {
  const { isTauri, os } = getPlatform()
  if (isTauri && os === 'ios') return 'Update it from TestFlight or the App Store'
  if (updatesByPackage()) return 'Install the newer .deb'
  return 'Update the app'
}

function skewMessage(client: string, server: string): { warn: boolean; text: string } | null {
  const skew = versionSkew(client, server)
  if (skew.kind === 'major-minor') {
    return {
      warn: true,
      text: skew.newer === 'client'
        ? 'The server is older than this app. Update the server to use every feature.'
        : `This app is older than the server. ${appUpdateAdvice()} to use every feature.`,
    }
  }
  if (skew.kind === 'patch') {
    return {
      warn: false,
      text: `Patch versions differ (the ${skew.newer} is newer); they work together.`,
    }
  }
  return null
}

/**
 * This app's version, and a word when it and its server are far enough
 * apart to matter. The server's own version is on its row in Computers.
 */
function VersionSection({ client, server }: { client?: string; server?: string }) {
  const skew = client && server ? skewMessage(client, server) : null

  return (
    <PanelSection title="Version" flush>
      <PanelRow label={clientLabel()} description="The app on this device.">
        <span className="text-sm tabular-nums text-(--color-text)">{client ? `v${client}` : 'unknown'}</span>
      </PanelRow>
      {skew ? (
        <p
          role={skew.warn ? 'alert' : 'status'}
          className={cn(
            'flex items-start gap-2 px-4 py-3 sm:px-5',
            TEXT.hint,
            skew.warn && 'text-(--accent-orange-text)',
          )}
        >
          {skew.warn && <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />}
          <span>{skew.text}</span>
        </p>
      ) : null}
    </PanelSection>
  )
}

// ── Updates ───────────────────────────────────────────────────────────────

/** Linux: the app is a .deb, which nothing inside the app can replace. */
function PackageUpdatesSection() {
  return (
    <PanelSection title="Updates" flush>
      <PanelRow
        label={clientLabel()}
        description="To update, install the newer .deb from the releases page, or run the install command again."
      >
        <Button size="sm" variant="secondary" onClick={() => void openExternalUrl(RELEASES_URL)}>
          Open releases page
        </Button>
      </PanelRow>
    </PanelSection>
  )
}

function UpdatesSection() {
  // One action at a time and the updater's last word (about-update-state).
  // A ref, so a second press in the same frame finds the first running;
  // ``update`` mirrors it for drawing.
  const aboutUpdate = useRef(UPDATE_IDLE)
  const [update, setUpdate] = useState(UPDATE_IDLE)
  const move = (event: AboutUpdateEvent) => {
    aboutUpdate.current = aboutUpdateMachine.transition(aboutUpdate.current, event)
    setUpdate(aboutUpdate.current)
  }
  const { status, action } = update
  const pending = update.kind === 'busy'
  const [confirmRestart, setConfirmRestart] = useState(false)
  const mobile = isMobileApp()

  /** Starts an action unless one runs; false when it did not start. */
  const begin = (event: Extract<AboutUpdateEvent, { type: UpdateAction }>): boolean => {
    if (!aboutUpdateMachine.can(aboutUpdate.current, event)) return false
    move(event)
    return true
  }

  async function onCheck() {
    if (!begin({ type: 'check' })) return
    try {
      const found = await checkForUpdates(false)
      // The desktop's one decision is the restart, as in the update notice:
      // a found update downloads without a second button. Android asks first
      // (an APK, on what may be mobile data).
      if (found.status === 'available' && !mobile) {
        move({ type: 'progress', status: { ...found, status: 'downloading' } })
        move({ type: 'settled', status: await downloadUpdate() })
      } else {
        move({ type: 'settled', status: found })
      }
    } catch (error) {
      move({ type: 'failed', message: errorMessage(error) })
    }
  }

  async function onDownload() {
    if (!begin({ type: 'download' })) return
    try {
      move({ type: 'settled', status: await downloadUpdate() })
    } catch (error) {
      move({ type: 'failed', message: errorMessage(error) })
    }
  }

  async function onInstall() {
    if (!begin({ type: 'install' })) return
    if (mobile) {
      // Android hands off to the system installer and returns; the system
      // replaces the app if the user confirms.
      try {
        await installUpdate()
        move({ type: 'handed_off' })
      } catch (error) {
        move({ type: 'failed', message: errorMessage(error) })
      }
      return
    }
    try {
      const RESTART_TIMEOUT_MS = 60_000
      await Promise.race([
        installUpdate(),
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error('Restart timed out. Quit and reopen OpenAgentd.')),
            RESTART_TIMEOUT_MS,
          ),
        ),
      ])
    } catch (error) {
      move({ type: 'failed', message: errorMessage(error) })
    }
  }

  const showNotes = status?.version && (status.status === 'available' || status.status === 'downloaded')

  return (
    <PanelSection title="Updates" flush>
      <PanelRow
        label={
          <span className="flex items-center gap-2">
            {clientLabel()}
            <Chip tone={statusChip(status).tone} spinner={statusChip(status).spinner}>{statusChip(status).label}</Chip>
          </span>
        }
        description={
          <>
            <span role="status">{status?.status === 'error' ? FAILED[action] : statusDescription(status, mobile)}</span>
            {status?.status === 'error' && <ErrorDetails of={`the update ${action === 'check' ? 'check' : action}`} error={status.message} />}
            {showNotes ? (
              <ReleaseNotesButton className="mt-1.5 block" version={status.version!} fallbackNotes={status.notes} />
            ) : null}
          </>
        }
      >
        <Button size="sm" variant="secondary" pending={pending && action === 'check'} disabled={pending} onClick={() => void onCheck()}>
          Check for updates
        </Button>
        {status?.status === 'available' && mobile ? (
          <Button size="sm" variant="primary" pending={pending && action === 'download'} disabled={pending} onClick={() => void onDownload()}>
            Download
          </Button>
        ) : null}
        {status?.status === 'downloaded' ? (
          <Button size="sm" variant="primary" disabled={pending} onClick={() => setConfirmRestart(true)}>
            {mobile ? 'Install update…' : 'Restart to update…'}
          </Button>
        ) : null}
      </PanelRow>
      <ConfirmDialog
        open={confirmRestart}
        onOpenChange={setConfirmRestart}
        tone="default"
        title={mobile ? 'Install the update?' : 'Restart OpenAgentd to update?'}
        description={mobile
          ? 'Android asks you to confirm. OpenAgentd closes while it updates; agents keep running on the server.'
          : 'OpenAgentd restarts to finish the update. Running agents stop for the restart and resume when it is back.'}
        confirmLabel={mobile ? 'Install update' : 'Restart to update'}
        onConfirm={() => { void onInstall() }}
      />
    </PanelSection>
  )
}

/** What failed and what to do next; the updater's own words go behind Details. */
const FAILED: Record<UpdateAction, string> = {
  check: "Couldn't check for updates. Check your connection, then check again.",
  download: "Couldn't download the update. Check your connection, then download again.",
  install: "Couldn't install the update. Quit and reopen OpenAgentd, then install again.",
}

/** The update's state as a chip: words in sentence case, a spinner while it works. */
function statusChip(status: UpdateStatus | null): { label: string; tone: ChipTone; spinner?: boolean } {
  switch (status?.status) {
    case 'checking': return { label: 'Checking…', tone: 'neutral', spinner: true }
    case 'available': return { label: 'Update available', tone: 'warning' }
    case 'downloading': return { label: 'Downloading…', tone: 'neutral', spinner: true }
    case 'downloaded': return { label: 'Ready to install', tone: 'warning' }
    case 'installing': return { label: 'Installing…', tone: 'neutral', spinner: true }
    case 'up_to_date': return { label: 'Up to date', tone: 'success' }
    case 'error': return { label: 'Failed', tone: 'error' }
    default: return { label: 'Not checked', tone: 'neutral' }
  }
}

function statusDescription(status: UpdateStatus | null, mobile = false): string {
  if (!status) return 'Check for app updates from here. Automatic checks also run in the background.'
  if (status.message) return status.message
  if (status.status === 'checking') return 'Checking for updates…'
  if (status.status === 'available') {
    return `OpenAgentd ${status.version} is available. Current version: ${status.current_version}.`
  }
  if (status.status === 'downloading') return `Downloading OpenAgentd ${status.version}…`
  if (status.status === 'downloaded') {
    return mobile ? `OpenAgentd ${status.version} is ready to install.` : `OpenAgentd ${status.version} is ready. It installs when the app restarts.`
  }
  if (status.status === 'installing') {
    return mobile ? 'Opening the installer…' : 'Installing the update. OpenAgentd will restart when installation completes.'
  }
  if (status.status === 'up_to_date') return `OpenAgentd ${status.current_version} is the latest version.`
  return 'Check for app updates from here.'
}

// ── Usage count ───────────────────────────────────────────────────────────

const USAGE_COUNT_PRIVACY_URL = 'https://openagentd.dev/privacy/#usage-count'

/**
 * The daily anonymous usage count of the server this app is connected to
 * (``appv3_api::usage_count``). Shown wherever that server counts; the
 * phone apps reach a computer's server, so its owner can turn it off there too.
 */
function UsageCountSection() {
  const query = useUsageCountQuery()
  const update = useUpdateUsageCountMutation()
  const data = query.data
  if (!data || !data.counting_build) return null
  const description = data.env_off
    ? `Turned off by ${data.env_off} in this server's environment.`
    : 'Once a day: a random install ID, the version, the OS and the CPU type. Never your sessions, files or account.'
  return (
    <PanelSection title="Usage count" flush>
      <PanelRow label="Send an anonymous usage count" htmlFor="usage-count" description={description}>
        <Switch
          id="usage-count"
          checked={data.enabled && !data.env_off}
          disabled={!!data.env_off || update.isPending}
          onCheckedChange={(checked) => update.mutate({ enabled: checked }, {
            onError: (cause) => useToastStore.getState().push(failureToast("Couldn't save the usage count setting", cause)),
          })}
        />
      </PanelRow>
      <PanelLinkRow external label="What is sent" hint="The privacy policy lists each field and how long it is kept." onClick={() => void openExternalUrl(USAGE_COUNT_PRIVACY_URL)} />
    </PanelSection>
  )
}

// ── Getting started ───────────────────────────────────────────────────────

/** The intro again: the question and the tips, on a new session. */
function GettingStartedSection() {
  const phone = useIsPhone()
  const navigate = useNavigate()
  const show = () => {
    useGettingStartedStore.getState().offer()
    useSettingsStore.getState().closeSettings()
    const workspace = loadLastWorkspace()?.path ?? getChatWorkspaceEntry()?.path
    // A phone's Settings sits over Sessions, where the chat's handler has no
    // workspace and changes nothing on screen: push the new draft from here.
    if (phone && workspace) startNewSession({ navigate, workspace })
    // An event, not the key: Settings still blocks keys until it unmounts.
    else dispatchAppEvent(APP_EVENTS.newSession)
  }
  return (
    <PanelSection title="Getting started" flush>
      <PanelRow label="Take the intro again" description="Pick how you use OpenAgentd, then see the tips.">
        <Button type="button" size="sm" variant="secondary" onClick={show}>Show again</Button>
      </PanelRow>
    </PanelSection>
  )
}

// ── Community ─────────────────────────────────────────────────────────────

const COMMUNITY_LINKS: readonly { href: string; title: string; body: string }[] = [
  { href: WEBSITE_URL, title: 'Website', body: 'Features, downloads, and setup guides at openagentd.dev.' },
  { href: 'https://discord.gg/cz6GQHQUMg', title: 'Discord server', body: 'Join the chat, ask questions, and get help from the community.' },
  { href: 'https://www.facebook.com/groups/1256361676707935', title: 'Facebook group', body: 'Connect with other OpenAgentd users and maintainers on Facebook.' },
  { href: PRIVACY_URL, title: 'Privacy policy', body: 'What the apps send to your server and the AI providers it uses.' },
]

/** One link of Community and support: a row like every other settings row, text only. */
function CommunityLink({ href, title, body }: (typeof COMMUNITY_LINKS)[number]) {
  return <PanelLinkRow external label={title} hint={body} onClick={() => void openExternalUrl(href)} />
}

// ── Page ──────────────────────────────────────────────────────────────────

export function AboutSettingsPage() {
  const serverVersion = useHealthQuery().data?.version
  const client = useClientVersion()

  return (
    <SettingsPage title="About OpenAgentd">
      <IdentityCard version={client ?? serverVersion} />

      <VersionSection client={client} server={serverVersion} />

      {/* Updates come from the desktop and mobile shells; the browser build has none. */}
      {hasInAppUpdates() && <UpdatesSection />}
      {updatesByPackage() && <PackageUpdatesSection />}

      <GettingStartedSection />

      <UsageCountSection />

      <PanelSection
        title="Community and support"
        description="Ask questions, share what you built, and follow along."
        flush
      >
        {COMMUNITY_LINKS.map((link) => <CommunityLink key={link.href} {...link} />)}
      </PanelSection>
    </SettingsPage>
  )
}
