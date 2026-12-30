/**
 * Signing in to a provider with an account, as a task card at the app root
 * (``task-cards``): folded or open, it is one mounted component, so the
 * login goes on while its card is folded, Settings closes or another
 * session opens. It ends when signed in or on Cancel sign-in.
 */
import { failureToast } from '@/lib/failure-toast'
import { useCallback, useEffect, useRef, useState } from 'react'
import { CheckCircle2, Loader2, TerminalSquare } from 'lucide-react'
import { CopyButton } from '@/components/ui/copy-button'
import { useQueryClient } from '@tanstack/react-query'

import { configureDefaultModel, oauthLoginStream, submitOAuthCallback, type OAuthLoginEvent, } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { TaskCard, TaskLine } from '@/components/task-cards/TaskCard'
import { queryKeys } from '@/queries'
import { forgetProviderUsageKey } from '@/queries/providerUsageCache'
import { invalidateModelSetup } from '@/queries/model-setup'
import { openExternalUrl } from '@/lib/open-external'
import type { SignInRequest } from '@/stores/useTaskCardStore'
import { useToastStore } from '@/stores/useToastStore'
import {
  justSignedIn,
  loginAccount,
  loginError,
  loginEvents,
  loginWorking,
  NO_LOGIN,
  oauthLoginMachine,
  streamOf,
  type OAuthLoginStep,
} from './oauth-login-state'
import { deviceCodeHelp, eventLabel, supportsMultipleCredentials } from './providerUtils'

