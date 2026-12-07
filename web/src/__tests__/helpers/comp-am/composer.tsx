/**
 * Renders `InputComposer` the way most composer tests start: a user-event
 * session, the composer with `onSubmit` doing nothing unless a test passes
 * one, and its textarea. Import it only from a test file that imports
 * `InputComposer` statically (a file that mocks a module before a dynamic
 * import would load the composer too early through this helper).
 */
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { InputComposer, type InputComposerProps } from '@/components/InputComposer'

export function renderComposer(props: Partial<InputComposerProps> = {}) {
  const user = userEvent.setup()
  const view = render(<InputComposer onSubmit={() => {}} {...props} />)
  const textarea = screen.getByLabelText('Message input') as HTMLTextAreaElement
  return { ...view, user, textarea }
}
