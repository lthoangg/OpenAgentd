import { useMemo, useState } from 'react'
import { cn } from '@/lib/utils'
import { formatFullDateTime } from '@/utils/format'

import { cancelMcpSignIn, type ServerStatus } from '@/api/client'
import {
  useApproveMcpServerMutation,
  useConnectMcpOAuthMutation,
  useSignOutMcpServerMutation,
  useDeleteMcpServerMutation,
  useMcpServerQuery,
  useRestartMcpServerMutation,
  useRevokeMcpServerMutation,
  useUpdateMcpServerMutation,
} from '@/queries'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useToastStore } from '@/stores/useToastStore'
import { EditorDeleteRow } from '@/components/settings/EditorDeleteRow'
import { EditorSubHeader } from '@/components/settings/EditorSubHeader'
import { ConnectorIcon } from '@/components/ConnectorIcon'
import { SaveBar } from '@/components/settings/SaveBar'
import { McpServerForm } from '@/components/settings/McpServerForm'
import { McpSignInWaiting } from '@/components/settings/McpSignInWaiting'
import {
  draftEquals,
  draftFromServerBody,
  draftToServerBody,
  validateDraft,
  type McpServerDraft,
} from '@/components/settings/McpServerDraft'
import { Button } from '@/components/ui/button'
import { ErrorDetails } from '@/components/ui/error-details'
import { PanelSection } from '@/components/ui/panel-section'
import { PanelRow } from '@/components/ui/panel-row'
import { Callout } from '@/components/ui/callout'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { INLINE_CODE, InlineCode } from '@/components/ui/inline-code'
import { mcpServerStatus } from '@/components/mcp-server-status'
import { EDITOR_BODY, TEXT } from '@/components/settings/tokens'
import { SettingsLoadError, SettingsSkeleton } from '@/components/settings/SettingsPage'
import { commandLine } from '@/utils/command-line'
import { errorMessage } from '@/utils/errors'
import { failureToast } from '@/lib/failure-toast'

interface McpServerDetailPageProps {
  name: string
  onBack: () => void
}

