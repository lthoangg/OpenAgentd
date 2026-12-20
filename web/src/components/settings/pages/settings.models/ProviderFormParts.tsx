/**
 * Pieces of a provider's credential forms that every kind shares: the
 * failed-check notice and the base URL field (ProviderCard).
 */
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'

/** A failed check, inline under the form: why, with Retry and Save anyway. */
export function SaveFailure({ message, onRetry, onSaveAnyway, busy }: { message: string; onRetry: () => void; onSaveAnyway: () => void; busy: boolean }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-control bg-(--color-error-subtle) px-3 py-2">
      <p className="min-w-0 flex-1 basis-48 text-xs text-(--color-error)">{message}</p>
      <div className="flex shrink-0 items-center gap-1">
        <Button type="button" size="sm" variant="secondary" onClick={onRetry} disabled={busy}>Retry</Button>
        <Button type="button" size="sm" variant="quiet" onClick={onSaveAnyway} disabled={busy}>Save anyway</Button>
      </div>
    </div>
  )
}

/** A local or self-hosted server's address: one field wherever a provider takes one. */
export function BaseUrlField({ id, value, onChange, placeholder, required = false, invalid = false }: {
  id: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  required?: boolean
  invalid?: boolean
}) {
  return (
    <Field label="Base URL" htmlFor={id}>
      <Input
        id={id}
        type="url"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete="off"
        className="h-9 font-mono text-xs"
        spellCheck={false}
        required={required}
        aria-invalid={invalid || undefined}
      />
    </Field>
  )
}
