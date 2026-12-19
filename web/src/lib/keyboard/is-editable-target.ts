/**
 * Shared "is this keydown target something the user is typing into"
 * check. Used to gate window-level keyboard handlers (global Backspace
 * guard, type-to-focus-chat-input) so they don't interfere with normal
 * editing inside inputs, textareas, contenteditable areas, or scoped
 * scroll/selection containers (e.g. text preview pane, code viewer —
 * see ``data-scroll-capture``).
 *
 * Vim mode passes ``scrollCapture = false``: while the mode owns bare keys,
 * a file or diff viewer is not a text field, so the key gate (and its
 * motion keys) handle keys there instead of leaving them as typing.
 */
export function isEditableTarget(target: EventTarget | null, scrollCapture = true): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  if (scrollCapture && target.closest('[data-scroll-capture]')) return true
  return target.closest('input, textarea, select, [contenteditable="true"]') !== null
}
