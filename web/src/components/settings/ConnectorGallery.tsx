/**
 * Ready-made connectors on Settings → Connectors: the marketplace's list,
 * minus the ones already added, under "Add a connector". It follows the
 * Model providers pattern (DESIGN.md → Panels and management surfaces): a
 * filter, the first four, then "Show N more".
 *
 * Each row's one button says what adding takes: Add (free), Add and sign in
 * (the service's page opens on the click, so no popup blocker stops it) or
 * Add with key (the row opens for it; the key goes to the server's secret
 * store and never into a session). An entry for a connector still on an old address
 * offers Update instead.
 */
import { useId, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useQueryClient } from '@tanstack/react-query'
import { Search } from 'lucide-react'

import { ApiValidationError, cancelMcpSignIn, type GalleryEntry } from '@/api/client'
import { ConnectorIcon } from '@/components/ConnectorIcon'
import { McpSignInWaiting } from '@/components/settings/McpSignInWaiting'
import { SettingsListSkeleton, SettingsLoadError } from '@/components/settings/SettingsPage'
import { PINNED_FILTER, TEXT } from '@/components/settings/tokens'
import { ActionRow } from '@/components/ui/action-row'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Input } from '@/components/ui/input'
import { DisclosureButton } from '@/components/ui/link-row'
import { SearchBar } from '@/components/ui/search-bar'
import { SectionCard } from '@/components/ui/section-card'
import { useIsPhone } from '@/hooks/use-is-phone'
import { openSignInWindow, signInToMcpServer } from '@/lib/mcp-sign-in'
import { focusQuietly } from '@/lib/focus/quiet'
import { plural } from '@/lib/plural'
import { cn } from '@/lib/utils'
import { queryKeys } from '@/queries/keys'
import { useConnectorGalleryQuery, useEnableGalleryConnectorMutation, useUpdateGalleryConnectorMutation } from '@/queries/useMcpQuery'
import { useToastStore } from '@/stores/useToastStore'
import { errorMessage } from '@/utils/errors'

/** How long a failed sign-in's toast stays (an error toast otherwise waits to be closed). */
const SIGN_IN_FAILURE_MS = 8_000

/** Connectors to add shown before "Show N more" while the filter is empty. */
export const GALLERY_SHOWN = 4

/**
 * Entries still to add: none at their address yet, or one on an old address
 * to update. The one whose sign-in is under way stays too: it is added
 * before the sign-in, and its row is where the wait shows.
 */
function galleryToAdd(entries: GalleryEntry[], signingInId?: string): GalleryEntry[] {
  return entries.filter((e) => !e.server || e.update_for || e.id === signingInId)
}

function matchesGalleryQuery(e: GalleryEntry, query: string): boolean {
  const q = query.trim().toLowerCase()
  return !q || [e.name, e.description, e.example].some((f) => f?.toLowerCase().includes(q))
}

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/** The connector whose sign-in is open in the browser: its gallery id and server name. */
type SigningIn = { id: string; name: string } | null

