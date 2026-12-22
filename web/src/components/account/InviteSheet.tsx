/**
 * InviteSheet — adding a device to the account from a device that approves
 * (the phone, or a computer in the desktop app). The invitation QR code is
 * the usual way; the 6-digit code is the fallback (spec section 4.3). The
 * phone (`phone/AddDeviceSheet`) and the desktop (`DesktopAddDeviceSheet`)
 * hand it their own commands.
 *
 * A computer first shows where to get the phone app, and asks for the
 * invitation only after "I have the app": installing takes minutes, and the
 * invitation should not run out, or sit on the screen, meanwhile.
 *
 * The invitation is a secret until it is used, so:
 * - the QR code exists only while this sheet is open: closing it or leaving
 *   it (unmount) cancels the invitation, unless the device was added;
 * - on a phone, the app going to the background closes it too. A computer
 *   keeps it: people switch windows while they pick up the phone;
 * - the link is shown only after a step that says it works like a password;
 * - a device whose proof checks out is shown with its kind and fingerprint,
 *   and added only when the person taps Add (Face ID or Touch ID, natively);
 * - when two devices prove the secret, nobody is added and the invitation
 *   is cancelled; this sheet says so and offers a new one.
 *
 * The invitation's lifecycle is one machine (`invite-sheet-state`).
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'

import { deviceLabel, type InviteCandidate, type InvitePoll, type InviteView } from '@/api/phone-cloud'
import { ConnectQrCode } from '@/components/ConnectQrCode'
import { GET_APP_ADDRESS, GET_APP_URL } from '@/components/settings/pages/remote-copy'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  cancelsOnClose,
  INVITE_UNSTARTED,
  inviteError,
  invitePolled,
  inviteSheetMachine,
  type InviteSheetEvent,
} from './invite-sheet-state'

/** How often the sheet looks for a device that claimed the invitation. */
export const INVITE_POLL_MS = 2000

/** What the sheet asks of the device that shows the invitation. */
export interface InviteSheetActions {
  start: () => Promise<InviteView>
  poll: (invite: InviteView) => Promise<InvitePoll>
  cancel: () => Promise<unknown>
  /** Adds the candidate after the person confirms natively; false: they cancelled. */
  add: (candidate: InviteCandidate) => Promise<boolean>
  /** Not this one: cancels that request. */
  reject: (candidate: InviteCandidate) => Promise<unknown>
}

