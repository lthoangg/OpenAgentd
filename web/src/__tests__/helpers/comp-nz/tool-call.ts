/** Shared lookups and stubs for the ToolCall tests. */
import { expect } from 'bun:test'

/**
 * The tool row whose `data-tool-label` is exactly `label` (`<tool name>: <target>`,
 * or the name alone). A linear scan: Happy DOM rejects some CSS.escape output
 * (escaped spaces and quotes), so no attribute selector.
 */
export function getHeader(label: string): HTMLElement {
  for (const node of Array.from(document.querySelectorAll('[data-tool-label]'))) {
    if (node instanceof HTMLElement && node.getAttribute('data-tool-label') === label) return node
  }
  throw new Error(`Header with data-tool-label="${label}" not found`)
}

/** The row shows the argument, with no italic markup. */
export function expectPlainArg(header: HTMLElement, arg: string) {
  expect(header.querySelector('em')).toBeNull()
  expect(header.textContent).toContain(arg)
}

/** Happy DOM has no clipboard: give `navigator` one. */
export function stubClipboard(writeText: (text: string) => Promise<void> = () => Promise.resolve()) {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true, writable: true })
}
