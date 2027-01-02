/**
 * A rendered Markdown file the user comments on, as on a plan: select words,
 * write, and **Send to agent** hands every comment to the message box. The
 * comments keep to the file (``file-comments``) through a closed tab or a
 * restart. One whose words are gone from the file stays in the list, without
 * its mark.
 */
import { useImperativeHandle, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Button } from '@/components/ui/button'
import { useReducedMotion } from '@/hooks/useReducedMotion'
import { useScrollMemory } from '@/hooks/useScrollMemory'
import type { DesignFeedback } from '@/lib/design-feedback'
import { CommentTool, PhoneFileTools } from '../WorkspacePanel/CommentTool'
import { PassageDock, PassageOverlay, passageDockOpen } from './PassageComments'
import { CommentList, showPassage } from './PlanComments'
import { COMMENT_HINT } from './plan-comments'
import { fileCommentsKey, fileFeedback } from './file-comments'
import { usePassageComments } from './usePassageComments'

/** What the file's bar does to its document. */
export interface DocumentCommenting {
  /** Comment on the selected words, or say how to. */
  comment: () => void
}

export function CommentableDocument({ workspace, path, scrollKey, onSend, onCommented, commenting, children }: {
  workspace: string
  path: string
  scrollKey: string
  /** Hands the comments to the message box; omitted, there is no commenting. */
  onSend?: (feedback: DesignFeedback) => void
  /** A comment was added. */
  onCommented?: () => void
  commenting?: RefObject<DocumentCommenting | null>
  children: ReactNode
}) {
  const reducedMotion = useReducedMotion() ?? false
  const bodyRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const rememberScroll = useScrollMemory(scrollKey, scrollRef)
  const passages = usePassageComments({ draftKey: onSend ? fileCommentsKey(workspace, path) : null, bodyRef, scrollRef })
  const { mobile, pending, selection, held } = passages
  const { comments } = passages.draft
  // Comment was pressed with nothing selected: say what to do next.
  const [asked, setAsked] = useState(false)

  const comment = () => {
    const words = selection ?? held
    if (words) passages.start(words)
    else setAsked((value) => !value)
  }
  useImperativeHandle(commenting, () => ({ comment }))

  const add = () => {
    passages.add()
    setAsked(false)
    onCommented?.()
  }
  const unsent = [...comments, ...pending]
  const send = () => {
    passages.settle({ comments: [], overall: '' })
    setAsked(false)
    onSend?.(fileFeedback(path, unsent))
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        ref={rememberScroll}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain touch-pan-y px-4 py-3"
        data-scroll-capture="true"
        tabIndex={-1}
      >
        {/* `oa-reading` (index.css): the Plan tab's column, max-w-reading, which
            prose keeps in a maximized dock, so it never spans the dock. */}
        <div ref={bodyRef} className="oa-reading relative mx-auto max-w-reading">
          {children}
          {onSend && <PassageOverlay comments={passages} onAdd={add} />}
        </div>
      </div>
      {onSend && (passageDockOpen(passages) ? <PassageDock comments={passages} onAdd={add} /> : (
        <>
          {(unsent.length > 0 || asked) && (
            <section aria-label="Comments" className="shrink-0 border-t border-(--color-border-subtle) bg-(--bg-page) px-4 py-2 phone:px-2">
              <div className="oa-review-column space-y-2">
                {comments.length > 0 && (
                  <CommentList
                    of="file"
                    comments={comments}
                    onShow={(item) => showPassage(bodyRef.current, scrollRef.current, item.quote, reducedMotion)}
                    onRemove={(item) => passages.remove(item.id)}
                  />
                )}
                <div className="flex items-center gap-2">
                  <p role="status" className="min-w-0 flex-1 text-meta text-(--color-text-muted)">{COMMENT_HINT}</p>
                  {unsent.length > 0 ? (
                    <Button type="button" variant="primary" size="xs" className="pointer-coarse:h-9" onClick={send}>
                      Send to agent ({unsent.length})
                    </Button>
                  ) : (
                    <Button type="button" variant="secondary" size="xs" className="pointer-coarse:h-9" onClick={() => setAsked(false)}>
                      Done
                    </Button>
                  )}
                </div>
              </div>
            </section>
          )}
          {mobile && unsent.length === 0 && !asked && (
            <PhoneFileTools>
              <CommentTool phone label="Comment on this file" active={false} onClick={comment} />
            </PhoneFileTools>
          )}
        </>
      ))}
    </div>
  )
}
