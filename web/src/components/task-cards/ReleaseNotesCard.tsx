/**
 * A version's release notes, as a card in the notices column: opened by the
 * update notice's What's new, and by the "See release notes" link of
 * Settings → About. Reading them blocks nothing.
 */
import { useCallback, useEffect, useReducer, useRef } from 'react'
import { useHeightGlide } from '@/hooks/useHeightGlide'
import { fetchReleaseNotes } from '@/lib/updater'
import { openExternalUrl } from '@/lib/open-external'
import { buttonVariants } from '@/components/ui/button'
import { TaskCard } from '@/components/task-cards/TaskCard'
import { MarkdownBlock } from '@/utils/markdown'
import { LoadError } from '@/components/ui/load-error'
import type { ReleaseNotesRequest } from '@/stores/useTaskCardStore'
import { NO_RELEASE_NOTES, releaseNotesFailed, releaseNotesOf, releaseNotesStep } from './release-notes-state'

/** Open while it is mounted; asks GitHub for the notes as it opens. */
export function ReleaseNotesCard({ version, fallbackNotes, onClose }: ReleaseNotesRequest & { onClose: () => void }) {
  const [releaseNotes, send] = useReducer(releaseNotesStep, NO_RELEASE_NOTES)
  const notes = releaseNotesOf(releaseNotes)
  const failed = releaseNotesFailed(releaseNotes)
  const bodyClipRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  useHeightGlide(bodyClipRef, bodyRef, true)

  // The answer carries the request it was asked with: a late one is dropped.
  const requests = useRef(0)
  const loadNotes = useCallback(async () => {
    const n = ++requests.current
    send({ type: 'load' })
    try {
      send({ type: 'loaded', n, notes: await fetchReleaseNotes(version) })
    } catch {
      send({ type: 'failed', n })
    }
  }, [version])
  useEffect(() => { void loadNotes() }, [loadNotes])

  return (
    <TaskCard
      title={`What's new in ${version}`}
      onClose={onClose}
      actions={notes?.url ? (
        <a
          data-slot="button"
          className={buttonVariants({ variant: 'quiet', size: 'xs' })}
          href={notes.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(event) => {
            event.preventDefault()
            void openExternalUrl(notes.url)
          }}
        >
          View in GitHub
        </a>
      ) : null}
    >
      {/* The notes load after the card opens: it glides to their height
          (useHeightGlide) rather than jumping. */}
      <div ref={bodyClipRef} className="overflow-hidden">
        <div ref={bodyRef} className="[&_:is(h1,h2,h3):first-child]:mt-0!">
          {failed && <LoadError message="Couldn't load the release notes from GitHub." onRetry={() => { void loadNotes() }} className="mb-3" />}
          <MarkdownBlock content={notes?.body ?? fallbackNotes ?? (failed ? '' : 'Loading release notes…')} />
        </div>
      </div>
    </TaskCard>
  )
}