function GalleryRow({ entry, compact, signingIn, setSigningIn, onAdded }: {
  entry: GalleryEntry
  /** A phone: short button labels. */
  compact: boolean
  /** Set while this row's sign-in is open in the browser. */
  signingIn: SigningIn
  setSigningIn: (s: SigningIn) => void
  /** It is added and its row is gone: a filter that found it would now find nothing. */
  onAdded: () => void
}) {
  const client = useQueryClient()
  const push = useToastStore((s) => s.push)
  const enable = useEnableGalleryConnectorMutation()
  const update = useUpdateGalleryConnectorMutation()
  const [keyOpen, setKeyOpen] = useState(false)
  const [key, setKey] = useState('')
  const keyButton = useRef<HTMLButtonElement>(null)
  const keyHintId = useId()
  const keyErrorId = useId()
  /** Why the last key was not taken. */
  const keyError = keyOpen && enable.isError ? errorMessage(enable.error) : null
  const busy = enable.isPending || update.isPending || signingIn !== null

  const fail = (title: string, err: unknown) => push({ tone: 'error', title, description: errorMessage(err) })
  const added = () => {
    push({ tone: 'success', title: `Added ${entry.name}`, description: 'It is under Added.' })
    onAdded()
  }

  const closeKey = () => {
    setKeyOpen(false)
    setKey('')
    enable.reset()
  }
  const cancelKey = () => {
    // The row's button is back before the focus goes to it.
    flushSync(closeKey)
    if (keyButton.current) focusQuietly(keyButton.current)
  }

  const add = async (withKey?: string) => {
    try {
      await enable.mutateAsync({ id: entry.id, key: withKey })
      closeKey()
      added()
    } catch (err) {
      // A key's failure shows under its field.
      if (withKey === undefined) fail(`Couldn't add ${entry.name}`, err)
    }
  }

  // The window opens now, on the click; the address arrives once the connector is added.
  const addAndSignIn = async () => {
    const popup = openSignInWindow()
    let name: string
    try {
      const server = await enable.mutateAsync({ id: entry.id })
      name = server.name
      if (server.state === 'ready') {
        popup?.close()
        added()
        return
      }
    } catch (err) {
      popup?.close()
      fail(`Couldn't add ${entry.name}`, err)
      return
    }
    setSigningIn({ id: entry.id, name })
    try {
      await signInToMcpServer(name, { popup })
      added()
    } catch (err) {
      // It can fail minutes after the tap, so it does not wait to be closed: the
      // row under Added still says it needs sign-in.
      push({ tone: 'error', title: `Couldn't sign in to ${entry.name}`, description: `${errorMessage(err)} It is added: open it under Added to sign in.` }, SIGN_IN_FAILURE_MS)
    } finally {
      setSigningIn(null)
      onAdded()
      void client.invalidateQueries({ queryKey: queryKeys.mcp.all() })
    }
  }

  let action
  if (entry.update_for) {
    action = (
      <Button size="sm" pending={update.isPending} disabled={busy}
        onClick={() => void update.mutateAsync(entry.id).catch((err) => fail(`Couldn't update ${entry.name}`, err))}>
        Update
      </Button>
    )
  } else if (entry.auth === 'none') {
    action = <Button size="sm" pending={enable.isPending} disabled={busy} onClick={() => void add()}>Add</Button>
  } else if (entry.auth === 'oauth') {
    // A phone row has no room for the long label beside the text; the name still says it.
    action = (
      <Button size="sm" pending={busy} disabled={busy} aria-label="Add and sign in" onClick={() => void addAndSignIn()}>
        {compact ? 'Add' : 'Add and sign in'}
      </Button>
    )
  } else {
    action = keyOpen ? null : <Button ref={keyButton} size="sm" disabled={busy} onClick={() => setKeyOpen(true)}>Add with key</Button>
  }
  const keyAuth = typeof entry.auth === 'object' ? entry.auth : null
  const keyLabel = keyAuth?.key_label ?? 'Key'

  return (
    <li data-connector={entry.id} className="px-3 py-2.5 md:px-4 md:py-3">
      <div className="flex items-center gap-3">
        <ConnectorIcon name={entry.name} icon={entry.icon} />
        <div className="min-w-0 flex-1">
          <span className={cn(TEXT.label, 'block truncate')}>{entry.name}</span>
          {/* The list is unsigned: the host is what the user checks before trusting a name. */}
          <span className={cn(TEXT.subtle, 'block truncate')}>{hostOf(entry.url)}</span>
          <p className={TEXT.hint}>{entry.update_for ? `A newer address for ${entry.update_for}.` : entry.description}</p>
          {entry.example && !entry.update_for && <p className={TEXT.subtle}>Try: &ldquo;{entry.example}&rdquo;</p>}
        </div>
        <div className="shrink-0">{action}</div>
      </div>
      {signingIn && <McpSignInWaiting className="mt-2" onCancel={() => void cancelMcpSignIn(signingIn.name)} />}
      {keyAuth && keyOpen && (
        <form
          className="mt-2.5 space-y-2"
          aria-label={`Add ${entry.name} with a key`}
          onSubmit={(e) => { e.preventDefault(); if (key.trim() && !enable.isPending) void add(key.trim()) }}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return
            // The form's own, not Settings'.
            e.preventDefault()
            e.stopPropagation()
            if (!enable.isPending) cancelKey()
          }}
        >
          <Input
            type="password"
            autoComplete="off"
            spellCheck={false}
            aria-label={keyLabel}
            aria-invalid={keyError !== null || undefined}
            aria-describedby={keyError === null ? keyHintId : keyErrorId}
            placeholder={keyLabel}
            value={key}
            onChange={(e) => setKey(e.target.value)}
            autoFocus
          />
          {keyError !== null && <p id={keyErrorId} role="alert" className="text-meta text-(--color-error) [overflow-wrap:anywhere]">{`Couldn't add ${entry.name}. ${keyError}`}</p>}
          <p id={keyHintId} className={TEXT.hint}>
            Stored on this computer. The agent never sees it.
            {keyAuth.key_url && (
              <>
                {' '}
                <a className="underline" href={keyAuth.key_url} target="_blank" rel="noreferrer noopener">Get a key</a>
              </>
            )}
          </p>
          <ActionRow align="end">
            <Button type="button" size="sm" disabled={enable.isPending} onClick={cancelKey}>Cancel</Button>
            <Button type="submit" size="sm" variant="primary" pending={enable.isPending} disabled={enable.isPending || !key.trim()}>Add</Button>
          </ActionRow>
        </form>
      )}
    </li>
  )
}

