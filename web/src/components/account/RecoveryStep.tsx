/**
 * The recovery code of a new account (spec 4.1), on whichever device creates
 * it: shown once, then a file saved by the desktop app, or two groups typed
 * back. A browser cannot tell that a file was written, so it asks for the
 * groups too. The code may be selected, copied, screenshotted or downloaded
 * outside the mobile shells (tunnel-threats.md, "Recovery code"); a copy is
 * cleared, best effort, after two minutes.
 */
import { useState } from 'react'

import { Body, RECOVERY_FILE_NAME, recoveryFileText } from '@/components/settings/pages/remote-copy'
import { Button } from '@/components/ui/button'
import { ActionRow } from '@/components/ui/action-row'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { usePlatform } from '@/hooks/use-platform'
import { scheduleClipboardClear } from '@/lib/clipboard-clear'
import { isMobileApp } from '@/lib/mobile-app'
import { tauriDownload } from '@/lib/files/tauri-download'
import { ErrorDetails } from '@/components/ui/error-details'
import { failureSentence } from '@/lib/failure-toast'

/** Recovery codes are dash-separated groups; five to a line. */
const GROUPS_PER_LINE = 5

function lines(code: string): string[] {
  const groups = code.split('-')
  const out: string[] = []
  for (let i = 0; i < groups.length; i += GROUPS_PER_LINE) out.push(groups.slice(i, i + GROUPS_PER_LINE).join(' '))
  return out
}

export function RecoveryStep({
  code,
  check,
  onCancel,
  busy,
  confirm,
}: {
  code: string
  check: [number, number]
  onCancel: () => void
  busy: boolean
  /** Sends the two groups; its error stays on this step. */
  confirm: { mutate: (groups: { first: string; second: string }) => void; error: Error | null; isPending: boolean }
}) {
  const platform = usePlatform()
  const canDownload = !isMobileApp(platform)
  // The desktop app's Save dialog says whether a file was written.
  const savesFile = canDownload && platform.isTauri
  const [step, setStep] = useState<'show' | 'check'>('show')
  const [first, setFirst] = useState('')
  const [second, setSecond] = useState('')
  const [kept, setKept] = useState<'idle' | 'saving' | 'copied' | 'copy_failed' | 'downloaded' | 'download_failed'>('idle')
  const typing = { autoComplete: 'off', autoCapitalize: 'characters', spellCheck: false, className: 'h-9 font-mono' } as const

  /** The saved file stands for the two typed groups. */
  const finish = () => {
    const groups = code.split('-')
    confirm.mutate({ first: groups[check[0] - 1], second: groups[check[1] - 1] })
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code)
      scheduleClipboardClear()
      setKept('copied')
    } catch {
      setKept('copy_failed')
    }
  }

  const download = async () => {
    setKept('saving')
    const url = URL.createObjectURL(new Blob([recoveryFileText(code)], { type: 'text/plain' }))
    try {
      const saved = await tauriDownload(url, RECOVERY_FILE_NAME)
      setKept(saved ? 'downloaded' : 'download_failed')
      if (saved && savesFile) finish()
    } catch {
      setKept('download_failed')
    } finally {
      // The browser reads the file when the download starts; then the URL may go.
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    }
  }

  // A wrong group comes back as a sentence for people; anything else is the
  // machine's, behind Details.
  const failed = confirm.error && (failureSentence(confirm.error) ? (
    <p role="alert" className="text-xs text-(--color-error)">{confirm.error.message}</p>
  ) : (
    <div role="alert" className="text-xs">
      <p className="text-(--color-error)">Couldn't create the account. Check your connection, then try again.</p>
      <ErrorDetails of="creating the account" error={confirm.error.message} />
    </div>
  ))

  if (step === 'show') {
    const saved = savesFile && kept === 'downloaded'
    const working = busy || confirm.isPending || kept === 'saving'
    return (
      <Body>
        <h2 className="text-sm font-semibold text-(--color-text)">Save your recovery code</h2>
        <p>
          If you lose every device that can add devices, this code is the only way back into your account.
          OpenAgentd can&apos;t recover it for you.
        </p>
        <div
          data-sensitive=""
          className="select-text space-y-1 rounded-control border border-(--color-border-subtle) bg-(--bg-key) p-3 font-mono text-sm text-(--color-text)"
        >
          {lines(code).map((line) => <div key={line}>{line}</div>)}
        </div>
        <p>Keep it in a password manager, take a screenshot, or write it down. It is shown only once.</p>
        <div className="flex flex-wrap gap-2">
          {savesFile ? (
            <>
              <Button variant="primary" size="sm" pending={saved && confirm.isPending} disabled={working} onClick={() => { if (saved) finish(); else void download() }}>
                {saved && failed ? 'Retry' : 'Save recovery code'}
              </Button>
              {!saved && <Button size="sm" disabled={working} onClick={() => { void copy() }}>Copy instead</Button>}
              {(kept === 'copied' || kept === 'copy_failed') && <Button size="sm" onClick={() => setStep('check')}>I saved it</Button>}
            </>
          ) : (
            <>
              {canDownload && <Button size="sm" onClick={() => { void download() }}>Download</Button>}
              <Button size="sm" onClick={() => { void copy() }}>Copy code</Button>
              <Button variant="primary" size="sm" onClick={() => setStep('check')}>I saved it</Button>
            </>
          )}
          <Button size="sm" disabled={working} onClick={onCancel}>Cancel</Button>
        </div>
        {kept === 'copied' && <p role="status" className="text-(--accent-green-text)">Copied. The clipboard is cleared in 2 minutes.</p>}
        {saved && !failed && <p role="status">Saved. Creating your account…</p>}
        {saved && failed}
        {kept === 'downloaded' && !savesFile && <p role="status" className="text-(--accent-green-text)">Downloaded. Keep the file somewhere safe, such as a password manager.</p>}
        {kept === 'copy_failed' && <p role="alert" className="text-(--color-error)">Couldn&apos;t copy. Take a screenshot or write it down.</p>}
        {kept === 'download_failed' && (
          <p role="status">
            {savesFile ? 'No file was saved. Save it, or copy the code and type two parts back.' : 'No file saved. Copy the code or write it down.'}
          </p>
        )}
      </Body>
    )
  }
  return (
    <div className="space-y-3">
      <h2 className="text-sm font-semibold text-(--color-text)">Check your recovery code</h2>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          confirm.mutate({ first: first.trim(), second: second.trim() })
        }}
      >
        <Field label={`Type group ${check[0]}`} htmlFor="recovery-first">
          <Input id="recovery-first" value={first} onChange={(event) => setFirst(event.target.value)} {...typing} />
        </Field>
        <Field label={`Type group ${check[1]}`} htmlFor="recovery-second">
          <Input id="recovery-second" value={second} onChange={(event) => setSecond(event.target.value)} {...typing} />
        </Field>
        {failed}
        <ActionRow>
          <Button size="sm" disabled={busy || confirm.isPending} onClick={onCancel}>Cancel</Button>
          <Button size="sm" disabled={confirm.isPending} onClick={() => setStep('show')}>Show the code again</Button>
          <Button type="submit" variant="primary" size="sm" disabled={confirm.isPending || !first.trim() || !second.trim()}>
            Confirm
          </Button>
        </ActionRow>
      </form>
    </div>
  )
}
