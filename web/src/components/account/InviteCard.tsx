/**
 * InviteCard — adding a device to the account from a device that approves
 * (the phone, or a computer in the desktop app), as a task card at the app
 * root (``task-cards``), drawn in the Settings page that opened it, so it
 * goes on while it is folded or Settings closes. The invitation QR code is the usual way; the 6-digit code is the
 * fallback (spec section 4.3). The phone (`phone/AddDeviceCard`) and the desktop (`DesktopAddDeviceCard`)
 * hand it their own commands.
 *
 * A computer asks for the invitation as soon as an explicit "Add a device"
 * or "Add your phone" opened its card. The setup's Done step shows the card
 * passively instead: one "Add your phone" action and no code, so an
 * invitation does not run out, or sit on the screen, while the phone is
 * still installing. "Get the app" on an open invitation swaps it for the
 * download QR, cancelling the invitation; "Show a new code" then asks for a
 * fresh one, once that cancellation has landed. The two codes never show at
 * once.
 *
 * The invitation is a secret until it is used, so:
 * - the invitation lives only as long as this component: Cancel invitation
 *   or leaving it (unmount) cancels it, unless the device was added.
 *   Folding hides the QR code and cancels nothing;
 * - on a phone, the app going to the background ends it too. A computer
 *   keeps it: people switch windows while they pick up the phone;
 * - the link is shown only after a step that says it works like a password;
 * - a device whose proof checks out is shown with its kind, fingerprint and
 *   the roles it asked for, in a dialog of its own (Review device), and
 *   added only when the person taps Add there (Face ID or Touch ID,
 *   natively);
 * - when two devices prove the secret, nobody is added and the invitation
 *   is cancelled; this card says so and offers a new one.
 *
 * The invitation's lifecycle is one machine (`invite-card-state`).
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'

import { deviceLabel, type InviteCandidate, type InvitePoll, type InviteView } from '@/api/phone-cloud'
import { ConnectQrCode } from '@/components/ConnectQrCode'
import { rolesAsked } from '@/components/account/RolesChoice'
import { GET_APP_ADDRESS, GET_APP_URL } from '@/components/settings/pages/remote-copy'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { InlineCode } from '@/components/ui/inline-code'
import { TaskCard, TaskLine } from '@/components/task-cards/TaskCard'
import { useToastStore } from '@/stores/useToastStore'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  cancelsOnClose,
  INVITE_UNSTARTED,
  inviteError,
  invitePolled,
  inviteReviewed,
  inviteCardMachine,
  type InviteCardEvent,
} from './invite-card-state'

/** How often it looks for a device that claimed the invitation. */
export const INVITE_POLL_MS = 2000

/** What the card asks of the device that shows the invitation. */
export interface InviteCardActions {
  start: () => Promise<InviteView>
  poll: (invite: InviteView) => Promise<InvitePoll>
  cancel: () => Promise<unknown>
  /** Adds the candidate after the person confirms natively; false: they cancelled. */
  add: (candidate: InviteCandidate) => Promise<boolean>
  /** Not this one: cancels that request. */
  reject: (candidate: InviteCandidate) => Promise<unknown>
}

/** Where a task card stands, and the moves between open and folded. */
export interface CardPlace {
  open: boolean
  onOpen: () => void
  onFold: () => void
}

