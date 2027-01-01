/**
 * A plugin's settings page, drawn from the JSON Schema its manifest declares
 * (``contributes.settings``): a text box, a number box, a switch or a choice
 * per property. A secret is write-only: the form shows whether one is saved,
 * can replace or clear it, and never gets it back. Save sends only what
 * changed, so a secret the form never saw stays as it is.
 */
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  getPluginSettings,
  savePluginSettings,
  type PluginSettingProperty,
  type PluginSettingValue,
} from '@/api/client'
import { queryKeys } from '@/queries/keys'
import { useToastStore } from '@/stores/useToastStore'
import { useJustDone } from '@/components/settings/useJustDone'
import { Button } from '@/components/ui/button'
import { ErrorDetails } from '@/components/ui/error-details'
import { Dropdown, DropdownItem } from '@/components/ui/menu/dropdown'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { errorMessage } from '@/utils/errors'
import { failureToast } from '@/lib/failure-toast'

type Changes = Record<string, PluginSettingValue | null>

function SettingControl({ id, name, prop, value, secretSet, onChange }: {
  id: string
  name: string
  prop: PluginSettingProperty
  value: PluginSettingValue | undefined
  secretSet: boolean
  /** `null` clears the saved value; `undefined` drops the change. */
  onChange: (value: PluginSettingValue | null | undefined) => void
}) {
  const label = prop.title ?? name
  if (prop.type === 'boolean') {
    return <Switch checked={value === true} onCheckedChange={(on) => onChange(on)} aria-label={label} />
  }
  if (prop.enum) {
    return (
      <Dropdown id={id} aria-label={label} value={typeof value === 'string' ? value : ''} onValueChange={onChange} trigger={typeof value === 'string' ? value : 'Choose…'}>
        {prop.enum.map((option) => <DropdownItem key={option} value={option}>{option}</DropdownItem>)}
      </Dropdown>
    )
  }
  if (prop.format === 'secret') {
    return (
      <div className="flex items-center gap-2">
        <Input
          id={id}
          type="password"
          autoComplete="off"
          value={typeof value === 'string' ? value : ''}
          placeholder={secretSet ? 'Saved, type to replace' : 'Not set'}
          onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
        />
        {secretSet && (
          <Button type="button" variant="quiet" onClick={() => onChange(null)}>Clear</Button>
        )}
      </div>
    )
  }
  const numeric = prop.type === 'number' || prop.type === 'integer'
  return (
    <Input
      id={id}
      type={numeric ? 'number' : 'text'}
      step={prop.type === 'integer' ? 1 : undefined}
      value={value === undefined ? '' : String(value)}
      placeholder={prop.default !== undefined ? String(prop.default) : undefined}
      onChange={(e) => {
        const text = e.target.value
        if (text === '') return onChange(null)
        onChange(numeric ? Number(text) : text)
      }}
    />
  )
}

export function PluginSettingsForm({ plugin }: { plugin: string }) {
  const client = useQueryClient()
  const push = useToastStore((s) => s.push)
  const [saved, markSaved] = useJustDone()
  const { data, isLoading, isError, error } = useQuery({
    queryKey: queryKeys.pluginSettings(plugin),
    queryFn: () => getPluginSettings(plugin),
  })
  // What the user changed and has not saved; `null` clears a value.
  const [changes, setChanges] = useState<Changes>({})
  const save = useMutation({
    mutationFn: () => savePluginSettings(plugin, changes),
    onSuccess: (next) => {
      client.setQueryData(queryKeys.pluginSettings(plugin), next)
      setChanges({})
      markSaved()
    },
    onError: (err) => push(failureToast(`Couldn't save the settings of ${plugin}`, err)),
  })

  if (isLoading) return <Skeleton className="h-8 w-56" />
  if (isError || !data) {
    return (
      <div>
        <p className="text-xs text-(--color-error)">{`Couldn't load the settings of ${plugin}. Close and reopen this page to try again.`}</p>
        <ErrorDetails of={plugin} error={isError ? errorMessage(error) : null} />
      </div>
    )
  }

  const dirty = Object.keys(changes).length > 0
  return (
    <form
      aria-label={`Settings of ${plugin}`}
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        if (dirty) save.mutate()
      }}
    >
      {Object.entries(data.schema.properties).map(([name, prop]) => {
        const id = `plugin-setting-${plugin}-${name}`
        const secret = prop.format === 'secret'
        const changed = Object.hasOwn(changes, name)
        const value = changed ? (changes[name] ?? undefined) : secret ? undefined : data.values[name]
        const secretSet = secret && (changed ? changes[name] !== null : data.secrets[name] === true)
        return (
          <Field key={name} label={prop.title ?? name} hint={prop.description ?? null} htmlFor={prop.type === 'boolean' ? undefined : id}>
            <SettingControl
              id={id}
              name={name}
              prop={prop}
              value={value}
              secretSet={secretSet}
              onChange={(next) => setChanges((all) => {
                const rest = { ...all }
                if (next === undefined) delete rest[name]
                else rest[name] = next
                return rest
              })}
            />
          </Field>
        )
      })}
      <div className="flex items-center gap-2">
        <Button type="submit" disabled={!dirty} pending={save.isPending} aria-live="polite">{saved && !dirty ? 'Saved' : 'Save'}</Button>
        {dirty && <Button type="button" variant="quiet" onClick={() => setChanges({})}>Discard changes</Button>}
      </div>
    </form>
  )
}
