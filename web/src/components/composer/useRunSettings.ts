/**
 * useRunSettings — everything the run deck and the run picker show about how
 * the next message runs: the model, its thinking level, the account, and the
 * choices for each. One place, so the chip and the picker can never disagree.
 */
import { useEffect, useMemo, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useShallow } from 'zustand/react/shallow'

import type { ModelCatalogEntry } from '@/api/types'
import type { ProviderInfo, StoredCredential } from '@/api/client'
import { queryKeys, useProvidersQuery } from '@/queries'
import { useAgentsQuery } from '@/queries/useAgentsQuery'
import { useRegistryQuery } from '@/queries/useAgentSettingsQueries'
import { accountChoices, accountInUse, effectiveRun, splitModelId } from '@/lib/run-settings'
import { fitThinkingLevel, pickableThinkingLevels } from '@/lib/thinking-levels'
import { useAgentStore } from '@/stores/useAgentStore'
import { turnAccount } from '@/utils/turns'

export interface RunSettings {
  /** The lead agent's file name (`code` unless the workspace overrides it). */
  agentName: string | null
  agentModel: string | null
  agentThinkingLevel: string | null
  /** What the next message runs with. */
  model: string | null
  /** The agent is still being read, so "no model" is not known yet. */
  modelPending?: boolean
  provider: string
  thinkingLevel: string | null
  /** Chat models the picker lists (no image or video generators). */
  models: ModelCatalogEntry[]
  /** The list is still the placeholder built from the providers list: its rows carry no levels. */
  modelsLoading: boolean
  providerInfo: ProviderInfo | undefined
  /** The provider's enabled accounts (one is enough), or `null` when it has none to show. */
  accounts: StoredCredential[] | null
  /** The account the session is locked to (it starts there); `null` when it has none. */
  credentialId: string | null
  pinnedAccount: StoredCredential | null
  /**
   * The account the session runs on (see `accountInUse`): the lock while it
   * has room, else the one it moved to. `null` when there is no choice.
   */
  inUseAccount: StoredCredential | null
}

/** The newest account the lead's transcript names: an answer's, or a switch's. */
function selectServedLabel(s: ReturnType<typeof useAgentStore.getState>): string | null {
  const stream = s.leadName ? s.agentStreams[s.leadName] : undefined
  if (!stream) return null
  return turnAccount(stream.currentBlocks ?? []) ?? turnAccount(stream.blocks ?? []) ?? null
}

export function useRunSettings(workspace: string | null): RunSettings {
  const session = useAgentStore(useShallow((s) => ({
    model: s.sessionModel,
    thinkingLevel: s.sessionThinkingLevel,
    credentialId: s.sessionCredentialId,
  })))
  const servedLabel = useAgentStore(selectServedLabel)
  // A switch (or an answer on another account) changes which accounts are
  // cooling and which one is next: read the accounts again. The first
  // answer seen counts too: a composer that mounts after a failover (a new
  // chat becoming its chat view) holds a list from before it.
  const queryClient = useQueryClient()
  const lastServed = useRef<string | null>(null)
  useEffect(() => {
    if (!servedLabel || lastServed.current === servedLabel) return
    lastServed.current = servedLabel
    void queryClient.invalidateQueries({ queryKey: queryKeys.settings.providers() })
  }, [queryClient, servedLabel])
  // A turn that ends reads the accounts again too (the run's ``turn_ended``,
  // in the cache bridge): it may have moved to another account with no
  // answer naming it here.
  const agents = useAgentsQuery(workspace, Boolean(workspace))
  const agent = agents.data?.agents?.[0]
  const agentPending = agents.isPending
  const registry = useRegistryQuery()
  const providers = useProvidersQuery()
  const modelsLoading = registry.isLoading || registry.isPlaceholderData

  return useMemo(() => {
    const agentModel = agent?.model ?? null
    const agentThinkingLevel = agent?.thinking_level ?? null
    const models = (registry.data?.models ?? []).filter((m) => !m.output_image && !m.output_video)
    const saved = effectiveRun(session, { model: agentModel, thinkingLevel: agentThinkingLevel })
    // The menu and chip show the level that runs: a saved Off on a model
    // that cannot turn thinking off runs (and shows) as its lowest level.
    const levels = pickableThinkingLevels(models.find((m) => m.id === saved.model), !modelsLoading)
    const run = { ...saved, thinkingLevel: fitThinkingLevel(levels, saved.thinkingLevel) }
    const provider = run.model ? splitModelId(run.model).provider : ''
    const providerInfo = providers.data?.providers.find((p) => p.id === provider)
    const accounts = accountChoices(providerInfo)
    const pinnedAccount = session.credentialId
      ? (providerInfo?.stored_credentials ?? []).find((c) => c.id === session.credentialId) ?? null
      : null
    const inUseAccount = accountInUse(accounts, session.credentialId, servedLabel)
    return {
      agentName: agent?.name ?? null,
      agentModel,
      agentThinkingLevel,
      model: run.model,
      modelPending: !run.model && agentPending,
      provider,
      thinkingLevel: run.thinkingLevel,
      models,
      modelsLoading,
      providerInfo,
      accounts,
      credentialId: session.credentialId,
      pinnedAccount,
      inUseAccount,
    }
  }, [agent, agentPending, session, servedLabel, registry.data, modelsLoading, providers.data])
}
