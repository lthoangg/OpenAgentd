/**
 * DiffPreview — git-diff text rendering fidelity.
 *
 * Regression tests for the "syntax error in the diff text" bug: content
 * lines whose own text starts with `--` or `++` (YAML/Markdown `---`
 * frontmatter, C-style `counter--;` / `counter++;`) produce diff lines
 * starting with `---` / `+++`, which the old parser misclassified as
 * file-header metadata. Those lines vanished from the rendered diff and
 * every following line number drifted, so the text shown on the panel
 * no longer matched the real file. Context lines also kept their leading
 * marker space, mis-indenting them by one column relative to add/del
 * lines.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render } from '@testing-library/react'

const Icon = () => null
// Named, not a Proxy: DiffPreview is imported after this mock, and Bun reads
// named imports off the mocked module's keys.
mock.module('lucide-react', () => ({
  MoreHorizontal: Icon, SlidersHorizontal: Icon, Check: Icon, ChevronDown: Icon, ChevronLeft: Icon, ChevronRight: Icon, ChevronUp: Icon,
  Copy: Icon, Download: Icon, ExternalLink: Icon, WrapText: Icon, File: Icon, FileHeadphone: Icon, FileText: Icon,
  Folder: Icon, FolderOpen: Icon, GitCompare: Icon, Loader2: Icon, Plus: Icon,
  Pencil: Icon, RefreshCw: Icon, RotateCcw: Icon, Search: Icon,
  TerminalSquare: Icon, Eraser: Icon, Undo2: Icon, X: Icon,
  AlertCircle: Icon, FileVideo: Icon, ImageOff: Icon, Maximize2: Icon, Columns2: Icon, Rows2: Icon,
}))
mock.module('@/hooks/useReducedMotion', () => ({ useReducedMotion: () => false }))
mock.module('framer-motion', () => ({
  motion: {
    aside: ({ children, className }: { children: React.ReactNode; className?: string }) => (
      <aside className={className}>{children}</aside>
    ),
  },
}))

afterEach(cleanup)

/** Rows rendered with a line-number gutter, as [lineNo, text] pairs. */
function contentRows(container: HTMLElement): Array<[string, string]> {
  return Array.from(container.querySelectorAll('pre')).map((pre) => {
    const row = pre.closest('div.flex') as HTMLElement
    const lineNo = row.querySelector('[data-find-skip] span')?.textContent ?? ''
    return [lineNo, pre.textContent ?? '']
  })
}

async function renderDiff(diff: string) {
  const { DiffPreview } = await import('@/components/viewers/DiffPreview')
  return render(<DiffPreview diff={diff} />)
}

