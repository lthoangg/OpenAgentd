/**
 * AgentProfileRow — one agent profile in Settings → Agents.
 *
 * Line one is the name with what it allows (who can start it, what it hides,
 * that it is the default); then its description, then a hint or warnings.
 * The model sits on the right of a desktop row and under the text on a
 * phone. A row of the user's own profiles opens its editor; a plugin's is
 * read-only and offers Copy to edit instead.
 */
import { ChevronRight } from 'lucide-react'

import type { AgentProfile } from '@/api/types'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { CARD_ROW_SURFACE } from '@/components/ui/link-row'
import { TEXT } from '@/components/settings/tokens'
import { cn } from '@/lib/utils'

/** The profile whose instructions are empty and which runs when none is picked: the app's own coding guidance went to a file. */
function hasNoInstructions(profile: AgentProfile): boolean {
  return profile.is_default && profile.instructions.trim() === ''
}

function Badges({ profile }: { profile: AgentProfile }) {
  return (
    <>
      {profile.is_default && <Chip>Default</Chip>}
      {profile.user_invocable && <Chip>You can start</Chip>}
      {profile.model_invocable && <Chip>Agents can start</Chip>}
      {profile.overrides && <Chip>{`Overrides ${profile.overrides}`}</Chip>}
    </>
  )
}

function Model({ model }: { model?: string | null }) {
  return model
    ? <span title={model} className="min-w-0 truncate font-mono text-meta text-(--color-text-muted) max-sm:font-sans max-sm:text-xs">{model}</span>
    : <span className="text-meta text-(--color-text-muted) max-sm:text-xs">Default model</span>
}

function Body({ profile }: { profile: AgentProfile }) {
  return (
    <>
      <span className="flex flex-wrap items-center gap-1.5 max-sm:pr-6">
        <span data-row-label="" className={cn('mr-0.5 min-w-0 truncate', TEXT.label)}>{profile.name}</span>
        <Badges profile={profile} />
      </span>
      <span className={cn('block', TEXT.hint)}>{profile.description}</span>
      {hasNoInstructions(profile) && (
        <span className={cn('mt-1 block', TEXT.hint)}>No instructions yet. Add some to shape every session.</span>
      )}
      {profile.warnings.map((warning) => (
        <span key={warning} className="mt-1 flex items-start gap-2 text-meta leading-snug text-(--color-text-2)">
          <Chip tone="warning" className="mt-px">Warning</Chip>
          <span className="min-w-0 [overflow-wrap:anywhere]">{warning}</span>
        </span>
      ))}
    </>
  )
}

const ROW_LAYOUT = 'flex w-full gap-1.5 px-4 py-2.5 text-left sm:items-center sm:gap-4 max-sm:flex-col'

/** A profile of the user's own: the whole row opens its editor. */
export function AgentProfileRow({ profile, onOpen }: { profile: AgentProfile; onOpen: () => void }) {
  return (
    <button
      type="button"
      data-focus-ring="inset"
      data-link-row=""
      onClick={onOpen}
      className={cn(ROW_LAYOUT, 'relative min-h-14', CARD_ROW_SURFACE)}
    >
      <span className="min-w-0 flex-1"><Body profile={profile} /></span>
      <span className="flex shrink-0 sm:w-40 sm:justify-end"><Model model={profile.model} /></span>
      <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-(--color-text-muted) max-sm:absolute max-sm:top-3.5 max-sm:right-4" />
    </button>
  )
}

/** A plugin's profile: it cannot change here, so it is copied into the project or the global folder to edit. */
export function PluginProfileRow({ profile, onCopy }: { profile: AgentProfile; onCopy: () => void }) {
  return (
    <div className={cn(ROW_LAYOUT, 'min-h-14')}>
      <div className="min-w-0 flex-1"><Body profile={profile} /></div>
      <span className="flex shrink-0 sm:w-40 sm:justify-end"><Model model={profile.model} /></span>
      <Button size="sm" aria-label={`Copy to edit ${profile.name}`} onClick={onCopy} className="max-sm:self-start">Copy to edit</Button>
    </div>
  )
}