export function ConnectorDetailPage({ name, onBack }: McpServerDetailPageProps) {
  const push = useToastStore((s) => s.push)
  const serverQ = useMcpServerQuery(name)
  const updateMut = useUpdateMcpServerMutation()
  const deleteMut = useDeleteMcpServerMutation()
  const restartMut = useRestartMcpServerMutation()
  const connectOAuthMut = useConnectMcpOAuthMutation()
  const signOutMut = useSignOutMcpServerMutation()
  const approveMut = useApproveMcpServerMutation()
  const revokeMut = useRevokeMcpServerMutation()

  const seedDraft = useMemo<McpServerDraft | null>(() => {
    if (serverQ.data?.name !== name) return null
    const cfg = serverQ.data?.config
    if (!cfg) return null
    return draftFromServerBody(name, cfg)
  }, [name, serverQ.data?.config, serverQ.data?.name])

  const [draft, setDraft] = useState<McpServerDraft | null>(seedDraft)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [confirmLeave, setConfirmLeave] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)

  const [seededFor, setSeededFor] = useState<string | null>(null)
  if (seedDraft && seededFor !== name) {
    setSeededFor(name)
    setDraft(seedDraft)
    setSaveError(null)
  }

  const dirty = !!seedDraft && !!draft && !draftEquals(draft, seedDraft)
  const fieldErrors = draft ? validateDraft(draft, { isNew: false }) : null
  const invalid = fieldErrors !== null
  const firstError = fieldErrors ? Object.values(fieldErrors)[0] : null

  const handleSave = async () => {
    if (!draft) return
    setSaveError(null)
    if (invalid) { setSaveError(firstError ?? 'Form has validation errors.'); return }
    const result = draftToServerBody(draft)
    if (!result.ok) { setSaveError(result.error); return }
    try {
      await updateMut.mutateAsync({ name, server: result.body })
      push({ tone: 'success', title: `Saved "${name}"`, description: 'Applies to your next message.' })
    } catch (err) {
      const msg = errorMessage(err)
      setSaveError(msg)
      push(failureToast(`Couldn't save "${name}"`, err))
    }
  }

  const handleDelete = async () => {
    try {
      await deleteMut.mutateAsync(name)
      push({ tone: 'success', title: `Deleted "${name}"` })
      onBack()
    } catch (err) {
      push(failureToast(`Couldn't delete "${name}"`, err))
    }
  }

  const handleRestart = async () => {
    try {
      await restartMut.mutateAsync(name)
      push({ tone: 'success', title: `Restarted "${name}"` })
    } catch (err) {
      push(failureToast(`Couldn't restart "${name}"`, err, 'Check its command and settings, then restart it.'))
    }
  }

  const handleSignOut = async () => {
    try {
      await signOutMut.mutateAsync(name)
      push({ tone: 'success', title: `Signed out of "${name}"` })
    } catch (err) {
      push(failureToast(`Couldn't sign out of "${name}"`, err, 'Retry in a moment.'))
    }
  }

  const handleConnectOAuth = async () => {
    try {
      await connectOAuthMut.mutateAsync(name)
      push({ tone: 'success', title: `Signed in to "${name}"` })
    } catch (err) {
      push(failureToast(`Couldn't sign in to "${name}"`, err, 'Check its address, then sign in again.'))
    }
  }

  const server = serverQ.data
  // A server a plugin bundle brings belongs to the bundle: it has no form, no
  // Save and no Delete here, only a way to restart it.
  const plugin = server?.plugin ?? null
  // A server a workspace ships belongs to its `.agents/mcp.json` the same way,
  // and runs once the user allows it.
  const project = server?.project ?? null
  const owned = !!plugin || !!project
  const label = project?.name ?? name
  const failed = server?.enabled && server.state === 'error' && server.error

  const handleApproval = async (allow: boolean) => {
    try {
      await (allow ? approveMut : revokeMut).mutateAsync(name)
      push({ tone: 'success', title: allow ? `Allowed "${label}"` : `Revoked "${label}"` })
    } catch (err) {
      push(failureToast(allow ? `Couldn't allow "${label}"` : `Couldn't revoke "${label}"`, err, 'Retry in a moment.'))
    }
  }
  // Back goes through the same unsaved-changes check as closing Settings.
  const guardedBack = () => {
    if (dirty) setConfirmLeave(true)
    else onBack()
  }

  return (
    <div className="flex h-full flex-col">
      <EditorSubHeader
        kind="mcp"
        name={label}
        leading={server?.gallery ? <ConnectorIcon name={server.gallery.name} icon={server.gallery.icon} /> : undefined}
        path={owned ? undefined : '.openagentd/config/mcp.json'}
        dirty={dirty}
        invalid={invalid}
        saving={updateMut.isPending}
        error={saveError}
        validationHint={firstError}
        onBack={guardedBack}
      />

      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
        <div className={`${EDITOR_BODY} flex flex-col gap-8`}>
          {serverQ.isLoading && <SettingsSkeleton label="Loading connector" />}
          {serverQ.isError && (
            <SettingsLoadError
              message={`Couldn't load ${name}.`}
              error={serverQ.error}
              retrying={serverQ.isFetching}
              onRetry={() => { void serverQ.refetch() }}
            />
          )}

          {server && (
            <>
              <StatusCard server={server} />

              {failed && (
                <Callout
                  tone="error"
                  role="alert"
                  title={failureTitle(server)}
                  action={<Button onClick={() => void handleRestart()} pending={restartMut.isPending}>{restartMut.isPending ? 'Retrying…' : 'Retry'}</Button>}
                >
                  <ErrorDetails of={label} error={server.error} />
                </Callout>
              )}

              {server.state === 'auth_required' && (
                <Callout
                  tone="warning"
                  title="Needs sign-in"
                  action={
                    <Button variant="secondary"
                      onClick={handleConnectOAuth} disabled={connectOAuthMut.isPending || !server.enabled}>
                      {connectOAuthMut.isPending ? 'Signing in…' : 'Sign in'}
                    </Button>
                  }
                >
                  {server.enabled
                    ? 'Sign in so agents can use its tools.'
                    : plugin
                      ? 'Turn the plugin on in Plugins before you sign in.'
                      : 'Turn it on and save before you sign in.'}
                  {connectOAuthMut.isPending && <McpSignInWaiting className="mt-2" onCancel={() => void cancelMcpSignIn(name)} />}
                </Callout>
              )}

              {project ? (
                <ProjectServerConfig
                  server={server}
                  file={`${project.workspace}/.agents/mcp.json`}
                  pending={approveMut.isPending || revokeMut.isPending}
                  onApproval={(allow) => void handleApproval(allow)}
                />
              ) : plugin ? (
                <PluginServerConfig server={server} plugin={plugin} />
              ) : draft ? (
                <McpServerForm value={draft} onChange={setDraft} isNew={false} disabled={updateMut.isPending} errors={fieldErrors} />
              ) : (
                <PanelSection title="Configuration">
                  <p className="text-xs text-(--color-text-muted)">
                    No saved configuration found. It may have been removed from <InlineCode>mcp.json</InlineCode>.
                  </p>
                </PanelSection>
              )}

              <RestartCard
                // A failed one has Retry where it says what failed.
                onRestart={failed ? null : handleRestart}
                pending={restartMut.isPending}
                enabled={server.enabled && server.state !== 'needs_approval'}
                dirty={dirty}
                plugin={plugin}
                project={!!project}
                signOut={server.signed_in && signsInWithOAuth(server) ? { run: () => void handleSignOut(), pending: signOutMut.isPending } : null}
              />
              {!owned && (
                <EditorDeleteRow
                  thing="connector"
                  description="Removes it from mcp.json."
                  onDelete={() => setDeleteOpen(true)}
                  pending={deleteMut.isPending}
                />
              )}
            </>
          )}
        </div>
      </div>

      {!owned && (
        <SaveBar
          draft={{
            dirty,
            canSave: dirty && !invalid && !updateMut.isPending,
            isSaving: updateMut.isPending,
            save: handleSave,
            reset: () => {
              if (seedDraft) setDraft(seedDraft)
              setSaveError(null)
            },
          }}
          onSave={() => { void handleSave() }}
          saveBlockedReason={invalid ? (firstError ?? 'Fix the errors above to save.') : null}
        />
      )}

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`Delete "${name}"?`}
        description="It is removed from mcp.json and its tools stop working."
        confirmLabel="Delete connector"
        onConfirm={handleDelete}
      />

      <ConfirmDialog
        open={confirmLeave}
        onOpenChange={setConfirmLeave}
        title="Discard changes?"
        description="Your unsaved changes will be lost."
        confirmLabel="Discard changes"
        onConfirm={onBack}
      />
    </div>
  )
}

