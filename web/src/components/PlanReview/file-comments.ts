/**
 * Comments on the words of a workspace file (a rendered Markdown file). They
 * wait in a draft of their own, as a plan's do, and go to the agent as the
 * comments on a page do (``design-feedback``): numbered, with the file, so
 * it attaches to the message, and the words each is on.
 */
import { type DesignFeedback, PASSAGE_ELEMENT } from '@/lib/design-feedback'
import { quoteExcerpt, readPlanReviewDraft, writePlanReviewDraft } from './plan-comments'

/** The draft that holds the comments on ``path``. */
export const fileCommentsKey = (workspace: string, path: string) => `file:${workspace}:${path}`

export function fileFeedback(path: string, comments: readonly { quote: string; text: string }[]): DesignFeedback {
  return {
    where: `@${path}`,
    device: '',
    items: comments.map(({ quote, text }, index) => ({
      n: index + 1, element: PASSAGE_ELEMENT, text: quoteExcerpt(quote), selector: '', source: null, html: '', styles: '', page: null, comment: text,
    })),
  }
}

/** Comments taken back out of the message box return to their file's draft; false for a page's. */
export function returnFileComments(workspace: string, feedback: DesignFeedback): boolean {
  if (!feedback.where.startsWith('@') || !feedback.items.every((item) => item.element === PASSAGE_ELEMENT)) return false
  const key = fileCommentsKey(workspace, feedback.where.slice(1))
  const draft = readPlanReviewDraft(key)
  const stamp = Date.now().toString(36)
  const back = feedback.items.map((item, index) => ({
    id: `returned-${stamp}-${index}`,
    // A long passage came back cut: its start still finds it.
    quote: item.text.replace(/…$/, ''),
    text: item.comment,
  }))
  writePlanReviewDraft(key, { ...draft, comments: [...draft.comments, ...back] })
  return true
}
