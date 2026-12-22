/**
 * Remote control setup, the same three steps on a computer and a phone:
 * Sign in → Add this device → Done (`setup-step.ts` reads them from the
 * account's status).
 *
 * - **Signed out:** what it is for, one **Sign in**, and More options (the
 *   roles, a recovery code, an invitation link). Nothing else is on the
 *   path. A phone adds **Scan QR code** beside Sign in: the device already
 *   in the account shows the code, the new phone scans it.
 * - **Sign in:** the browser opens on the account page with the sign-in
 *   code filled in (in the phone apps, in the system's sign-in window over
 *   the app where there is one; in the apps by itself; in a browser tab from Open page,
 *   so nothing is blocked), and the screen moves on when it is done.
 * - **Add this device**, decided by the account: a new account saves its
 *   recovery code; an account with devices approves this one on one of
 *   them, which is asked by a notification, with the matching code to
 *   compare. The one fallback is the recovery code.
 * - **Done:** said once, with what the consumer adds (a computer offers to
 *   add a phone).
 *
 * The consumer owns the commands (the server's `/api/cloud` on a computer,
 * the shell's on a phone) and keeps this mounted across the steps, so a
 * recovery code asked for while waiting opens when the sign-in is
 * cancelled back to step 1.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

import type { Roles } from '@/api/cloud'
import { deviceLabel } from '@/api/phone-cloud'
import { RecoverWithCode } from '@/components/account/RecoverWithCode'
import { RecoveryStep } from '@/components/account/RecoveryStep'
import { RolesChoice } from '@/components/account/RolesChoice'
import type { SetupStep } from '@/components/account/setup-step'
import { JoinWithLink } from '@/components/settings/pages/join-with-link'
import {
  approveCopy,
  Body,
  FINISH_IN_BROWSER,
  FINISH_SIGNING_IN,
  groupCode,
  NO_APPROVER_LINK,
  noticeCopy,
  OPENS_BROWSER,
  SETUP_STEP_ADD,
  SETUP_STEP_APPROVE,
  SETUP_STEP_DONE,
  SETUP_STEP_SAVE_CODE,
  SETUP_STEP_SIGN_IN,
  type NoticeCopy,
} from '@/components/settings/pages/remote-copy'
import { Button, buttonVariants } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Collapsible } from '@/components/ui/collapsible'
import { FoldChevron } from '@/components/ui/link-row'
import { SectionCard } from '@/components/ui/section-card'
import { openExternalUrl } from '@/lib/open-external'
import { cn } from '@/lib/utils'

/** The parts of a status the steps show; the desktop's and the phone's statuses both fit. */
export type SetupStatusView =
  | { state: 'guest'; notice: string | null; retry_after?: number }
  | { state: 'signing_in'; url: string; return_url?: string; user_code: string; fingerprint: string; recovering?: boolean }
  | { state: 'recovery'; code?: string; check?: [number, number] }
  | { state: 'joining'; code: string | null }
  | { state: 'invited'; fingerprint: string; kind: string | null }
  | { state: 'scanned' }
  | { state: 'confirming'; choices?: [string, string, string] }
  | { state: string }

type SigningIn = Extract<SetupStatusView, { state: 'signing_in' }>

export interface AccountSetupProps {
  status: SetupStatusView
  step: SetupStep
  /** This device in a sentence: "this computer", "this iPhone". */
  thisOne: string
  /** The signed-out card's heading (null where the screen's title says it) and line. */
  intro: { title: string | null; body: string }
  busy: boolean
  /** Another computer's window: the steps show, the buttons do not. */
  readOnly?: boolean
  /** The apps open the browser by themselves; a browser tab opens it from Open page. */
  autoOpen: boolean
  /**
   * A phone: shows the page that returns in the system's sign-in window,
   * over the app. Fails where it cannot; the code in the browser is next.
   */
  openWindow?: () => Promise<void>
  /** The sign-in was started by a button outside this component: open its page once too. */
  openFirst?: boolean
  /** What "No device to approve with?" does where step 1 is not drawn here. */
  onUseRecoveryCode?: () => void
  onSignIn: () => void
  onCancel: () => void
  onRecover: (code: string) => void
  confirmRecovery: { mutate: (groups: { first: string; second: string }) => void; error: Error | null; isPending: boolean }
  onPickNumber: (n: string) => void
  /** A computer joins with an invitation link (More options). */
  onJoin?: (link: string) => void
  /** A computer's roles, chosen before signing in (More options). */
  roles?: { value: Roles; onChange: (roles: Roles) => void }
  /** A phone scans the code its computer shows. */
  onScan?: () => void
  /** The Done step: what follows it (bringing its own close), or OK alone. */
  done?: { next?: ReactNode; onClose: () => void }
  /** The signed-out card's buttons stretch to the width (a phone's first screen). */
  large?: boolean
}

