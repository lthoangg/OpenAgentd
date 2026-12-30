/** "See release notes" (Settings → About): opens them as a card (``ReleaseNotesCard``). */
import { Button } from '@/components/ui/button'
import { useTaskCardStore, type ReleaseNotesRequest } from '@/stores/useTaskCardStore'

export function ReleaseNotesButton({ className, ...notes }: ReleaseNotesRequest & {
  /** Trigger overrides (margin, size). */
  className?: string
}) {
  return (
    <Button type="button" variant="link" size="inline" className={className} onClick={() => useTaskCardStore.getState().showNotes(notes)}>
      See release notes
    </Button>
  )
}
