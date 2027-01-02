/** What ``usePassageComments`` shows: over the document on a desktop, under it on a phone. */
import { Button } from '@/components/ui/button'
import { CommentButton, CommentComposer } from './PlanComments'
import type { PassageComments } from './usePassageComments'

/** A phone's band for the comment being written and the selection's Comment, as the chat composer's: the page under a framed box. */
const DOCK_BAND = 'shrink-0 bg-(--bg-page) px-2 pt-2 pb-safe'

/** Desktop, inside the document: Comment at the selection's end, or the box under the passage. */
export function PassageOverlay({ comments, onAdd = comments.add }: { comments: PassageComments; onAdd?: () => void }) {
  const { composer, selection, mobile } = comments
  if (mobile) return null
  if (!composer) return selection && <CommentButton selection={selection} onComment={() => comments.start()} />
  return (
    <CommentComposer
      anchor={composer.anchor}
      quote={composer.quote}
      text={composer.text}
      onChange={comments.write}
      onAdd={onAdd}
      onCancel={comments.cancel}
      scrollRef={comments.scrollRef}
    />
  )
}

/** Whether a phone's ``PassageDock`` has something to show, in place of the document's own footer. */
export const passageDockOpen = ({ mobile, composer, held }: PassageComments) => mobile && (composer !== null || held !== null)

/**
 * A phone, under the document: the comment being written, on the keyboard, or
 * Comment for the selected words, clear of the selection handles and the
 * system menu iOS draws over the text.
 */
export function PassageDock({ comments, onAdd = comments.add }: { comments: PassageComments; onAdd?: () => void }) {
  const { composer, held } = comments
  if (!passageDockOpen(comments)) return null
  return (
    <div className={DOCK_BAND}>
      {composer ? (
        <CommentComposer
          docked
          anchor={null}
          quote={composer.quote}
          text={composer.text}
          onChange={comments.write}
          onAdd={onAdd}
          onCancel={comments.cancel}
          scrollRef={comments.scrollRef}
          textareaRef={comments.inputRef}
        />
      ) : (
        <div className="flex w-full items-center gap-2">
          <Button type="button" variant="quiet" onClick={comments.dropSelection}>
            Clear
          </Button>
          <Button
            type="button"
            variant="primary"
            className="flex-1 gap-2"
            onPointerDown={(event) => {
              event.preventDefault()
              comments.press(true)
            }}
            onPointerCancel={() => comments.press(false)}
            onClick={() => {
              comments.press(false)
              comments.start(held)
            }}
            aria-label="Comment on selection"
          >
            Comment on selection
          </Button>
        </div>
      )}
    </div>
  )
}
