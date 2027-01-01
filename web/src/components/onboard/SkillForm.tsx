/**
 * SkillForm — the form a skill declares in its frontmatter (`form:`,
 * `appv3_agent::skills::form`), opened by picking the skill from the `/`
 * menu or the palette, or by sending a bare `/name`. It is the `/onboard`
 * form's surface for any skill: a dialog on desktop, a bottom sheet on a
 * phone. Send posts `/name` and a `- Label: answer` line per answer
 * (`formMessage`), which the server reads as the skill's ARGUMENTS.
 *
 * The fields live in `SkillFormFields`, keyed by the skill, so each opening
 * starts from the form's defaults.
 */
import { useId, useState, type FormEvent } from 'react'

import type { SkillFormField, SkillFormSpec } from '@/api/types'
import { sendFromComposer } from '@/components/AgentChatView/heldMessages'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Dropdown, DropdownItem } from '@/components/ui/menu/dropdown'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { useIsPhone } from '@/hooks/use-is-phone'
import { useSkillFormStore, type SkillFormRequest } from '@/stores/useSkillFormStore'
import { formMessage, oneLine } from './onboard-message'

type Answers = Record<string, string | boolean>

function startingAnswers(form: SkillFormSpec): Answers {
  return Object.fromEntries(form.fields.map((f) => [f.id, f.default ?? (f.type === 'toggle' ? false : '')]))
}

/** What a field's answer reads as in the message: a toggle is Yes or No. */
function answerText(field: SkillFormField, answer: string | boolean | undefined): string {
  if (field.type === 'toggle') return answer === true ? 'Yes' : 'No'
  return typeof answer === 'string' ? answer : ''
}

/** The message the form sends for ``answers``: ``/name`` and a line per answer. */
export function skillFormMessage(name: string, form: SkillFormSpec, answers: Answers): string {
  return formMessage(name.replace('/', ':'), form.fields.map((f) => [f.label, answerText(f, answers[f.id])]))
}

function FieldControl({ field, id, value, onChange }: { field: SkillFormField; id: string; value: string | boolean | undefined; onChange: (value: string | boolean) => void }) {
  const text = typeof value === 'string' ? value : ''
  switch (field.type) {
    case 'text-long':
      return <Textarea id={id} value={text} onChange={(e) => onChange(e.target.value)} placeholder={field.placeholder} className="min-h-18" autoCapitalize="sentences" />
    case 'choice':
      return <SegmentedControl<string> label={field.label} value={text} onChange={onChange} options={(field.options ?? []).map((o) => ({ value: o, label: o }))} fill />
    case 'select':
      // `value` always set (`''` before an answer) keeps the Dropdown a select: as a menu it would not report the pick.
      return (
        <Dropdown id={id} aria-label={field.label} value={text} onValueChange={onChange} trigger={field.placeholder ?? 'Choose…'} className="w-full justify-between">
          {(field.options ?? []).map((o) => <DropdownItem key={o} value={o}>{o}</DropdownItem>)}
        </Dropdown>
      )
    case 'toggle':
      return <Switch id={id} aria-label={field.label} checked={value === true} onCheckedChange={onChange} />
    default:
      return <Input id={id} value={text} onChange={(e) => onChange(e.target.value)} placeholder={field.placeholder} autoComplete="off" autoCapitalize="sentences" />
  }
}

function SkillFormFields({ request, workspace, phone, onClose, onCancel }: { request: SkillFormRequest; workspace: string; phone: boolean; onClose: () => void; onCancel: () => void }) {
  const ids = useId()
  const { form, name } = request
  const [answers, setAnswers] = useState<Answers>(() => startingAnswers(form))
  const missing = form.fields.some((f) => f.required && f.type !== 'toggle' && oneLine(answerText(f, answers[f.id])) === '')
  const canSend = !missing && Boolean(workspace)

  const send = (event: FormEvent) => {
    event.preventDefault()
    if (!canSend) return
    onClose()
    void sendFromComposer(workspace, skillFormMessage(name, form, answers))
  }

  const buttons = (
    <>
      <Button type="button" onClick={onCancel}>Cancel</Button>
      <Button type="submit" variant="primary" disabled={!canSend}>{form.submit ?? 'Send'}</Button>
    </>
  )

  return (
    <form onSubmit={send} className="flex flex-col gap-3">
      {form.fields.map((field, i) => {
        const id = `${ids}-${i}`
        const labelled = field.type !== 'choice'
        return (
          <Field key={field.id} label={field.label} required={field.required && field.type !== 'toggle'} htmlFor={labelled ? id : undefined}>
            <FieldControl field={field} id={id} value={answers[field.id]} onChange={(value) => setAnswers((current) => ({ ...current, [field.id]: value }))} />
          </Field>
        )
      })}
      {phone ? (
        // Pinned to the bottom of the scrolling sheet, so Send stays in reach.
        <div className="sticky bottom-0 -mx-4 mt-1 flex gap-2 bg-(--bg-page) px-4 pt-2 pb-2 *:flex-auto">{buttons}</div>
      ) : (
        <DialogFooter className="mt-1">{buttons}</DialogFooter>
      )}
    </form>
  )
}

export function SkillForm({ workspace }: { workspace: string }) {
  const request = useSkillFormStore((s) => s.request)
  const close = useSkillFormStore((s) => s.close)
  const phone = useIsPhone()
  // Kept while the surface fades out after Close.
  const [shown, setShown] = useState(request)
  if (request && request !== shown) setShown(request)
  if (!shown) return null
  // Closing without sending (Cancel, the sheet's close, the dialog's dismiss).
  const cancel = () => {
    if (request) request.onCancel?.()
    close()
  }
  const open = request !== null
  const title = shown.form.title ?? `/${shown.name.replace('/', ':')}`
  // The skill's own description stands in for a missing title and description, never under a title that says the same.
  const description = shown.form.description ?? (shown.form.title ? '' : shown.description)
  const fields = <SkillFormFields key={shown.name} request={shown} workspace={workspace} phone={phone} onClose={close} onCancel={cancel} />

  if (phone) {
    return (
      <BottomSheet open={open} onClose={cancel} label={title} title={title}>
        <div className="px-4 pb-2">
          {description && <p className="mb-4 text-meta text-(--color-text-muted)">{description}</p>}
          {fields}
        </div>
      </BottomSheet>
    )
  }
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) cancel() }}>
      <DialogContent size="md">
        <DialogHeader className="mb-4">
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {fields}
      </DialogContent>
    </Dialog>
  )
}
