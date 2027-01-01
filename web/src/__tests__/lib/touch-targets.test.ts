/**
 * DESIGN.md "Mobile Touch Parity Scaling": on coarse pointers, controls grow
 * toward one compact 36px target (40px in the Android app) while desktop
 * keeps its dense sizes. happy-dom does not
 * evaluate ``pointer: coarse``, so this guards the rules and class strings.
 */
import { describe, expect, it } from 'bun:test'
import { readSrc } from '@/__tests__/helpers/rest/css'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { DOCK_TAB_CLOSE_CLASS } from '@/components/WorkspacePanel/dock-tab-styles'
import { ROW_ACTION, rowChipClass } from '@/components/ui/list-row'
import { MENU_ITEM_CLASS } from '@/components/ui/menu/menu-styles'
import { segmentedItemClass, segmentedTrackClass } from '@/components/ui/segmented-control'

const css = readSrc('index.css')

describe('coarse-pointer touch targets', () => {
  it('sets the shared list row and the dock tab strip to 36px on touch, and tightens line height', () => {
    expect(css).toMatch(/@media \(pointer: coarse\)\s*\{\s*:root\s*\{\s*--spacing-list-row:\s*2\.25rem;\s*--leading-relaxed:\s*1\.5;\s*--spacing-tab-bar:\s*2\.8125rem;/)
    expect(css).toMatch(/@media \(pointer: coarse\)\s*\{[^}]*\}\s*\.oa-prose\s*\{\s*line-height:\s*1\.6;/)
  })

  it('grows dock row actions and the tab close control on touch', () => {
    expect(ROW_ACTION).toContain('pointer-coarse:size-9')
    expect(DOCK_TAB_CLOSE_CLASS).toContain('pointer-coarse:size-9')
  })

  it('shows every tab close at rest, 24px (the CloseButton primitive at icon-xs), never hidden or faded', () => {
    expect(DOCK_TAB_CLOSE_CLASS).not.toMatch(/(^|\s)(hidden|opacity-\d+|size-5)(\s|$)/)
    const button = readSrc('components/ui/button.tsx')
    expect(button).toMatch(/'icon-xs':\s*'size-6 /)
    const tab = readSrc('components/WorkspacePanel/DockTabCloseButton.tsx')
    expect(tab).toContain('size="icon-xs"')
  })

  it('sizes buttons 36px on touch, and 40px in the Android app', () => {
    expect(css).toMatch(/@media \(pointer: coarse\)\s*\{\s*\[data-slot="button"\]\s*\{\s*min-height:\s*36px;\s*min-width:\s*36px;\s*\}/)
    expect(css).toMatch(/html\[data-mobile-shell="android"\] \[data-slot="button"\]\s*\{\s*min-height:\s*40px;\s*min-width:\s*40px;\s*\}/)
  })

  it('gives inline prose links and small strip icons a 36px hit area without reflowing them', () => {
    expect(css).toMatch(/\.oa-prose a::before,\s*\[data-file-ref\]::before\s*\{\s*content:\s*"";\s*position:\s*absolute;\s*inset:\s*calc\(\(100% - 36px\) \/ 2\) 0;/)
    // Every Button and ``touch-hit`` control answers at 24px under a mouse and 36px on touch.
    expect(css).toMatch(/\.touch-hit::before,\s*\[data-slot="button"\]::before\s*\{\s*content:\s*"";\s*position:\s*absolute;\s*inset:\s*min\(0px, calc\(\(100% - 24px\) \/ 2\)\);/)
    expect(css).toMatch(/\.touch-hit::before,\s*\[data-slot="button"\]::before\s*\{\s*inset:\s*min\(0px, calc\(\(100% - 36px\) \/ 2\)\);/)
  })

  it('makes default tab triggers 36px on touch and keeps sm tabs inside the 32px toolbar', () => {
    const tabs = readSrc('components/ui/tabs.tsx')
    // No padding ring or border around the triggers, so the list is one trigger tall.
    expect(tabs).toMatch(/default: '[^']*pointer-coarse:data-\[orientation=horizontal\]:h-9'/)
    expect(tabs).toMatch(/sm: '[^']*pointer-coarse:data-\[orientation=horizontal\]:h-7[ ']/)
  })

  it('keeps sm segmented controls inside the 32px toolbar on touch', () => {
    // 28px, like sm tabs. Toolbar icon actions are the shared IconButton, which takes Button's touch floor.
    const track = segmentedTrackClass({ size: 'sm' })
    expect(track).toContain('pointer-coarse:h-7')
    expect(track).not.toContain('pointer-coarse:h-auto')
    const item = segmentedItemClass({ active: false, size: 'sm' })
    expect(item).not.toContain('pointer-coarse:min-h-9')
  })

  it('grows the small controls found in the phone audit to 36px on touch', () => {
    const src = (rel: string) => readFileSync(fileURLToPath(new URL(`../../components/${rel}`, import.meta.url)), 'utf8')
    const cases: Array<[string, RegExp]> = [
      // Telemetry/SessionHeader.tsx: Open chat is a Button, which carries the 36px floor.
      ['settings/WorkspaceGroupsSettings.tsx', /aria-label=\{`Remove \$\{repo\.name\} from[\s\S]{0,300}className="[^"]*pointer-coarse:size-9/],
      ['settings/pages/settings.models/CredentialList.tsx', /aria-label=\{`New name for[\s\S]{0,300}className="[^"]*pointer-coarse:h-9/],
      // Review panel views (audit R10-R12): scheduler ⋯, preview address, model list controls.
      // ROW_ACTION is 24px and pointer-coarse:size-9 (see list-row.ts).
      ['SchedulerPanel/TaskListItem.tsx', /className=\{ROW_ACTION\}\s*aria-haspopup="menu"\s*aria-label=\{`More actions for/],
      ['Preview/PreviewAddress.tsx', /aria-label="Preview address"[\s\S]{0,2000}pointer-coarse:h-9/],
      ['settings/pages/settings.models/ModelsPanel.tsx', /aria-pressed=\{selected\}[\s\S]{0,500}pointer-coarse:h-9/],
      // CopyButton's row size is 24px and pointer-coarse:size-9 (COPY_BUTTON_CLASS).
      ['settings/pages/settings.models/ModelsPanel.tsx', /<CopyButton label=\{`Copy \$\{qualifiedId\}`\}/],
    ]
    for (const [file, pattern] of cases) expect([file, pattern.test(src(file))]).toEqual([file, true])
  })

  it('hangs the notice column from the top right, under the app header', () => {
    expect(css).toMatch(/\.mobile-safe-floating\s*\{\s*top:\s*calc\(var\(--oa-safe-top\) \+ var\(--spacing-app-header\) \+ 0\.5rem\);/)
    // The composer and its run deck own the bottom: no rule anchors a notice there any more.
    const rule = /\.mobile-safe-floating\s*\{[^}]*\}/.exec(css)?.[0] ?? ''
    expect(rule).not.toMatch(/bottom\s*:/)
  })

  it('keeps every touch control at 36px, Send included, for a mini screen', () => {
    const root = fileURLToPath(new URL('../../components', import.meta.url))
    // 36px for every control on touch. Send was 44px on phones, which stood
    // taller than the Steer / Queue halves it splits into and the mode toggle.
    const offenders: string[] = []
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f))
    for (const file of files) {
      const text = readFileSync(`${root}/${file}`, 'utf8')
      if (/pointer-coarse:[\w:\-[\]=]*(?:min-h|min-w|size|h|w)-11\b/.test(text)) offenders.push(file)
    }
    expect(offenders).toEqual([])
  })

  it('sizes Send to 36px on touch, a phone included, as the split Steer half beside its chevron', () => {
    // The composer folder as one text: the class strings live in whichever of its modules draws Send.
    const dir = fileURLToPath(new URL('../../components/InputComposer/', import.meta.url))
    const composer = readdirSync(dir).filter((f) => /\.tsx?$/.test(f)).map((f) => readFileSync(`${dir}${f}`, 'utf8')).join('\n')
    expect(composer).toMatch(/sendSlotClass =\s*'[^']*pointer-coarse:size-9'/)
    expect(composer).toMatch(/DELIVERY_TRIGGER_CLASS =[\s\S]*?pointer-coarse:h-9 \[/)
    expect(composer).not.toMatch(/phone:(size|h)-11/)
  })
})

/**
 * The app's own size rule (DESIGN.md → Phone scale): a phone's rows and
 * controls read ``--phone-row`` (44px) and ``--phone-control`` (40px), 4px more in the Android app, a
 * tablet's are 36px, and a mouse's row actions 24px. These controls measured
 * under it; each now takes its height from the token, not a fixed number.
 */
describe('controls that measured under the size rule', () => {
  const src = (rel: string) => readFileSync(fileURLToPath(new URL(`../../components/${rel}`, import.meta.url)), 'utf8')

  it('sizes a menu row from the phone step on a phone, so a sheet row is never the tablet 36px', () => {
    // ``cn`` does not merge: the phone height must sit in the shared class,
    // after the coarse one, or the + menu, model and folder rows stay 36px.
    expect(MENU_ITEM_CLASS).toMatch(/pointer-coarse:min-h-9 phone:min-h-\(--phone-row\)/)
  })

  it('sizes default segments and the row chip from the phone step on a phone', () => {
    // The track takes the phone step; a segment is that less the thumb's 3px padding above and below.
    expect(segmentedTrackClass()).toContain('phone:min-h-(--phone-row)')
    expect(segmentedItemClass({ active: false })).toContain('phone:min-h-[calc(var(--phone-row)-6px)]')
    expect(rowChipClass()).toMatch(/phone:h-\(--phone-row\) phone:min-w-\(--phone-row\)/)
  })

  it('sizes the sidebar\'s Show more, workspace rows and the missing-folders row at the list row step on touch', () => {
    // The session rows' step: 36px on a tablet, the phone step on a phone.
    expect(readSrc('components/Sidebar/SessionRow.tsx')).toMatch(/className="flex h-6 [^"]*pointer-coarse:h-\(--spacing-list-row\)"/)
    const tree = readSrc('components/Sidebar/WorkspaceTree.tsx')
    expect(tree).toContain("'group mx-1.5 flex h-(--spacing-list-row) items-center rounded-control'")
    expect(tree).toContain("'flex h-(--spacing-list-row) w-full items-center gap-1.5 rounded-control")
  })

  it('gives the row chip a 24px target with a mouse without changing the 20px pill', () => {
    expect(rowChipClass()).toMatch(/(^|\s)h-5(\s|$)/)
    expect(rowChipClass()).toContain('pointer-fine:before:-inset-y-0.5')
  })

  it('sizes the phone search fields, View options and the filter fields from the token', () => {
    const cases: Array<[string, RegExp]> = [
      ['Sidebar/SessionsPage.tsx', /onClick=\{onSearch\}\s*className="flex h-\(--phone-row\) /],
      ['ui/search-bar.tsx', /filled\s*\? 'flex h-\(--phone-row\) /],
      ['ui/search-bar.tsx', /min-h-8 [^']*pointer-coarse:min-h-9 phone:min-h-\(--phone-row\)'/],
      ['NewSession/WorkspacePicker.tsx', /aria-label="Filter workspaces"[\s\S]{0,600}pointer-coarse:h-9 phone:h-\(--phone-row\)/],
      ['composer/RunPicker.tsx', /'h-8 text-sm pointer-coarse:h-9'/],
    ]
    for (const [file, pattern] of cases) expect([file, pattern.test(src(file))]).toEqual([file, true])
  })

  it('grows the segmented tabs and the review tab strip to the phone step, and their bars with them', () => {
    expect(src('ui/tabs.tsx')).toMatch(/sm: '[^']*phone:data-\[orientation=horizontal\]:h-\(--phone-row\)'/)
    // The bar is the shared CanvasToolbar: at least the toolbar height, so it grows around phone-sized controls.
    expect(src('ui/toolbar.tsx')).toMatch(/'flex min-h-\(--spacing-toolbar\) /)
    expect(css).toMatch(/--phone-control: var\(--oa-phone-control\);\s*--phone-row: var\(--oa-phone-row\);\s*\/\*[^*]*\*\/\s*--spacing-tab-bar: calc\(var\(--phone-control\) \+ 0\.5625rem\);/)
  })

  it('makes the status bar 37px on touch so its items are 36px', () => {
    expect(css).toMatch(/--spacing-tab-bar:\s*2\.8125rem;[^}]*--spacing-status-bar:\s*2\.3125rem;/)
  })

  it('spreads the session title over the whole title block, and a server row over its full height', () => {
    expect(src('AgentChatView/AgentChatHeader.tsx')).toMatch(/aria-label="Session info"[\s\S]{0,900}before:absolute before:inset-0 before:-bottom-px/)
    expect(src('phone/PhoneNavBar.tsx')).toMatch(/data-phone-nav-title="" className=\{cn\('relative flex min-w-0 flex-col justify-center self-stretch'/)
    expect(src('servers/ServerRow.tsx')).toMatch(/onOpen && '-my-2\.5 cursor-pointer self-stretch py-2\.5 md:-my-3\.5 md:py-3\.5'/)
  })

  it('keeps Edit prompt and Copy prompt from sharing a target on a phone', () => {
    const bubble = src('AgentView/UserBubble.tsx')
    expect(bubble).toContain("EDIT_HIT_CLASS = 'phone:before:-left-4! phone:before:right-0!'")
    expect(bubble).toContain("COPY_HIT_CLASS = 'phone:before:left-0! phone:before:-right-4!'")
  })

  it('keeps a sheet bar button over the grabber strip, which crossed the top of its target', () => {
    const overlay = src('ui/app-overlay.tsx')
    expect(overlay).toMatch(/data-slot="sheet-grabber"\s*className="absolute inset-x-0 top-0 z-10 /)
    expect(overlay).toMatch(/SHEET_BAR_BUTTON_CLASS = 'relative z-20 touch-hit h-\(--phone-control\) min-w-\(--phone-control\) /)
  })

  it('names the Settings sections on every touch screen, which has no tooltip to show them', () => {
    // The icon rail needs a mouse (or no pointer at all); the labelled list takes every touch screen.
    expect(css).toMatch(/@custom-variant settings-rail \{\s*@media \(max-width: 899px\) and \(pointer: fine\), \(max-width: 899px\) and \(pointer: none\) \{/)
    expect(css).toMatch(/@custom-variant settings-list \{\s*@media \(min-width: 900px\), \(pointer: coarse\) \{/)
    expect(src('SettingsModal.tsx')).not.toMatch(/max-\[899px\]|min-\[900px\]/)
  })

  it('positions every touch-hit control, so its grown hit area stays on it', () => {
    // ``.touch-hit::before`` is absolute. Without a positioned control it
    // spans the nearest positioned ancestor and swallows its neighbours'
    // taps (a phone bar's Settings once covered its back button).
    const root = fileURLToPath(new URL('../../', import.meta.url))
    const files = (readdirSync(root, { recursive: true }) as string[])
      .filter((file) => /\.tsx?$/.test(file) && !file.startsWith('__tests__'))
    const unpositioned: string[] = []
    for (const file of files) {
      const lines = readFileSync(`${root}${file}`, 'utf8').split('\n')
      lines.forEach((line, index) => {
        if (/^\s*(\*|\/\/|\{\/\*)/.test(line)) return
        // ``touch-hit`` in a comment names the class; it is not one.
        for (const match of line.replaceAll('``touch-hit``', '').matchAll(/(['"`])([^'"`]*\btouch-hit\b[^'"`]*)\1/g)) {
          const near = [lines[index - 1] ?? '', match[2]].join(' ')
          if (!/(^|\s|')(relative|absolute|fixed|sticky)(\s|'|$)/.test(near)) unpositioned.push(`${file}:${index + 1}`)
        }
      })
    }
    expect(unpositioned).toEqual([])
  })

  it("sizes Usage's Show all from the phone step, with a 44px touch area", () => {
    const breakdowns = src('Telemetry/Breakdowns.tsx')
    expect(breakdowns).toMatch(/relative touch-hit [^"]*pointer-coarse:min-h-9 phone:min-h-\(--phone-row\)"\s*>\s*\{expanded \? 'Show fewer'/)
  })

  it('keeps the run chip compact on a phone (the run deck rule) with a 44px touch area', () => {
    // index.css → the run deck stays 36px on a phone and grows its touch area, not its box.
    const chip = src('composer/RunChip.tsx')
    expect(chip).toMatch(/'relative touch-hit flex h-8 [^']*'[\s\S]{0,400}'pointer-coarse:h-9'/)
    expect(css).toMatch(/\.touch-hit::before,\s*\[data-slot="button"\]::before\s*\{\s*inset:\s*min\(0px, calc\(\(100% - 44px\) \/ 2\)\);/)
  })
})

/**
 * Nothing on a phone depends on hover (design/phone.md → One thumb). Tailwind's
 * ``hover:`` already sits in ``@media (hover: hover)``; a raw ``:hover`` inside
 * an arbitrary variant does not, and sticks after a tap.
 */
describe('hover that a tap would leave behind', () => {
  it('gates every raw :hover selector in a class on the hover media', () => {
    const root = fileURLToPath(new URL('../../components', import.meta.url))
    const offenders: string[] = []
    for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f))) {
      for (const match of readFileSync(`${root}/${file}`, 'utf8').matchAll(/\S*:hover\]\S*/g)) {
        if (!match[0].includes('[@media(hover:hover)]:')) offenders.push(`${file}: ${match[0]}`)
      }
    }
    expect(offenders).toEqual([])
  })
})
