/**
 * Phone-width layout contracts from the 320/375px audit. happy-dom has no
 * layout, so these guard the class strings that keep names, paths and
 * toolbars readable on a narrow screen.
 */
import { describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const src = (rel: string) => readFileSync(fileURLToPath(new URL(`../../components/${rel}`, import.meta.url)), 'utf8')
/** The sidebar and every module of its folder, as one text. */
const sidebarSrc = () => [
  src('Sidebar.tsx'),
  ...readdirSync(fileURLToPath(new URL('../../components/Sidebar', import.meta.url)))
    .filter((file) => file.endsWith('.tsx'))
    .map((file) => src(`Sidebar/${file}`)),
].join('\n')

describe('phone layout contracts', () => {
  it('hides the command palette key hints below md', () => {
    expect(src('CommandPalette.tsx')).toMatch(/data-palette-hints="" className="hidden [^"]*md:flex"/)
  })

  // Phone fields are 14–17px with Text size (the phone scale), under the 16px
  // at which iOS stops zooming a focused field. The apps' maximum-scale=1 keeps
  // the page still; a phone browser, which may zoom (WCAG 1.4.4), sets its
  // fields to 16px instead.
  it('keeps iOS from zooming the page when a field takes focus, while a browser can still pinch', () => {
    const html = readFileSync(fileURLToPath(new URL('../../../index.html', import.meta.url)), 'utf8')
    expect(html).toMatch(/<meta name="viewport" content="[^"]*"/)
    expect(html).not.toMatch(/maximum-scale|user-scalable/)
    expect(readFileSync(fileURLToPath(new URL('../../lib/mobile-app.ts', import.meta.url)), 'utf8')).toContain('maximum-scale=1.0')
    const css = readFileSync(fileURLToPath(new URL('../../index.css', import.meta.url)), 'utf8')
    expect(css).toMatch(/@supports \(-webkit-touch-callout: none\)[\s\S]*html:not\(\[data-mobile-app\]\)[\s\S]*font-size: 16px/)
  })

  it('puts first-run provider picks in one column under 360px', () => {
    expect(src('NewSession/ModelSetupCard.tsx')).toContain('grid grid-cols-1 gap-1.5 min-[360px]:grid-cols-2')
  })

  it('wraps telemetry span values on phones and truncates them only from md', () => {
    expect(src('Telemetry/SpanDetailPanel.tsx')).toMatch(/<dd className="[^"]*\[overflow-wrap:anywhere\][^"]*md:truncate"/)
  })

  it('keeps long paths and workspace names inside their cards', () => {
    expect(src('AgentChatView/MissingFolderBanner.tsx')).toContain('<span className="font-mono [overflow-wrap:anywhere]">{workspace}</span>')
    expect(src('AgentView/UserBubble.tsx')).toMatch(/className="min-w-0 max-w-\[60%\] shrink-0 truncate font-mono[^"]*">\{source\.workspaceName\}/)
  })

  // The session and workspace long-press menus are bottom sheets, which
  // have no close button for a long title to run under; the title wraps.
  it('lets phone action-sheet titles wrap instead of running under a close button', () => {
    const sidebar = sidebarSrc()
    expect(sidebar).not.toContain('<DialogHeader className="pr-8">')
    // Every sidebar sheet is the shared ActionSheet, whose title (the sheet's own) wraps.
    expect(sidebar).not.toContain('<BottomSheet')
    expect(src('ui/action-sheet.tsx')).toContain('title={title}')
    expect(src('ui/bottom-sheet.tsx')).toMatch(/data-sheet-title=""[^>]*\[overflow-wrap:anywhere\]/)
  })
})