describe('DiffPreview content parsing', () => {
  it('draws a window of a long diff, numbered from its start, without per-row sticky gutters', async () => {
    // Rows wrap, so nothing scrolls sideways; a sticky gutter on every row
    // only made scrolling ~6x costlier in Chrome.
    const lines = Array.from({ length: 450 }, (_, i) => `+line ${i}`)
    const { container } = await renderDiff(['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -0,0 +1,450 @@', ...lines].join('\n'))
    expect(container.querySelector('[data-line-window]')?.getAttribute('data-line-window')).toBe('windowed')
    expect(container.querySelectorAll('pre').length).toBe(60)
    expect(container.querySelector('.sticky')).toBeNull()
    expect(contentRows(container)[0]).toEqual(['1', 'line 0'])
  })

  it('reserves an unwrapped diff its longest line, so its width does not change while scrolling', async () => {
    const lines = Array.from({ length: 450 }, (_, i) => `+${i === 400 ? 'x'.repeat(300) : `line ${i}`}`)
    const { DiffPreview } = await import('@/components/viewers/DiffPreview')
    const { container } = render(<DiffPreview diff={['@@ -0,0 +1,450 @@', ...lines].join('\n')} wrap={false} />)
    expect(container.querySelector<HTMLElement>('[data-line-window]')!.style.minWidth).toBe('calc(300ch + 1.25rem + max(2.25rem, calc(3ch + 0.5rem)))')
    // Its sideways scroller must not pass for the vertical one.
    expect(container.querySelector('[data-diff-wrap="off"]')!.className).toContain('overflow-y-hidden')
  })

  it('renders removed/added lines whose content starts with -- or ++', async () => {
    // Old file: ---, title: hello, ---, body, counter--;  (5 lines)
    // New file: title: hello, body2, counter++;           (3 lines)
    const diff = [
      'diff --git a/doc.md b/doc.md',
      'index 26807bb..ad621fb 100644',
      '--- a/doc.md',
      '+++ b/doc.md',
      '@@ -1,5 +1,3 @@',
      '----',
      ' title: hello',
      '----',
      '-body',
      '-counter--;',
      '+body2',
      '+counter++;',
    ].join('\n')

    const { container } = await renderDiff(diff)

    expect(contentRows(container)).toEqual([
      ['1', '---'],           // deleted frontmatter open — was dropped as "meta"
      ['1', 'title: hello'],  // context — leading marker space stripped
      ['3', '---'],           // deleted frontmatter close — was dropped as "meta"
      ['4', 'body'],          // old-file numbering must not drift after the --- lines
      ['5', 'counter--;'],
      ['2', 'body2'],
      ['3', 'counter++;'],
    ])
  })

  it('still hides the real file-header metadata lines', async () => {
    const diff = [
      'diff --git a/a.txt b/a.txt',
      'index 1111111..2222222 100644',
      '--- a/a.txt',
      '+++ b/a.txt',
      '@@ -1 +1 @@',
      '-old',
      '+new',
      '\\ No newline at end of file',
    ].join('\n')

    const { container } = await renderDiff(diff)

    expect(contentRows(container)).toEqual([
      ['1', 'old'],
      ['1', 'new'],
    ])
    expect(container.textContent).not.toContain('a/a.txt')
    expect(container.textContent).not.toContain('No newline')
  })

  it('shows non-hunk header notes (binary files) without a line number', async () => {
    const diff = [
      'diff --git a/logo.png b/logo.png',
      'index 1111111..2222222 100644',
      'Binary files a/logo.png and b/logo.png differ',
    ].join('\n')

    const { container } = await renderDiff(diff)

    expect(contentRows(container)).toEqual([])
    expect(container.textContent).toContain('Binary files a/logo.png and b/logo.png differ')
  })

  it('lets a long note wrap instead of widening the diff', async () => {
    const note = `Binary or large file not shown: ${'deep/'.repeat(60)}asset.bin`
    const { container } = await renderDiff(['diff --git a/x b/x', note].join('\n'))
    const span = Array.from(container.querySelectorAll('span')).find((el) => el.textContent === note)
    expect(span?.className).toContain('min-w-0')
    expect(span?.className).toContain('[overflow-wrap:anywhere]')
  })

  it('omits the hunk separator when there are no skipped lines to report', async () => {
    // First (and only) hunk starts at line 1, so there is nothing "unchanged"
    // to report above it. Rendering an empty separator here used to leave a
    // blank bordered strip between the file header and the first diff line.
    const diff = [
      'diff --git a/a.txt b/a.txt',
      'index 1111111..2222222 100644',
      '--- a/a.txt',
      '+++ b/a.txt',
      '@@ -1 +1 @@',
      '-old',
      '+new',
    ].join('\n')

    const { container } = await renderDiff(diff)

    expect(container.textContent).not.toContain('unchanged')
  })

  it('still shows the hunk separator when lines were actually skipped', async () => {
    const diff = [
      'diff --git a/a.txt b/a.txt',
      'index 1111111..2222222 100644',
      '--- a/a.txt',
      '+++ b/a.txt',
      '@@ -10 +10 @@',
      '-old',
      '+new',
    ].join('\n')

    const { container } = await renderDiff(diff)

    expect(container.textContent).toContain('9 lines unchanged')
  })

  it('handles rename headers without leaking them as content', async () => {
    const diff = [
      'diff --git a/old.ts b/new.ts',
      'similarity index 95%',
      'rename from old.ts',
      'rename to new.ts',
      'index 1111111..2222222 100644',
      '--- a/old.ts',
      '+++ b/new.ts',
      '@@ -1,2 +1,2 @@',
      ' keep',
      '-removed',
      '+added',
    ].join('\n')

    const { container } = await renderDiff(diff)

    expect(contentRows(container)).toEqual([
      ['1', 'keep'],
      ['2', 'removed'],
      ['2', 'added'],
    ])
    expect(container.textContent).not.toContain('similarity index')
    expect(container.textContent).not.toContain('rename from')
  })
})