const STEP_TITLE = 'text-sm font-semibold text-(--color-text)'

/** The three steps as a bar, the current one marked. */
export function SetupSteps({ step }: { step: SetupStep }) {
  const second = step.step === 1 ? SETUP_STEP_ADD : step.kind === 'recovery_code' ? SETUP_STEP_SAVE_CODE : SETUP_STEP_APPROVE
  const labels = [SETUP_STEP_SIGN_IN, second, SETUP_STEP_DONE]
  return (
    <ol data-setup-steps="" aria-label="Setup steps" className="flex gap-1.5 text-meta text-(--color-text-muted)">
      {labels.map((label, i) => {
        const n = i + 1
        const current = n === step.step
        return (
          <li
            key={label}
            aria-current={current ? 'step' : undefined}
            className={cn(
              'min-w-0 flex-1 truncate border-t-[3px] pt-1',
              n < step.step || (current && n === 3) ? 'border-(--accent-green)' : current ? 'border-(--color-text)' : 'border-(--color-border-subtle)',
              current && 'font-semibold text-(--color-text)',
            )}
          >
            {n} {label}
          </li>
        )
      })}
    </ol>
  )
}

function Waiting() {
  return <span aria-hidden="true" className="mr-1.5 inline-block size-2.5 animate-spin rounded-full border-2 border-(--color-border) border-t-(--color-text) align-[-1px]" />
}