export function ConnectorGallery() {
  const { data, isLoading, error, refetch, isFetching } = useConnectorGalleryQuery()
  const [query, setQuery] = useState('')
  const [showAll, setShowAll] = useState(false)
  const [signingIn, setSigningIn] = useState<SigningIn>(null)
  const isPhone = useIsPhone()

  const toAdd = useMemo(() => galleryToAdd(data?.entries ?? [], signingIn?.id), [data, signingIn])
  const matching = useMemo(() => toAdd.filter((e) => matchesGalleryQuery(e, query)), [toAdd, query])
  const filtering = query.trim() !== ''
  const shown = filtering || showAll ? matching : matching.slice(0, GALLERY_SHOWN)
  const more = matching.length - shown.length

  if (isLoading) return <SettingsListSkeleton label="Loading ready-made connectors" rows={GALLERY_SHOWN} />
  if (error) {
    // A server from before the gallery answers 404: nothing to offer, nothing to report.
    if (error instanceof ApiValidationError && error.status === 404) return null
    return <SettingsLoadError message="Couldn't load ready-made connectors." error={error} onRetry={() => void refetch()} retrying={isFetching} />
  }
  // Every one is added already: the section takes no room.
  if (toAdd.length === 0) return null

  return (
    <section aria-labelledby="connectors-add" className="space-y-2 md:space-y-3">
      {/* On a phone the heading and its filter stay pinned while the list scrolls (design/phone.md). */}
      <div data-pinned-filter={isPhone ? '' : undefined} className={cn('flex flex-wrap items-center gap-x-4 gap-y-2', isPhone && PINNED_FILTER)}>
        <h2 id="connectors-add" className={cn('min-w-0 flex-1 select-none', TEXT.title)}>
          Add a connector <span className="font-normal tabular-nums text-(--color-text-muted)">{toAdd.length}</span>
        </h2>
        <SearchBar
          placeholder={`Filter ${plural(toAdd.length, 'connector')}`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          wrapperClassName={isPhone ? 'w-full' : 'w-56'}
        />
      </div>
      {matching.length === 0 ? (
        <SectionCard>
          <EmptyState
            fill={false}
            className="py-6"
            icon={Search}
            title="Nothing matches"
            body="No ready-made connector has that name."
            action={<Button size="sm" variant="secondary" onClick={() => setQuery('')}>Clear filter</Button>}
          />
        </SectionCard>
      ) : (
        <SectionCard>
          <ul id="connectors-add-list" className="divide-y divide-(--color-border-subtle)">
            {shown.map((e) => (
              <GalleryRow key={e.id} entry={e} compact={isPhone} signingIn={signingIn?.id === e.id ? signingIn : null} setSigningIn={setSigningIn}
                onAdded={() => setQuery('')} />
            ))}
            {more > 0 && (
              <li>
                <DisclosureButton open={false} controls="connectors-add-list" onClick={() => setShowAll(true)} className="min-h-11 items-center px-3 md:px-4">
                  <span className={TEXT.label}>{`Show ${more} more`}</span>
                </DisclosureButton>
              </li>
            )}
          </ul>
        </SectionCard>
      )}
    </section>
  )
}