export function OAuthLoginCard({ provider, credentialId, accountLabel, renewsProviderSignIn = false, open, onOpen, onFold, onEnd }: SignInRequest & {
  /** The card shows; else its line. */
  open: boolean
  onOpen: () => void
  onFold: () => void
  /** Signed in, or called off: the task leaves. */
  onEnd: () => void
}) {
  const [code, setCode] = useState('')
  // The login (oauth-login-state). A ref, so the stream's callbacks read
  // where it is now and a move says what it left; ``login`` mirrors it.
  const oauthLogin = useRef(NO_LOGIN)
  const [login, setLogin] = useState(NO_LOGIN)
  /** Makes a move and returns the state it left. */
  const move = useCallback((step: OAuthLoginStep) => {
    const from = oauthLogin.current
    oauthLogin.current = oauthLoginMachine.transition(from, step)
    setLogin(oauthLogin.current)
    return from
  }, [])
  // Once: a strict-mode remount goes on with the attempt it made.
  useEffect(() => {
    if (oauthLogin.current.kind === 'closed') move({ type: 'open' })
  }, [move])
  const end = useRef(onEnd)
  useEffect(() => { end.current = onEnd })
  const queryClient = useQueryClient()
  // Account the login writes to. The stream reports it on its events
  // (multi-credential plugins); until then it is the reconnect target.
  const credentialIdRef = useRef(credentialId)
  const accountNow = useCallback(() => loginAccount(oauthLogin.current) ?? credentialIdRef.current, [])
  // Read through a ref: the login stream effect must not restart when the list
  // refreshes mid-login and this flips.
  const renewsProviderSignInRef = useRef(renewsProviderSignIn)
  useEffect(() => {
    renewsProviderSignInRef.current = renewsProviderSignIn
    credentialIdRef.current = credentialId
  })
  // A renewed sign-in is a new reading: drop what was held for exactly that
  // account (or the provider-wide one), cooldown or sign-in block included.
  // Adding a different account touches neither.
  const renewUsage = useCallback(() => {
    const account = accountNow()
    if (account) forgetProviderUsageKey(queryClient, provider.id, account)
    else if (renewsProviderSignInRef.current) forgetProviderUsageKey(queryClient, provider.id)
  }, [queryClient, provider.id, accountNow])
  const events = loginEvents(login)
  const error = loginError(login)
  const latest = events.at(-1)
  const deviceEvent = events.find((event) => event.event === 'device_code')
  const isWorking = loginWorking(login)

  const stream = streamOf(login)
  const streamN = stream?.n
  const streamMode = stream?.mode
  useEffect(() => {
    if (streamN === undefined) return undefined
    const n = streamN
    const abort = new AbortController()
    oauthLoginStream(
      provider.id,
      {
        onEvent: () => undefined,
        onOAuthEvent: (event: OAuthLoginEvent) => {
          // A late event of a superseded stream must not touch the new one.
          if (abort.signal.aborted) return
          const uri = event.verification_uri
          const opened = uri !== undefined && loginEvents(oauthLogin.current).some((e) => e.verification_uri === uri)
          const from = move({ type: 'event', n, event })
          if (uri && !opened) void openExternalUrl(uri)
          if (justSignedIn(from, oauthLogin.current)) {
            // A signed-in-again account is a new reading: drop what was held, cooldown included.
            renewUsage()
            void queryClient.invalidateQueries({ queryKey: queryKeys.settings.providerModels(provider.id) })
            void queryClient.invalidateQueries({ queryKey: queryKeys.settings.providers() })
            void queryClient.invalidateQueries({ queryKey: queryKeys.agentFiles.registry() })
            const model = event.suggested_model
            if (model) {
              void configureDefaultModel(model)
                .then(({ set }) => {
                  // The model was set only now: refetch after.
                  void invalidateModelSetup(queryClient)
                  useToastStore.getState().push({
                    tone: 'success',
                    title: `Signed in to ${provider.label}`,
                    // Only a first model is set; a chosen one is kept.
                    description: set ? `New sessions use ${model}.` : undefined,
                  })
                })
                .catch((err: unknown) => {
                  useToastStore.getState().push(failureToast("Couldn't set the default model", err))
                })
            } else {
              useToastStore.getState().push({ tone: 'success', title: `Signed in to ${provider.label}` })
            }
            end.current()
          }
        },
        onError: (err) => {
          if (!abort.signal.aborted) move({ type: 'stream_failed', n, message: err.message })
        },
      },
      abort.signal,
      streamMode === 'browser' ? 'browser' : undefined,
      credentialId,
    )
    return () => abort.abort()
  }, [streamN, streamMode, credentialId, provider.id, provider.label, queryClient, renewUsage, move])

  const hasAccounts = supportsMultipleCredentials(provider) && (provider.stored_credentials?.length ?? 0) > 0
  // The product leads: it is what the person subscribed to.
  const title = credentialId
    ? `Sign in to ${provider.label} again`
    : hasAccounts
      ? `Add a ${provider.label} account`
      : `Sign in to ${provider.label}`
  const hasCode = Boolean(deviceEvent?.user_code)
  const doWhat = hasCode ? 'Sign in in your browser and enter this code.' : 'Sign in in your browser.'
  // While the code waits there is one thing to act on: no status row above it.
  const showStatus = !hasCode || latest?.event === 'token_acquired' || latest?.event === 'verifying'

  const again = () => {
    move({ type: 'retry' })
    onOpen()
  }

  if (!open) {
    return error ? (
      <TaskLine text={`Couldn't sign in to ${provider.label}`}>
        <Button type="button" variant="quiet" size="xs" onClick={onEnd}>Dismiss</Button>
        <Button type="button" size="xs" onClick={again}>Retry</Button>
      </TaskLine>
    ) : (
      <TaskLine text={`Finish signing in to ${provider.label}`}>
        <Button type="button" size="xs" onClick={onOpen}>Open</Button>
      </TaskLine>
    )
  }

  return (
    <TaskCard
      title={title}
      onFold={onFold}
      footer={(
        <>
          {error && <p role="alert" className="mb-2 max-h-24 scroll-y text-sm text-(--color-error) [overflow-wrap:anywhere]">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" size="sm" variant={error ? 'secondary' : 'quiet'} onClick={onEnd}>Cancel sign-in</Button>
            {error && <Button type="button" size="sm" variant="primary" onClick={again}>Retry</Button>}
          </div>
        </>
      )}
    >
      <div className="min-w-0 space-y-3">
        <p className="text-xs text-(--color-text-2)">
          {credentialId
            ? `Sign in with the same account${accountLabel ? ` (${accountLabel})` : ''}.`
            : hasAccounts
              ? 'Sign in with another account. New sessions then take turns across your accounts.'
              : doWhat}
          {' You can fold this and keep working.'}
        </p>
        {showStatus && (
          <div className="flex items-center gap-3 rounded-control border border-(--color-border-subtle) bg-(--bg-key) p-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-control border border-(--color-border-subtle) bg-(--bg-card) text-(--color-accent)">
              {isWorking ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
            </div>
            <p className="text-sm text-(--color-text)">{latest ? eventLabel(latest) : 'Starting…'}</p>
          </div>
        )}
        {deviceEvent?.user_code && (
          <div className="overflow-hidden rounded-md bg-(--bg-key)">
            <div className="p-3 text-center sm:p-5">
              <p className="text-meta text-(--color-text-muted)">Code to enter</p>
              <div className="mt-2 flex flex-col items-center justify-center gap-3 sm:flex-row">
                <p className="min-w-0 max-w-full break-all font-mono text-stat font-semibold tracking-[0.12em] text-(--color-text) sm:tracking-[0.18em]">{deviceEvent.user_code}</p>
                <CopyButton label="Copy code" text={deviceEvent.user_code} size="toolbar" />
              </div>
              <p className="mx-auto mt-2 max-w-sm text-xs leading-relaxed text-(--color-text-muted)">
                {deviceCodeHelp(provider.id)}
              </p>
              {deviceEvent.verification_uri && (
                <Button className="mt-4" size="sm" variant="primary" onClick={() => void openExternalUrl(deviceEvent.verification_uri!)}>
                  Open the sign-in page
                </Button>
              )}
            </div>
            {provider.id === 'codex' && streamMode !== 'browser' && oauthLoginMachine.can(login, { type: 'use_browser' }) && (
              <div className="border-t border-(--color-border-subtle) bg-(--bg-page)/70 p-3 text-left sm:p-4">
                <p className="text-xs text-(--color-text)">Work or school account?</p>
                <p className="mt-1 text-xs leading-relaxed text-(--color-text-muted)">
                  If the page says your admin must turn this kind of sign-in on, use browser sign-in instead.
                </p>
                <Button
                  className="mt-3 w-full"
                  size="sm"
                  variant="secondary"
                  onClick={() => move({ type: 'use_browser' })}
                >
                  Use browser sign-in instead
                </Button>
              </div>
            )}
          </div>
        )}
        {latest?.event === 'code_required' && (
          <form
            className="space-y-2 rounded-control border border-(--color-border-subtle) bg-(--bg-page) p-3"
            onSubmit={(event) => {
              event.preventDefault()
              // A second press in the same frame finds the code already sent.
              if (!oauthLoginMachine.can(oauthLogin.current, { type: 'submit_code' })) return
              const n = oauthLogin.current.n
              move({ type: 'submit_code' })
              submitOAuthCallback(provider.id, code, accountNow()).then(
                (result) => {
                  if (!justSignedIn(move({ type: 'code_accepted', n, suggested_model: result.suggested_model }), oauthLogin.current)) return
                  renewUsage()
                  void queryClient.invalidateQueries({ queryKey: queryKeys.settings.providerModels(provider.id) })
                  void queryClient.invalidateQueries({ queryKey: queryKeys.settings.providers() })
                  void queryClient.invalidateQueries({ queryKey: queryKeys.agentFiles.registry() })

                  useToastStore.getState().push({ tone: 'success', title: `Signed in to ${provider.label}` })
                  end.current()
                },
                (err: unknown) => move({ type: 'code_failed', n, message: err instanceof Error ? err.message : String(err) }),
              )
            }}
          >
            <label className="block text-xs text-(--color-text-muted)">
              Paste the address or code your browser ended on
              <Input value={code} onChange={(event) => setCode(event.target.value)} className="mt-1 min-h-9" autoComplete="off" />
            </label>
            <Button type="submit" size="sm" className="w-full sm:w-auto" disabled={!code.trim()} pending={login.kind === 'checking-code'}>
              Finish signing in
            </Button>
          </form>
        )}
        {events.length > 0 && (
          <details className="rounded-control border border-(--color-border-subtle) bg-(--bg-page) p-3">
            <summary className="flex cursor-pointer items-center gap-2 text-xs text-(--color-text-muted)">
              <TerminalSquare size={13} aria-hidden="true" />
              Technical details
            </summary>
            <div className="mt-3 max-h-40 min-w-0 space-y-2 scroll-y">
              {events.map((event, index) => (
                <p key={`${event.event}-${index}`} className="min-w-0 text-xs text-(--color-text-muted) [overflow-wrap:anywhere]">
                  <span className="font-mono text-(--color-text)">{event.event}</span>
                  {event.message ? ` · ${event.message}` : ''}
                </p>
              ))}
            </div>
          </details>
        )}
      </div>
    </TaskCard>
  )
}
