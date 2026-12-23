/**
 * Settings → Chats → Questions: what the agent does when an ``ask_human``
 * question gets no reply in time. The question expires before the provider's
 * prompt cache does (about 5 minutes), so the agent's next step reuses it:
 * either it finishes the work that does not need the answer and asks again
 * in its reply, or it goes on with the options it recommended.
 */
import { useQuestionSettingsQuery, useUpdateQuestionSettingsMutation } from '@/queries/useQuestionSettingsQuery'
import { SegmentedControl } from '@/components/ui/segmented-control'
import type { SettingsPart } from '@/components/settings/SettingsPartsPage'
import { PanelRow } from '@/components/ui/panel-row'
import { PanelSection } from '@/components/ui/panel-section'
import { useSettingsDraft } from '@/components/settings/useSettingsDraft'
import type { NoReplyAction } from '@/api/client'

type QuestionForm = { on_no_reply: NoReplyAction }

/** Shown only until the settings load. */
const QUESTIONS_DEFAULT: QuestionForm = { on_no_reply: 'stop' }

const NO_REPLY_OPTIONS: readonly { value: NoReplyAction; label: string }[] = [
  { value: 'stop', label: 'Stop where it blocks' },
  { value: 'recommend', label: 'Use its recommendation' },
]

const NO_REPLY_DESCRIPTION: Record<NoReplyAction, string> = {
  stop: 'The agent finishes what does not need your answer, then asks again in its reply.',
  recommend: 'The agent goes on with the option it recommended and lists what it assumed. It still waits for your yes before anything destructive or public.',
}

function hydrateQuestions(data: QuestionForm): QuestionForm {
  return { on_no_reply: data.on_no_reply === 'recommend' ? 'recommend' : 'stop' }
}

export function useQuestionsPart(): SettingsPart {
  const questionsQ = useQuestionSettingsQuery()
  const updateQuestions = useUpdateQuestionSettingsMutation()

  const draft = useSettingsDraft<QuestionForm>({
    data: questionsQ.data,
    initial: QUESTIONS_DEFAULT,
    normalize: (form) => form,
    hydrate: hydrateQuestions,
    onSave: (value) => updateQuestions.mutateAsync(value),
    successTitle: 'Question settings saved',
  })
  const minutes = Math.round((questionsQ.data?.reply_window_seconds ?? 240) / 60)

  return {
    draft,
    title: 'Questions',
    loading: questionsQ.isLoading,
    error: questionsQ.error,
    body: (
      <PanelSection key="questions" title="Questions" flush>
        <PanelRow
          label="When a question gets no reply"
          description={`After ${minutes} minutes. ${NO_REPLY_DESCRIPTION[draft.value.on_no_reply]}`}
        >
          <SegmentedControl
            label="When a question gets no reply"
            value={draft.value.on_no_reply}
            onChange={(next) => draft.patch({ on_no_reply: next })}
            options={NO_REPLY_OPTIONS.map(({ value, label }) => ({ value, label }))}
          />
        </PanelRow>
      </PanelSection>
    ),
  }
}
