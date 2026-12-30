/**
 * Retry: rewind the latest prompt and send it again, unchanged.
 *
 * Resends with the session's *current* model settings, so switching models
 * and retrying is how to compare answers. The rewound answer is replaced,
 * as with /undo followed by a send.
 */
import { promptDraft } from '@/stores/useAgentStore/prompt-draft'
import { useAgentStore } from '@/stores/useAgentStore'
import { isTypedPromptBlock } from '@/stores/useAgentStore/helpers'
import { isTargetOpen, sendTarget } from '@/stores/useAgentStore/send-target'
import { attachmentToFile } from './helpers'
import { holdForComposer, sendFromComposer } from './heldMessages'

export async function retryLatestPrompt(workspace: string): Promise<boolean> {
  const store = useAgentStore.getState()
  const target = sendTarget(store)
  const lead = store.leadName ? store.agentStreams[store.leadName] : undefined
  // A goal's own turns are hidden reminders, not something the user wrote:
  // retry the prompt before them (rewinding them too).
  const latest = lead ? [...lead.blocks].reverse().find(isTypedPromptBlock) : undefined
  if (!latest) return false

  const prompt = await store.revertToMessage(latest.id, { restoreDraft: false })
  if (!prompt) return false

  const draft = promptDraft(prompt) ?? { content: '', attachments: [] }
  const files = (await Promise.all(draft.attachments.map(attachmentToFile))).filter((file): file is File => file !== null)
  if (await sendFromComposer(workspace, prompt.content, files, draft.mentions, false, target)) return true
  // The prompt is already rewound; a failed resend must not lose it.
  const current = useAgentStore.getState()
  if (target.sessionId && !isTargetOpen(current, target)) {
    holdForComposer(target.sessionId, [{ content: draft.content, files, mentions: draft.mentions }])
  } else current.setPendingDraft(draft)
  return false
}
