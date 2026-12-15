/**
 * OnboardForm — "Tell the agent about you", opened by ``/onboard`` and by the
 * getting-started card (``useOnboardStore``). Five optional questions; Send
 * posts one message, ``/onboard`` and a line per answer (``onboardMessage``),
 * which the agent saves to its memory. A dialog on desktop, a bottom sheet
 * on a phone (its footer stacked, Send on top, as ``DialogFooter`` does).
 *
 * The language starts as the browser's, so it alone does not count as an
 * answer: Send waits for a field to differ from where it started. The fields
 * live in ``OnboardFields``, which mounts with the surface, so each opening
 * starts empty. The form does not read memory back: it is free text.
 *
 * A send that starts a new session titles it "About you" once the server has
 * accepted it. The title is saved as a user title, which automatic titling
 * leaves alone. It goes after the accept because the server writes the
 * placeholder title (the message's first words) while accepting, and the
 * model-made title checks for a user title again just before it saves. A
 * send in an existing session keeps that session's title.
 */
import { useId, useState, type FormEvent } from 'react'

import { Button } from '@/components/ui/button'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Textarea } from '@/components/ui/textarea'
import { useIsPhone } from '@/hooks/use-is-phone'
import { updateSessionTitle } from '@/api/client'
import { sendFromComposer } from '@/components/AgentChatView/heldMessages'
import { queryClient } from '@/lib/query-client'
import { applySessionRename } from '@/queries/session-rename'
import { useAgentStore } from '@/stores/useAgentStore'
import { useOnboardStore } from '@/stores/useOnboardStore'
import { browserLanguageName, onboardMessage, type OnboardAnswers, type OnboardReplies } from './onboard-message'

const TITLE = 'Tell the agent about you'
const SESSION_TITLE = 'About you'
const DESCRIPTION = 'Every question is optional. The agent saves what is useful to its memory; edit it any time in Settings → Memory.'

const REPLIES: { value: OnboardReplies; label: string }[] = [
  { value: 'short', label: 'Short' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'detailed', label: 'Detailed' },
]

function OnboardFields({ workspace, phone, onClose }: { workspace: string; phone: boolean; onClose: () => void }) {
  const ids = useId()
  const [start] = useState<OnboardAnswers>(() => ({ name: '', work: '', language: browserLanguageName(), replies: '', rules: '' }))
  const [answers, setAnswers] = useState(start)
  const set = <K extends keyof OnboardAnswers>(key: K, value: OnboardAnswers[K]) => setAnswers((current) => ({ ...current, [key]: value }))

  const message = onboardMessage(answers)
  const changed = (Object.keys(start) as (keyof OnboardAnswers)[]).some((key) => answers[key].trim() !== start[key].trim())
  const canSend = changed && message !== null

  const send = (event: FormEvent) => {
    event.preventDefault()
    if (!canSend || !workspace || message === null) return
    onClose()
    const startsSession = !useAgentStore.getState().sessionId
    void sendFromComposer(workspace, message).then(async (accepted) => {
      if (!accepted) return
      useOnboardStore.getState().markSent()
      const id = useAgentStore.getState().sessionId
      if (!startsSession || !id) return
      // The title is a nicety: a failure leaves the placeholder one.
      await updateSessionTitle(id, SESSION_TITLE).then((updated) => applySessionRename(queryClient, updated), () => {})
    })
  }

  const buttons = (
    <>
      <Button type="button" onClick={onClose}>Cancel</Button>
      <Button type="submit" variant="primary" disabled={!canSend || !workspace}>Send</Button>
    </>
  )

  return (
    <form onSubmit={send} className="flex flex-col gap-3">
      <Field label="What should I call you?" htmlFor={`${ids}-name`}>
        <Input id={`${ids}-name`} value={answers.name} onChange={(e) => set('name', e.target.value)} autoComplete="off" autoCapitalize="words" />
      </Field>
      <Field label="What do you work on?" htmlFor={`${ids}-work`}>
        <Input
          id={`${ids}-work`}
          value={answers.work}
          onChange={(e) => set('work', e.target.value)}
          placeholder="Backend engineer, mostly Rust"
          autoComplete="off"
          autoCapitalize="sentences"
        />
      </Field>
      <Field label="Which language should I reply in?" htmlFor={`${ids}-language`}>
        <Input id={`${ids}-language`} value={answers.language} onChange={(e) => set('language', e.target.value)} autoComplete="off" autoCapitalize="words" />
      </Field>
      <Field label="How should replies read?">
        <SegmentedControl<OnboardReplies | ''>
          label="How should replies read?"
          value={answers.replies}
          onChange={(value) => set('replies', value)}
          options={REPLIES}
          fill
        />
      </Field>
      <Field label="Anything I should always do or never do?" htmlFor={`${ids}-rules`}>
        <Textarea
          id={`${ids}-rules`}
          value={answers.rules}
          onChange={(e) => set('rules', e.target.value)}
          className="min-h-18"
          autoCapitalize="sentences"
        />
      </Field>
      {phone ? (
        // Pinned to the bottom of the scrolling sheet, so Send stays in reach.
        <div className="sticky bottom-0 -mx-4 mt-1 flex flex-col-reverse gap-2 bg-(--bg-page) px-4 pt-2 pb-2">{buttons}</div>
      ) : (
        <DialogFooter className="mt-1">{buttons}</DialogFooter>
      )}
    </form>
  )
}

export function OnboardForm({ workspace }: { workspace: string }) {
  const open = useOnboardStore((s) => s.open)
  const close = useOnboardStore((s) => s.close)
  const phone = useIsPhone()

  if (phone) {
    return (
      <BottomSheet open={open} onClose={close} label={TITLE}>
        <div className="px-4 pb-2">
          <h2 className="text-title leading-snug font-semibold text-(--color-text)">{TITLE}</h2>
          <p className="mt-1.5 mb-4 text-meta text-(--color-text-muted)">{DESCRIPTION}</p>
          <OnboardFields workspace={workspace} phone onClose={close} />
        </div>
      </BottomSheet>
    )
  }
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close() }}>
      <DialogContent size="md">
        <DialogHeader className="mb-4">
          <DialogTitle>{TITLE}</DialogTitle>
          <DialogDescription>{DESCRIPTION}</DialogDescription>
        </DialogHeader>
        <OnboardFields workspace={workspace} phone={false} onClose={close} />
      </DialogContent>
    </Dialog>
  )
}
