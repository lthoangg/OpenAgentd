/**
 * A version's release notes (focus trap, Escape, focus return): opened by the
 * update notice's What's new, and by the "See release notes" link of Settings
 * → About.
 */
import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { useHeightGlide } from '@/hooks/useHeightGlide'
import { fetchReleaseNotes } from '@/lib/updater'
import { openExternalUrl } from '@/lib/open-external'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button, buttonVariants } from '@/components/ui/button'
import { MarkdownBlock } from '@/utils/markdown'
import { LoadError } from '@/components/ui/load-error'
import { NO_RELEASE_NOTES, releaseNotesFailed, releaseNotesOf, releaseNotesStep } from './release-notes-state'

interface ReleaseNotes {
  version: string
  /** Shown until the GitHub release body loads, or if it fails. */
  fallbackNotes?: string | null
}

export function ReleaseNotesButton({ className, ...notes }: ReleaseNotes & {
  /** Trigger overrides (margin, size). */
  className?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button type="button" variant="link" size="inline" className={className} onClick={() => setOpen(true)}>
        See release notes
      </Button>
      {open && <ReleaseNotesDialog {...notes} onClose={() => setOpen(false)} />}
    </>
  )
}

/** Open while it is mounted; asks GitHub for the notes as it opens. */
export function ReleaseNotesDialog({ version, fallbackNotes, onClose }: ReleaseNotes & { onClose: () => void }) {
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
      <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
        <DialogContent
          showCloseButton={false}
          aria-label="Release notes"
          // Above the floating notices (z-60).
          size="lg"
          padding="none"
          className="z-60 overflow-hidden"
        >
          <DialogHeader className="flex-row items-center justify-between gap-3 border-b border-(--color-border) px-4 py-3">
            <DialogTitle>Release notes</DialogTitle>
            <div className="flex items-center gap-2">
              {notes?.url ? (
                <a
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
              <Button type="button" variant="quiet" size="xs" onClick={onClose}>
                Close
              </Button>
            </div>
          </DialogHeader>
          {/* The notes load after the dialog opens: the body glides to their
              height (useHeightGlide) rather than the centred dialog jumping. */}
          <div ref={bodyClipRef} className="overflow-hidden">
            <div ref={bodyRef} className="max-h-[24rem] scroll-y overscroll-contain touch-pan-y px-4 py-3 text-(--color-text)">
              {failed && <LoadError message="Couldn't load the release notes from GitHub." onRetry={() => { void loadNotes() }} className="mb-3" />}
              <MarkdownBlock content={notes?.body ?? fallbackNotes ?? (failed ? '' : 'Loading release notes…')} />
            </div>
          </div>
        </DialogContent>
      </Dialog>
  )
}