// ── Status ───────────────────────────────────────────────────────────────────

/** What could not be started or reached, by the name the user gave it. */
function failureTitle(server: ServerStatus): string {
  const config = server.config
  if (config?.transport === 'stdio') return `Couldn't start ${config.command}`
  return config?.url ? `Couldn't connect to ${config.url}` : "Couldn't start this connector"
}

/** The state in words, or null where a notice under the card already says it. */
function stateText(server: ServerStatus): string | null {
  if (server.enabled && (server.state === 'error' || server.state === 'auth_required')) return null
  if (server.enabled && server.state === 'ready') {
    return server.started_at ? `Running since ${formatFullDateTime(new Date(server.started_at))}` : 'Running'
  }
  return mcpServerStatus(server).label
}

function StatusCard({ server }: { server: ServerStatus }) {
  const state = stateText(server)
  const source = server.plugin ? `Plugin ${server.plugin}` : server.project ? 'This workspace' : null
  if (!state && !source && server.tool_names.length === 0) return null
  return (
    <PanelSection title="Status" flush>
      {state && <PanelRow label="State"><span className={TEXT.hint}>{state}</span></PanelRow>}
      {source && <PanelRow label="From"><span className={TEXT.hint} title={server.project?.workspace}>{source}</span></PanelRow>}
      {server.tool_names.length > 0 && (
        <PanelRow label={`Tools ${server.tool_names.length}`} stack>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-meta text-(--color-text-muted)">
            {server.tool_names.map((tool) => <li key={tool} className="[overflow-wrap:anywhere]">{tool}</li>)}
          </ul>
        </PanelRow>
      )}
    </PanelSection>
  )
}

// ── Plugin servers ───────────────────────────────────────────────────────────

/** A whole command or address on its own line: the app's inline code, as a block. */
const CODE_LINE = cn(INLINE_CODE, 'self-start')

/**
 * What a plugin's server runs, or connects to, as text. The bundle owns it, so
 * it is not a form: the server goes on and off with the bundle, in Plugins.
 */