export function AccountSetup(props: AccountSetupProps) {
  const { status, step, thisOne, busy, readOnly = false, autoOpen, onCancel } = props
  const notice = status.state === 'guest' && 'notice' in status ? status.notice : null
  // More options, and the recovery code inside it: kept across the steps,
  // and open after a wrong recovery code, to try once more.
  const [more, setMore] = useState(notice === 'wrong_recovery_code')
  const [withCode, setWithCode] = useState(notice === 'wrong_recovery_code')
  const [withLink, setWithLink] = useState(false)
  const [seenNotice, setSeenNotice] = useState(notice)
  if (notice !== seenNotice) {
    setSeenNotice(notice)
    if (notice === 'wrong_recovery_code') {
      setMore(true)
      setWithCode(true)
    }
  }

  // The sign-in whose code the person asked for instead of the page that returns.
  const [codeFor, setCodeFor] = useState<string | null>(null)

  const { openWindow } = props
  /** Opens the page that returns by itself; with `code`, or without such a page, the one that asks to approve. */
  const openPage = useCallback((s: SigningIn, code = false) => {
    const showCode = () => {
      setCodeFor(s.user_code)
      void openExternalUrl(s.url)
    }
    if (code || !s.return_url) showCode()
    else if (openWindow) openWindow().catch(showCode)
    else void openExternalUrl(s.return_url)
  }, [openWindow])

  // The page opens by itself once, after this screen's Sign in or recovery code.
  const openNext = useRef(props.openFirst === true)
  const signingIn = status.state === 'signing_in' && 'url' in status ? status : null
  useEffect(() => {
    if (!signingIn || !openNext.current || !autoOpen) return
    openNext.current = false
    if (signingIn.url.startsWith('https://')) openPage(signingIn)
  }, [signingIn, autoOpen, openPage])

  const signIn = () => {
    openNext.current = true
    props.onSignIn()
  }
  const recover = (code: string) => {
    openNext.current = true
    props.onRecover(code)
  }
  /** From step 2: stop it, and open the recovery code on step 1. */
  const useRecoveryCode = () => {
    if (props.onUseRecoveryCode) return props.onUseRecoveryCode()
    setMore(true)
    setWithCode(true)
    onCancel()
  }

  const cancelButton = !readOnly && <Button size="sm" disabled={busy} onClick={onCancel}>Cancel</Button>
  const noApprover = !readOnly && (
    <p className="border-t border-(--color-border-subtle) pt-3">
      <Button variant="link" size="inline" className="inline! whitespace-normal! text-left" disabled={busy} onClick={useRecoveryCode}>{NO_APPROVER_LINK}</Button>
    </p>
  )

  if (step.kind === 'signed_out') {
    const shown: NoticeCopy | null = notice ? noticeCopy(notice as never, 'retry_after' in status ? status.retry_after : null) : null
    const lg = props.large ? 'lg' : 'sm'
    return (
      <div data-account-setup="signed_out" className="space-y-3">
        {shown && <Callout tone={shown.tone ?? 'info'} title={shown.title} role="status">{shown.body}</Callout>}
        <SectionCard className="p-4">
          <Body>
            {props.intro.title && <h2 className={STEP_TITLE}>{props.intro.title}</h2>}
            <p>{props.intro.body}</p>
            {!readOnly && (
              <>
                <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-2', props.large && 'flex-col items-stretch')}>
                  <Button variant="primary" size={lg} disabled={busy} onClick={signIn}>
                    {notice === 'expired' ? 'Sign in again' : 'Sign in'}
                  </Button>
                  {props.onScan ? (
                    <Button size={lg} disabled={busy} onClick={props.onScan}>Scan QR code</Button>
                  ) : !props.openWindow && (
                    <span className="text-(--color-text-muted)">{OPENS_BROWSER}</span>
                  )}
                </div>
                {props.onScan && <p className={cn('text-(--color-text-muted)', props.large && 'text-center')}>Scan the code your computer shows under Add a device.</p>}
                <div className="border-t border-(--color-border-subtle) pt-2">
                  <Button variant="quiet" size="sm" className="-ml-2.5" aria-expanded={more} aria-controls="setup-more" onClick={() => setMore((o) => !o)}>
                    <FoldChevron open={more} />
                    More options
                  </Button>
                </div>
                <Collapsible open={more} id="setup-more" innerClassName="space-y-4">
                  {props.roles && (
                    <div className="space-y-2">
                      <p className="text-(--color-text)">Use as</p>
                      <RolesChoice
                        value={props.roles.value}
                        disabled={busy}
                        onChange={(next) => { if (next.server || next.client) props.roles?.onChange(next) }}
                      />
                    </div>
                  )}
                  {withCode ? (
                    <RecoverWithCode device={thisOne.replace(/^this /, '')} busy={busy} onRecover={recover} onCancel={() => setWithCode(false)} />
                  ) : (
                    <p>
                      <Button variant="link" size="inline" disabled={busy} onClick={() => setWithCode(true)}>Use a recovery code</Button>
                    </p>
                  )}
                  {props.onJoin && (withLink ? (
                    <JoinWithLink
                      busy={busy}
                      onJoin={props.onJoin}
                      hint="On a computer in your account, open Settings → Account devices → Add a device, choose Can't scan? Use a link, and paste the link here."
                    />
                  ) : (
                    <p>
                      <Button variant="link" size="inline" disabled={busy} onClick={() => setWithLink(true)}>Join with a link</Button>
                    </p>
                  ))}
                </Collapsible>
              </>
            )}
          </Body>
        </SectionCard>
      </div>
    )
  }

  let body: ReactNode = null
  switch (step.kind) {
    case 'browser': {
      const s = status as SigningIn
      const https = s.url.startsWith('https://')
      // The page that returns by itself, until the person asks for the code.
      const returns = codeFor === s.user_code ? undefined : s.return_url
      body = (
        <>
          <h2 className={STEP_TITLE}><Waiting />{step.recovering ? 'Recovering your account' : returns && openWindow ? FINISH_SIGNING_IN : FINISH_IN_BROWSER}</h2>
          {returns ? (
            <p>{openWindow ? 'Sign in on the page that opened. It closes by itself when you are done.' : 'The sign-in page opened in your browser. OpenAgentd comes back when you are done.'}</p>
          ) : (
            <>
              <p>{autoOpen ? 'The sign-in page opened in your browser.' : 'Open the sign-in page and sign in.'} This screen moves on when you are done.</p>
              <p className="text-(--color-text-muted)">
                Sign-in code <strong className="font-mono text-(--color-text)">{s.user_code}</strong> · The page shows Device ID{' '}
                <strong className="font-mono text-(--color-text)">{s.fingerprint}</strong>. It should match.
              </p>
            </>
          )}
          {!readOnly && (
            <div className="flex flex-wrap gap-2">
              {https && (autoOpen ? (
                <Button size="sm" onClick={() => openPage(s, !returns)}>Open page again</Button>
              ) : (
                <a href={s.url} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: 'primary', size: 'sm' })}>Open page</a>
              ))}
              {cancelButton}
            </div>
          )}
          {!readOnly && https && returns && (
            <p className="text-(--color-text-muted)">
              {openWindow ? 'Nothing happened?' : 'Browser on another device, or nothing happened?'}{' '}
              <Button variant="link" size="inline" onClick={() => openPage(s, true)}>Use a code instead</Button>
            </p>
          )}
        </>
      )
      break
    }
    case 'recovery_code': {
      const s = status as Extract<SetupStatusView, { state: 'recovery' }>
      body = s.code && s.check && !readOnly ? (
        <RecoveryStep code={s.code} check={s.check} busy={busy} confirm={props.confirmRecovery} onCancel={onCancel} />
      ) : (
        <p>This computer is setting up a new account. Finish on its own screen.</p>
      )
      break
    }
    case 'approve': {
      const s = status as Extract<SetupStatusView, { state: 'joining' }>
      body = (
        <>
          <h2 className={STEP_TITLE}><Waiting />Approve on a device in your account</h2>
          <p>{approveCopy(thisOne)} {s.code ? 'Add it there if it shows this code:' : 'Add it there.'}</p>
          {s.code && <p data-matching-code="" className="font-mono text-stat font-semibold tracking-wider text-(--color-text) tabular-nums">{groupCode(s.code)}</p>}
          {cancelButton && <div>{cancelButton}</div>}
          {noApprover}
        </>
      )
      break
    }
    case 'invited': {
      const s = status as Extract<SetupStatusView, { state: 'invited' }>
      body = (
        <>
          <h2 className={STEP_TITLE}><Waiting />Approve on the device that showed the code</h2>
          <p>
            Check it shows {thisOne}:{' '}
            <strong className="font-mono text-(--color-text)">{deviceLabel({ kind: s.kind, fingerprint: s.fingerprint })}</strong>. Then choose Add there.
          </p>
          {cancelButton && <div>{cancelButton}</div>}
          {noApprover}
        </>
      )
      break
    }
    case 'scanned':
      body = (
        <>
          <h2 className={STEP_TITLE}><Waiting />Tap Add on your phone</h2>
          <p>Then pick the matching number it shows here.</p>
          {cancelButton && <div>{cancelButton}</div>}
        </>
      )
      break
    case 'pick_number': {
      const s = status as Extract<SetupStatusView, { state: 'confirming' }>
      body = s.choices && !readOnly ? (
        <>
          <h2 className={STEP_TITLE}>Which matching number is on your phone?</h2>
          <div data-number-pick="" className="flex gap-2">
            {s.choices.map((n) => (
              <Button key={n} size="lg" className="min-w-14 flex-1 font-mono text-stat tabular-nums sm:flex-none" disabled={busy} onClick={() => props.onPickNumber(n)}>
                {n}
              </Button>
            ))}
          </div>
          <p>No matching number on your phone? Cancel, and nothing is added.</p>
          <div>{cancelButton}</div>
        </>
      ) : (
        <p>This computer is joining an account. Finish on its own screen.</p>
      )
      break
    }
    case 'done':
      body = (
        <>
          <Callout tone="success" role="status">{`${thisOne.charAt(0).toUpperCase()}${thisOne.slice(1)} is in your account.`}</Callout>
          {props.done?.next ?? (props.done && (
            <div>
              <Button size="sm" onClick={props.done.onClose}>OK</Button>
            </div>
          ))}
        </>
      )
      break
  }

  return (
    <SectionCard data-account-setup={step.kind} className="p-4">
      <div className="space-y-4">
        <SetupSteps step={step} />
        <Body>{body}</Body>
      </div>
    </SectionCard>
  )
}
