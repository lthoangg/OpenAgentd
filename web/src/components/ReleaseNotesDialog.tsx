/**
 * "See release notes" link plus the dialog it opens (focus trap, Escape,
 * focus return), for Settings → About: its header and its Updates section.
 */
import { useReducer, useRef, useState } from 'react'
import { useHeightGlide } from '@/hooks/useHeightGlide'
import { fetchReleaseNotes } from '@/lib/updater'
import { openExternalUrl } from '@/lib/open-external'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button, buttonVariants } from '@/components/ui/button'
import { MarkdownBlock } from '@/utils/markdown'
import { cn } from '@/lib/utils'
import { LoadError } from '@/components/ui/load-error'
import { NO_RELEASE_NOTES, releaseNotesFailed, releaseNotesOf, releaseNotesStep } from './release-notes-state'

interface ReleaseNotesButtonProps {
  version: string
  /** Shown until the GitHub release body loads, or if it fails. */
  fallbackNotes?: string | null
  /** Trigger overrides (margin, size). */
  className?: string
}

export function ReleaseNotesButton({ version, fallbackNotes, className }: ReleaseNotesButtonProps) {
  const [open, setOpen] = useState(false)
  const [releaseNotes, send] = useReducer(releaseNotesStep, NO_RELEASE_NOTES)
  const notes = releaseNotesOf(releaseNotes)
  const failed = releaseNotesFailed(releaseNotes)
  const bodyClipRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  useHeightGlide(bodyClipRef, bodyRef, open)

  async function loadNotes() {
    // The answer carries the request it was asked with: a late one is dropped.
    const n = releaseNotes.n + 1
    send({ type: 'load' })
    try {
      send({ type: 'loaded', n, notes: await fetchReleaseNotes(version) })
    } catch {
      send({ type: 'failed', n })
    }
  }

  function openNotes() {
    setOpen(true)
    void loadNotes()
  }

  return (
    <>
      <Button
        type="button"
        variant="link"
        size="sm"
        className={cn('h-auto px-0 pointer-coarse:min-h-9 phone:min-h-(--phone-control)', className)}
        onClick={openNotes}
      >
        See release notes
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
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
              <Button type="button" variant="quiet" size="xs" onClick={() => setOpen(false)}>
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
    </>
  )
}