export function InviteSheet({ actions, description, onClose, shownOn, inline }: {
  actions: InviteSheetActions
  /** Under the title: who checks the device. */
  description: string
  onClose: () => void
  /**
   * A computer shows where to get the app first, offers a link, and keeps
   * the code while its window is hidden. A phone does none of these.
   */
  shownOn: 'computer' | 'phone'
  /**
   * In the page instead of a dialog (setup's Done step: "Add your phone"),
   * under this heading; its Cancel reads Not now.
   */
  inline?: { title: string }
}) {
  const onComputer = shownOn === 'computer'
  // The latest actions, without restarting effects when a parent re-renders.
  const act = useRef(actions)
  act.current = actions
  const leaving = useRef<ReturnType<typeof setTimeout> | null>(null)
  // The invitation (invite-sheet-state). A ref, so an answer that comes
  // after the sheet went away, or a second tap in one frame, finds where it
  // is; ``sheet`` mirrors it for drawing.
  const inviteSheet = useRef(INVITE_UNSTARTED)
  const [sheet, setSheet] = useState(INVITE_UNSTARTED)
  /** Makes a move and returns the state it left. */
  const move = useCallback((event: InviteSheetEvent) => {
    const from = inviteSheet.current
    inviteSheet.current = inviteSheetMachine.transition(from, event)
    setSheet(inviteSheet.current)
    return from
  }, [])

  const cancelInvite = useCallback(() => { void act.current.cancel().catch(() => undefined) }, [])

  /** Closes the sheet's invitation, cancelling it unless it was added. */
  const shut = useCallback(() => {
    if (cancelsOnClose(move({ type: 'close' }))) cancelInvite()
  }, [move, cancelInvite])

  const start = useCallback(() => {
    move({ type: 'start' })
    act.current.start().then(
      (invite) => { if (move({ type: 'started', invite }).kind === 'closed') cancelInvite() },
      (e: Error) => move({ type: 'start_failed', message: e.message }),
    )
  }, [move, cancelInvite])

  // A phone asks at once, a computer after "I have the app". Once per
  // sheet: a strict-mode remount must not open a second invitation.
  useEffect(() => {
    if (!onComputer && inviteSheet.current.kind === 'unstarted') start()
  }, [onComputer, start])

  // Leaving the sheet cancels the invitation. The cancel waits a tick, so
  // strict mode's unmount-and-remount (which keeps the sheet) clears it
  // instead of cancelling the fresh invitation.
  useEffect(() => {
    if (leaving.current) clearTimeout(leaving.current)
    leaving.current = null
    return () => { leaving.current = setTimeout(shut, 0) }
  }, [shut])

  // Look for a claim while an invitation is open.
  const polled = invitePolled(sheet)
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

  const confirmAdd = (c: InviteCandidate) => {
    // A second tap in the same frame finds Add already asked.
    if (!inviteSheetMachine.can(inviteSheet.current, { type: 'add', candidate: c })) return
    move({ type: 'add', candidate: c })
    act.current.add(c).then(
      (added) => { if (move({ type: 'add_answered', added }).kind === 'adding' && added) onClose() },
      (e: Error) => move({ type: 'add_failed', message: e.message }),
    )
  }

  const notThisOne = (c: InviteCandidate) => {
    if (!inviteSheetMachine.can(inviteSheet.current, { type: 'reject' })) return
    move({ type: 'reject' })
    void act.current.reject(c).catch((e: Error) => move({ type: 'reject_failed', message: e.message }))
  }

  const copyLink = (link: string) => {
    void navigator.clipboard?.writeText(link).then(() => move({ type: 'copied' }), () => undefined)
  }

  const showing = sheet.kind === 'open' || sheet.kind === 'adding' ? sheet : null
  const invite: InviteView | null = showing?.invite ?? null
  const candidate = showing?.candidate ?? null
  const adding = sheet.kind === 'adding'
  const step = showing?.step ?? 'qr'

  let body: ReactNode
  let footer: ReactNode
  if (onComputer && sheet.kind === 'unstarted') {
    body = (
      <div className="space-y-3">
        <p>
          <strong className="text-(--color-text)">Get OpenAgentd on your phone.</strong> Point your phone&apos;s camera here.
        </p>
        <div className="flex flex-col items-center gap-2">
          <ConnectQrCode value={GET_APP_URL} size={200} label="QR code to get the app" />
          <p className="text-(--color-text-muted)">{GET_APP_ADDRESS}</p>
        </div>
        <p>Adding a computer? Open OpenAgentd there and sign in.</p>
      </div>
    )
    footer = (
      <>
        <Button variant="secondary" onClick={close}>{inline ? 'Not now' : 'Cancel'}</Button>
        <Button variant="primary" onClick={start}>I have the app</Button>
      </>
    )
  } else if (sheet.kind === 'ended') {
    body = (
      <Callout tone={sheet.end === 'compromised' ? 'warning' : 'info'} role="alert">
        {sheet.end === 'compromised'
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
  } else if (candidate) {
    body = (
      <div className="space-y-3">
        <p>A new device wants to join:</p>
        <p className="font-mono text-sm text-(--color-text)" data-testid="invite-candidate">
          {deviceLabel({ kind: candidate.kind, fingerprint: candidate.fingerprint })}
        </p>
        <p>Add it only if the new device shows the same Device ID.</p>
      </div>
    )
    footer = (
      <>
        <Button variant="secondary" disabled={adding} onClick={() => notThisOne(candidate)}>Not this one</Button>
        <Button variant="primary" disabled={adding} onClick={() => confirmAdd(candidate)}>Add</Button>
      </>
    )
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
      <Callout tone="warning" role="status" title="This link works like a password">
        Send it only to the device you are adding. Anyone who has it before then can ask to join your account.
      </Callout>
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
            <strong className="text-(--color-text)">Does the new device show a QR code?</strong> Close this and tap
            Scan QR code on Computers to scan it. That is the usual way.
          </p>
        )}
        <div className="flex justify-center">
          <ConnectQrCode value={invite.link} size={200} label="Invitation QR code" />
        </div>
        {onComputer ? (
          <p>
            In OpenAgentd on your phone, tap Scan QR code. No sign-in needed there.
            {' '}The code works for 10 minutes, also if you switch windows.
          </p>
        ) : (
          <p>
            Otherwise, scan this code from the new phone: Computers → Scan QR code.
            {' '}It works for 10 minutes, and only while this screen is open.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {onComputer && <Button size="sm" onClick={() => move({ type: 'go', step: 'link-warning' })}>Can&apos;t scan? Use a link</Button>}
          <Button size="sm" onClick={() => move({ type: 'go', step: 'code' })}>Use a matching code instead</Button>
        </div>
      </div>
    ) : (sheet.kind === 'unstarted' || sheet.kind === 'starting') && (
      <p role="status" className="flex items-center gap-2">
        <Loader2 size={13} className="animate-spin" aria-hidden="true" />
        Preparing an invitation…
      </p>
    )
    footer = <Button variant="secondary" onClick={close}>{inline ? 'Not now' : 'Cancel'}</Button>
  }

  const failure = inviteError(sheet)
  if (inline) {
    return (
      <section data-invite-inline="" aria-label={inline.title} className="space-y-3">
        <h2 className="text-sm font-semibold text-(--color-text)">{inline.title}</h2>
        <div className="space-y-3 text-xs leading-relaxed text-(--color-text-2)">
          {body}
          {failure && <Callout tone="error" role="alert">{failure}</Callout>}
        </div>
        <div className="flex flex-wrap gap-2">{footer}</div>
      </section>
    )
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Add a device</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="mt-4 space-y-3 text-xs leading-relaxed text-(--color-text-2)">
          {body}
          {failure && <Callout tone="error" role="alert">{failure}</Callout>}
        </div>
        <DialogFooter>{footer}</DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
