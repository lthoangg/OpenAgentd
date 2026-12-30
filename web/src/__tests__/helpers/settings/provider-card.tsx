/**
 * Provider card fixtures: a provider as `GET /settings/providers` lists it,
 * a stored credential, and the card rendered with its own QueryClient.
 */
import type { ProviderInfo, StoredCredential } from '@/api/client'
import { ProviderCard } from '@/components/settings/pages/settings.models/ProviderCard'
import { TaskCards } from '@/components/task-cards/TaskCards'
import { useTaskCardStore } from '@/stores/useTaskCardStore'
import { renderWithQuery } from './query'

/**
 * Every field the server always sends, with the values of a connected API-key
 * provider; `fields` name the provider and say how it differs.
 */
export const providerInfo = (fields: Partial<ProviderInfo>): ProviderInfo => ({
  id: 'provider', label: 'Provider', description: '', kind: 'api_key', credentials: [],
  saved_credentials: {}, env_var: '', env_vars: [], oauth_command: '', docs_url: '',
  is_configured: true, is_saved: true, cached_models: [], visible_models: [],
  is_disconnected: false, public_access: false,
  ...fields,
})

/** A ready API key, `cred_a` "Personal", unless `overrides` say otherwise. */
export const storedCredential = (overrides: Partial<StoredCredential>): StoredCredential => ({
  id: 'cred_a',
  label: 'Personal',
  disabled: false,
  kind: 'api_key',
  hint: '…a1b2',
  settings: {},
  status: 'ready',
  backup: false, next: false,
  cooldown_until: null,
  cooldown_reason: null,
  ...overrides,
})

/** The card, with the task cards its sign-in opens in, under a QueryClient with retries off; returns the client too. */
export function renderCard(provider: ProviderInfo, props: { defaultExpanded?: boolean } = {}) {
  useTaskCardStore.setState({ notes: null, signIns: [], open: null })
  const view = renderWithQuery(<><ProviderCard provider={provider} {...props} /><TaskCards /></>)
  return { ...view, queryClient: view.client }
}
