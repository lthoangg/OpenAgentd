/**
 * The recovery code of a new account (spec 4.1), on whichever device creates
 * it: shown once, then two groups typed back. It may be selected, copied and
 * screenshotted (tunnel-threats.md, "Recovery code": the code alone does not
 * open the account); a copy is cleared, best effort, after two minutes.
 */
import { useState } from 'react'

import { Body } from '@/components/settings/pages/remote-copy'
import { Button } from '@/components/ui/button'
import { ActionRow } from '@/components/ui/action-row'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { PanelSection } from '@/components/ui/panel-section'
import { scheduleClipboardClear } from '@/lib/clipboard-clear'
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

/**
 * The recovery code, once, with Copy code and where to keep it; then two
 * groups typed back.
 */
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
  const [step, setStep] = useState<'show' | 'check'>('show')
  const [first, setFirst] = useState('')
  const [second, setSecond] = useState('')
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle')
  const typing = { autoComplete: 'off', autoCapitalize: 'characters', spellCheck: false, className: 'h-9 font-mono' } as const

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code)
      scheduleClipboardClear()
      setCopied('copied')
    } catch {
      setCopied('failed')
    }
  }

  if (step === 'show') {
    return (
      <PanelSection title="Recovery code">
        <Body>
          <p className="text-(--color-text)">Save your recovery code.</p>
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
            <Button size="sm" onClick={() => { void copy() }}>Copy code</Button>
            <Button variant="primary" size="sm" onClick={() => setStep('check')}>I saved it</Button>
            <Button size="sm" disabled={busy} onClick={onCancel}>Cancel</Button>
          </div>
          {copied === 'copied' && <p role="status" className="text-(--accent-green-text)">Copied. The clipboard is cleared in 2 minutes.</p>}
          {copied === 'failed' && <p role="alert" className="text-(--color-error)">Couldn&apos;t copy. Take a screenshot or write it down.</p>}
        </Body>
      </PanelSection>
    )
  }
  return (
    <PanelSection title="Check your recovery code">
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
        {confirm.error && (
          // A wrong group comes back as a sentence for people; anything else
          // is the machine's, behind Details.
          failureSentence(confirm.error) ? (
            <p role="alert" className="text-xs text-(--color-error)">{confirm.error.message}</p>
          ) : (
            <div role="alert" className="text-xs">
              <p className="text-(--color-error)">Couldn't create the account. Check your connection, then confirm again.</p>
              <ErrorDetails of="creating the account" error={confirm.error.message} />
            </div>
          )
        )}
        <ActionRow>
          <Button size="sm" disabled={busy || confirm.isPending} onClick={onCancel}>Cancel</Button>
          <Button size="sm" disabled={confirm.isPending} onClick={() => setStep('show')}>Show the code again</Button>
          <Button type="submit" variant="primary" size="sm" disabled={confirm.isPending || !first.trim() || !second.trim()}>
            Confirm
          </Button>
        </ActionRow>
      </form>
    </PanelSection>
  )
}