function PluginServerConfig({ server, plugin }: { server: ServerStatus; plugin: string }) {
  const setSection = useSettingsStore((s) => s.setSection)
  const config = server.config
  return (
    <PanelSection title="Configuration" description={`Defined by the plugin ${plugin}. It can't be edited here.`} flush>
      {config?.transport === 'stdio' && (
        <PanelRow label="Command" stack>
          <code className={CODE_LINE}>{commandLine(config.command, config.args)}</code>
        </PanelRow>
      )}
      {config && config.transport !== 'stdio' && (
        <PanelRow label="Address" stack>
          <code className={CODE_LINE}>{config.url}</code>
        </PanelRow>
      )}
      <PanelRow label="Turn on or off" description="It goes on and off with its plugin.">
        <Button variant="secondary" onClick={() => setSection('plugins')}>Open plugins</Button>
      </PanelRow>
    </PanelSection>
  )
}

// ── Manage ───────────────────────────────────────────────────────────────────

/**
 * What a workspace's server runs, or connects to, as text: the workspace's
 * `.agents/mcp.json` owns it. It runs once allowed, as its entry is now; a
 * changed entry asks again.
 */
function ProjectServerConfig({
  server, file, pending, onApproval,
}: {
  server: ServerStatus
  file: string
  pending: boolean
  onApproval: (allow: boolean) => void
}) {
  const config = server.config
  const waiting = server.state === 'needs_approval'
  return (
    <PanelSection title="Configuration" description={`Defined in ${file}. Edit that file to change it.`} flush>
      {config?.transport === 'stdio' && (
        <PanelRow label="Command" stack>
          <code className={CODE_LINE}>{commandLine(config.command, config.args)}</code>
        </PanelRow>
      )}
      {config && config.transport !== 'stdio' && (
        <PanelRow label="Address" stack>
          <code className={CODE_LINE}>{config.url}</code>
        </PanelRow>
      )}
      <PanelRow
        label="Allow it to run"
        description={waiting
          ? 'It runs in this workspace only, once you allow it as it is now.'
          : 'Allowed for this workspace. Revoking stops it; it asks again before it runs.'}
      >
        {waiting ? (
          <Button variant="secondary" disabled={pending} onClick={() => onApproval(true)}>Allow</Button>
        ) : (
          <Button variant="secondary" disabled={pending} onClick={() => onApproval(false)}>Revoke</Button>
        )}
      </PanelRow>
    </PanelSection>
  )
}

/** A web-address connector that signs in at its service (not one whose Authorization header carries its credentials). */
function signsInWithOAuth(server: ServerStatus): boolean {
  const c = server.config
  if (!c || c.transport === 'stdio') return false
  return !!c.oauth || !Object.keys(c.headers ?? {}).some((h) => h.toLowerCase() === 'authorization')
}

function RestartCard({
  onRestart, pending, enabled, dirty, plugin, project = false, signOut,
}: {
  /** Null where Restart has no place: the connector failed. */
  onRestart: (() => void) | null
  pending: boolean
  enabled: boolean
  dirty: boolean
  /** The bundle that owns the server, if any. */
  plugin: string | null
  /** The workspace's `.agents/mcp.json` owns the server. */
  project?: boolean
  /** Sign out of a connector that is signed in. */
  signOut: { run: () => void; pending: boolean } | null
}) {
  if (!onRestart && !signOut) return null
  return (
    <PanelSection title="Manage" flush>
      {onRestart && (
        <PanelRow
          label="Restart"
          description={
            !enabled
              ? project ? 'Allow it first, or turn it on in the workspace\'s file.' : plugin ? 'Turn the plugin on in Plugins first.' : 'Turn it on and save first.'
              : dirty
                ? 'Restart uses the saved settings. Save first to apply your edits.'
                : 'Reconnect to pick up changes or recover from an error.'
          }
        >
          <Button
            variant="secondary"
            onClick={onRestart} disabled={!enabled} pending={pending}
            aria-label={pending ? 'Restarting' : 'Restart connector'}
          >
            {pending ? 'Restarting…' : 'Restart'}
          </Button>
        </PanelRow>
      )}
      {signOut && (
        <PanelRow label="Sign out" description="Forgets this sign-in. The connector stays; sign in again to use it.">
          <Button variant="secondary" onClick={signOut.run} pending={signOut.pending}>
            {signOut.pending ? 'Signing out…' : 'Sign out'}
          </Button>
        </PanelRow>
      )}
    </PanelSection>
  )
}