export function InviteCard({ actions, description, onClose, shownOn, inline, card }: {
  actions: InviteCardActions
  /** Under the title: who checks the device. */
  description: string
  /** It ended: added, called off, or (a phone) sent to the background. */
  onClose: () => void
  /**
   * A computer offers a link, shows where to get the app on request, and
   * keeps the code while its window is hidden. A phone does none of these.
   */
  shownOn: 'computer' | 'phone'
  /** Its card in the notices column: open, or folded to its line. */
  card?: CardPlace
  /**
   * In the page instead of a card (setup's Done step), under this heading;
   * its Cancel reads Not now.
   */
  inline?: { title: string }
}) {
  const onComputer = shownOn === 'computer'
  // The latest actions, without restarting effects when a parent re-renders.
  const act = useRef(actions)
  act.current = actions
  const leaving = useRef<ReturnType<typeof setTimeout> | null>(null)
  // The invitation (invite-card-state). A ref, so an answer that comes
  // after the card went away, or a second tap in one frame, finds where it
  // is; ``invitation`` mirrors it for drawing.
  const inviteCard = useRef(INVITE_UNSTARTED)
  const [invitation, setInvitation] = useState(INVITE_UNSTARTED)
  /** Makes a move and returns the state it left. */
  const move = useCallback((event: InviteCardEvent) => {
    const from = inviteCard.current
    inviteCard.current = inviteCardMachine.transition(from, event)
    setInvitation(inviteCard.current)
    return from
  }, [])

  // The cancellation in flight: the server cancels whatever is current, so a
  // fresh start waits for it to land, or it would cancel the new invitation.
  const pendingCancel = useRef<Promise<unknown> | null>(null)

  const cancelInvite = useCallback(() => {
    const settled = act.current.cancel().catch(() => undefined)
    pendingCancel.current = settled
    void settled.then(() => { if (pendingCancel.current === settled) pendingCancel.current = null })
  }, [])

  /** Closes the invitation, cancelling it unless it was added. */
  const shut = useCallback(() => {
    if (cancelsOnClose(move({ type: 'close' }))) cancelInvite()
  }, [move, cancelInvite])

  const start = useCallback(() => {
    move({ type: 'start' })
    void (pendingCancel.current ?? Promise.resolve()).then(() => {
      // The card may have gone while a cancellation was landing: an
      // invitation nobody will see only wastes a slot.
      if (inviteCard.current.kind === 'closed') return null
      return act.current.start()
    }).then(
      (invite) => { if (invite && move({ type: 'started', invite }).kind === 'closed') cancelInvite() },
      (e: Error) => move({ type: 'start_failed', message: e.message }),
    )
  }, [move, cancelInvite])

  // A phone asks at once; so does a computer whose card an explicit click
  // opened (``card``). Once per card: a strict-mode remount must not open a
  // second invitation.
  const asksAtOnce = !onComputer || card !== undefined
  useEffect(() => {
    if (asksAtOnce && inviteCard.current.kind === 'unstarted') start()
  }, [asksAtOnce, start])

  // Leaving the card cancels the invitation. The cancel waits a tick, so
  // strict mode's unmount-and-remount (which keeps the card) clears it
  // instead of cancelling the fresh invitation.
  useEffect(() => {
    if (leaving.current) clearTimeout(leaving.current)
    leaving.current = null
    return () => { leaving.current = setTimeout(shut, 0) }
  }, [shut])

  // Look for a claim while an invitation is open.
  const polled = invitePolled(invitation)
  useEffect(() => {
    if (!polled) return
    let stopped = false
    const look = () => {
      act.current.poll(polled).then(
        (poll: InvitePoll) => { if (!stopped) move({ type: 'polled', poll }) },
        (e: Error) => { if (!stopped) move({ type: 'poll_failed', message: e.message }) },
      )
    }
    look()
    const timer = setInterval(look, INVITE_POLL_MS)
    return () => { stopped = true; clearInterval(timer) }
  }, [polled, move])

  const close = useCallback(() => {
    shut()
    onClose()
  }, [onClose, shut])

  // On a phone, out of sight is out of use: the code must not outlive the screen.
  useEffect(() => {
    if (onComputer) return
    const hidden = () => { if (document.visibilityState === 'hidden') close() }
    document.addEventListener('visibilitychange', hidden)
    return () => document.removeEventListener('visibilitychange', hidden)
  }, [onComputer, close])

  const finish = () => {
    if (!inline) useToastStore.getState().push({ tone: 'success', title: 'Device added' })
    onClose()
  }

  const confirmAdd = (c: InviteCandidate) => {
    // A second tap in the same frame finds Add already asked.
    if (!inviteCardMachine.can(inviteCard.current, { type: 'add', candidate: c })) return
    move({ type: 'add', candidate: c })
    act.current.add(c).then(
      (added) => { if (move({ type: 'add_answered', added }).kind === 'adding' && added) finish() },
      (e: Error) => move({ type: 'add_failed', message: e.message }),
    )
  }

  const notThisOne = (c: InviteCandidate) => {
    if (!inviteCardMachine.can(inviteCard.current, { type: 'reject' })) return
    move({ type: 'reject' })
    void act.current.reject(c).catch((e: Error) => move({ type: 'reject_failed', message: e.message }))
  }

  const copyLink = (link: string) => {
    void navigator.clipboard?.writeText(link).then(() => move({ type: 'copied' }), () => undefined)
  }

  /** Shows where to get the app instead: the invitation it replaces is cancelled. */
  const getApp = () => {
    if (!inviteCardMachine.can(inviteCard.current, { type: 'get_app' })) return
    move({ type: 'get_app' })
    cancelInvite()
  }

  const showing = invitation.kind === 'open' || invitation.kind === 'adding' ? invitation : null
  const invite: InviteView | null = showing?.invite ?? null
  const candidate = showing?.candidate ?? null
  const adding = invitation.kind === 'adding'
  const step = showing?.step ?? 'qr'

  // What adding it would let the device do, derived the same way Add
  // derives the roles; a shell that reports no roles claims nothing.
  const candidateRoles = onComputer && candidate !== null && (candidate.server !== undefined || candidate.client !== undefined)
    ? { server: candidate.server === true, client: candidate.client === true }
    : null

  const cancel = (
    <Button variant={inline ? 'secondary' : 'quiet'} onClick={close}>
      {inline ? 'Not now' : invitation.kind === 'unstarted' || invitation.kind === 'app' ? 'Cancel' : 'Cancel invitation'}
    </Button>
  )
  const question = candidate && (
    <div className="space-y-3">
      <p>A new device wants to join:</p>
      <p className="font-mono text-sm text-(--color-text)" data-testid="invite-candidate">
        {deviceLabel({ kind: candidate.kind, fingerprint: candidate.fingerprint })}
      </p>
      {candidateRoles && (candidateRoles.server || candidateRoles.client) && (
        <div className="space-y-1">
          <p>{rolesAsked(candidateRoles)}.</p>
          {candidateRoles.client && <p>It can add devices.</p>}
        </div>
      )}
      <p>Add it only if the new device shows the same Device ID.</p>
    </div>
  )
  const answers = candidate && (
    <>
      <Button variant="secondary" disabled={adding} onClick={() => notThisOne(candidate)}>Not this one</Button>
      <Button variant="primary" disabled={adding} onClick={() => confirmAdd(candidate)}>Add</Button>
    </>
  )
  let body: ReactNode
  let footer: ReactNode
  if (onComputer && invitation.kind === 'app') {
    body = (
      <div className="space-y-3">
        <p>
          <strong className="text-(--color-text)">Get OpenAgentd on your phone.</strong> Point your phone&apos;s camera here.
        </p>
        <div className="flex flex-col items-start gap-2">
          <ConnectQrCode value={GET_APP_URL} size={200} label="QR code to get the app" />
          <p className="text-(--color-text-muted)">{GET_APP_ADDRESS}</p>
        </div>
      </div>
    )
    footer = (
      <>
        {cancel}
        <Button variant="primary" onClick={start}>Show a new code</Button>
      </>
    )
  } else if (onComputer && inline && invitation.kind === 'unstarted') {
    // The setup's Done step, shown passively: no code and no slot before
    // the click asks for one.
    body = <p>OpenAgentd on your phone scans a code this computer shows.</p>
    footer = (
      <>
        {cancel}
        <Button variant="primary" onClick={start}>Add your phone</Button>
      </>
    )
  } else if (invitation.kind === 'ended') {
    body = (
      <Callout tone={invitation.end === 'compromised' ? 'warning' : 'info'} role="alert">
        {invitation.end === 'compromised'
          ? 'Someone else has this invitation, so nobody was added and it was cancelled. Show a new one, and keep it to the device you are adding.'
          : 'This code timed out. Nothing was added.'}
      </Callout>
    )
    footer = (
      <>
        <Button variant="secondary" onClick={close}>Close</Button>
        <Button variant="primary" onClick={start}>Show a new code</Button>
      </>
    )
  } else if (candidate && !inline) {
    body = <p>A new device wants to join. Check that it is yours.</p>
    footer = (
      <>
        {cancel}
        <Button variant="primary" onClick={() => move({ type: 'review' })}>Review device</Button>
      </>
    )
  } else if (candidate) {
    body = question
    footer = answers
  } else if (step === 'code') {
    body = (
      <p>
        On the new device, choose <strong className="text-(--color-text)">Sign in</strong> and use the browser way.
        It shows up here as wanting to join; choose Review and check the matching code is the same on both screens.
      </p>
    )
    footer = <Button variant="primary" onClick={close}>Done</Button>
  } else if (step === 'link-warning') {
    body = (
      <div className="space-y-3">
        <Callout tone="warning" role="status" title="This link works like a password">
          Send it only to the device you are adding. Anyone who has it before then can ask to join your account.
        </Callout>
        {/* Another computer or server, grouped here so one tap from the QR
            code reaches both; the commands name themselves and never hold
            the link, which is pasted where it is asked for, not typed after. */}
        <div className="space-y-2 border-t border-(--color-border-subtle) pt-3">
          <p className="font-semibold text-(--color-text)">Another computer or server</p>
          <p>
            On that computer, choose <strong className="text-(--color-text)">More options</strong>, then{' '}
            <strong className="text-(--color-text)">Join with a link</strong>, and paste it. On a running server, run{' '}
            <InlineCode>agentd remote join</InlineCode> and paste it at the hidden prompt.
          </p>
          <p>
            To set up a server without this link, use <InlineCode>agentd server start --cloud</InlineCode> on a new
            server, or <InlineCode>agentd remote login</InlineCode> on a running server if your phone can add devices.
          </p>
        </div>
      </div>
    )
    footer = (
      <>
        <Button variant="secondary" onClick={() => move({ type: 'go', step: 'qr' })}>Back</Button>
        <Button variant="primary" onClick={() => move({ type: 'go', step: 'link' })}>Show link</Button>
      </>
    )
  } else if (step === 'link' && invite) {
    body = (
      <div className="space-y-3">
        <p>On the new device, choose More options, then Join with a link, and paste this link.</p>
        <p data-sensitive="" className="break-all rounded-control border border-(--color-border-subtle) bg-(--bg-key) p-2 font-mono text-xs text-(--color-text)">
          {invite.link}
        </p>
      </div>
    )
    footer = (
      <>
        <Button variant="secondary" onClick={() => move({ type: 'go', step: 'qr' })}>Show QR code</Button>
        <Button variant="primary" onClick={() => copyLink(invite.link)}>{showing?.copied ? 'Copied' : 'Copy link'}</Button>
      </>
    )
  } else {
    body = invite ? (
      <div className="space-y-3">
        {!onComputer && (
          // The usual way is the other direction: the new device shows a code and this phone scans it.
          <p data-scan-first="">
            <strong className="text-(--color-text)">Does the new device show a QR code?</strong> Cancel this and tap
            Scan QR code on Computers to scan it. That is the usual way.
          </p>
        )}
        <div className="flex">
          <ConnectQrCode value={invite.link} size={200} label="Invitation QR code" />
        </div>
        {onComputer ? (
          <p>
            In OpenAgentd on your phone, tap Scan QR code. No sign-in needed there.
            The code works for 10 minutes, also if you switch windows.
          </p>
        ) : (
          <p>
            Otherwise, scan this code from the new phone: Computers → Scan QR code.
            It works for 10 minutes, and only while OpenAgentd is on your screen.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {onComputer && <Button onClick={() => move({ type: 'go', step: 'link-warning' })}>Can&apos;t scan? Use a link</Button>}
          <Button onClick={() => move({ type: 'go', step: 'code' })}>Use a matching code instead</Button>
        </div>
      </div>
    ) : (invitation.kind === 'unstarted' || invitation.kind === 'starting') && (
      <p role="status" className="flex items-center gap-2">
        <Loader2 size={12} className="animate-spin" aria-hidden="true" />
        Preparing an invitation…
      </p>
    )
    footer = (
      <>
        {onComputer && invitation.kind === 'open' && <Button variant="quiet" onClick={getApp}>Get the app</Button>}
        {cancel}
      </>
    )
  }

  const failure = inviteError(invitation)
  if (inline) {
    return (
      <section data-invite-inline="" aria-label={inline.title} className="space-y-3">
        <h2 className="text-sm font-semibold text-(--color-text)">{inline.title}</h2>
        <div className="space-y-3 text-xs leading-relaxed text-(--color-text)">
          {body}
          {failure && <Callout tone="error" role="alert">{failure}</Callout>}
        </div>
        <div className="flex flex-wrap gap-2">{footer}</div>
      </section>
    )
  }
  if (inviteReviewed(invitation)) {
    const back = () => {
      // While Add is answered there is nothing to go back to.
      if (inviteCardMachine.can(inviteCard.current, { type: 'review_closed' })) move({ type: 'review_closed' })
    }
    return (
      <Dialog open onOpenChange={(open) => { if (!open) back() }}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>Add a device</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <div className="mt-4 text-xs leading-relaxed text-(--color-text)">{question}</div>
          <DialogFooter>{answers}</DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }
  if (!card) return null
  if (!card.open) {
    const open = <Button type="button" size="xs" onClick={card.onOpen}>Open</Button>
    const dismiss = <Button type="button" variant="quiet" size="xs" onClick={close}>Dismiss</Button>
    /** Opens the card with the move, so what follows it is in sight. */
    const go = (label: string, act: () => void) => (
      <Button type="button" size="xs" onClick={() => { card.onOpen(); act() }}>{label}</Button>
    )
    if (invitation.kind === 'ended') {
      return (
        <TaskLine text={invitation.end === 'compromised' ? 'The invitation was cancelled' : 'The invitation timed out'}>
          {dismiss}
          {go('Show a new code', start)}
        </TaskLine>
      )
    }
    if (invitation.kind === 'unavailable') return <TaskLine text="Couldn't prepare an invitation">{dismiss}{open}</TaskLine>
    if (candidate) return <TaskLine text="A new device wants to join">{go('Review device', () => move({ type: 'review' }))}</TaskLine>
    return <TaskLine text={invitation.kind === 'unstarted' || invitation.kind === 'app' ? 'Get OpenAgentd on your phone' : 'Waiting for your new device'}>{open}</TaskLine>
  }
  return (
    <TaskCard title="Add a device" onFold={card.onFold} footer={<div className="flex flex-wrap justify-end gap-2 phone:*:flex-auto">{footer}</div>}>
      <div className="space-y-3 text-xs leading-relaxed text-(--color-text)">
        <p>{description}</p>
        {body}
        {failure && <Callout tone="error" role="alert">{failure}</Callout>}
      </div>
    </TaskCard>
  )
}
