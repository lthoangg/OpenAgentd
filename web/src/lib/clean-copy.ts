/**
 * What a selection of written text puts on the clipboard: its structure
 * (headings, lists, tables, code, links) and nothing of the app. Left to
 * themselves, browsers write every computed colour and font beside the text,
 * so a pasted reply arrived with the page's background, and the code block's
 * language and Copy icon with it. The plain text stays the browser's own.
 */

/** Rendered Markdown, wherever it is shown. */
const PROSE = '.oa-prose'
/** The app's own marks inside it: controls, and what a control captions. */
const SKIP = 'button, svg, style, script, .katex-html, [data-copy-skip]'
const KEPT_ATTRIBUTES = new Set(['href', 'src', 'alt', 'colspan', 'rowspan', 'start', 'type', 'checked'])
const INLINE = new Set(['STRONG', 'B', 'EM', 'I', 'DEL', 'S', 'A', 'CODE'])

/** `fragment` inside the elements it was cut out of that it would mean less without. */
function withContext(fragment: Node, from: Node): Node {
  let content = fragment
  const wrap = (element: Element) => {
    const copy = element.cloneNode(false)
    copy.appendChild(content)
    content = copy
  }
  const holds = (selector: string) => Array.from(fragment.childNodes).some((node) => node instanceof Element && node.matches(selector))
  let [items, cells, rows] = [holds('li'), holds('td, th'), holds('tr, thead, tbody')]
  const multiline = (fragment.textContent ?? '').includes('\n')
  for (let el = from instanceof Element ? from : from.parentElement; el && !el.matches(PROSE); el = el.parentElement) {
    if (el.tagName === 'CODE' && el.closest('pre')) {
      if (multiline) wrap(el)
    } else if (INLINE.has(el.tagName) || (el.tagName === 'PRE' && multiline)) wrap(el)
    else if (items && el.matches('ul, ol')) { wrap(el); items = false }
    else if (cells && el.tagName === 'TR') { wrap(el); cells = false; rows = true }
    else if (rows && el.tagName === 'TABLE') { wrap(el); rows = false }
  }
  return content
}

/** The selection's HTML with structure only. */
export function cleanHtml(range: Range): string {
  const box = document.createElement('div')
  box.appendChild(withContext(range.cloneContents(), range.commonAncestorContainer))
  for (const el of box.querySelectorAll(SKIP)) el.remove()
  for (const image of box.querySelectorAll('img')) {
    // An image the app serves opens nowhere else.
    if (!/^(https|data):/.test(image.getAttribute('src') ?? '')) image.replaceWith(image.alt)
  }
  for (const el of box.querySelectorAll('*')) {
    if (el.tagName === 'SPAN') el.replaceWith(...el.childNodes)
    else for (const { name } of Array.from(el.attributes)) if (!KEPT_ATTRIBUTES.has(name)) el.removeAttribute(name)
  }
  return box.innerHTML
}

function onCopy(event: ClipboardEvent) {
  if (event.defaultPrevented || !event.clipboardData) return
  const selection = document.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return
  // A text field copies its own text, whatever else is selected.
  if (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable="true"]')) return
  const range = selection.getRangeAt(0)
  const common = range.commonAncestorContainer
  const around = common instanceof Element ? common : common.parentElement
  if (!around?.closest(PROSE) && !Array.from(around?.querySelectorAll(PROSE) ?? []).some((el) => range.intersectsNode(el))) return
  event.clipboardData.setData('text/html', cleanHtml(range))
  event.clipboardData.setData('text/plain', selection.toString())
  event.preventDefault()
}

/** For the app's whole life. */
export function installCleanCopy(): void {
  document.addEventListener('copy', onCopy)
}
