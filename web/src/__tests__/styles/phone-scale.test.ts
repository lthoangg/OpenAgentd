/**
 * Phone scale (DESIGN.md → Phone scale): on a phone, the composer's size
 * at Default: 15px text in rows, buttons, menus, fields and chat, 13px
 * second lines and code, 12px times, 44px rows and 40px buttons (4px more in the
 * Android app), a 44px header; Compact a step under it, Large Apple's
 * 17px / 44px. Desktop, tablets and narrow mouse windows keep their dense
 * scale. happy-dom does not evaluate media queries, so this guards the
 * rules themselves.
 */
import { describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { compile } from '@tailwindcss/node'
import { blockFrom } from '@/__tests__/helpers/rest/css'

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
const css = read('../../index.css').replace(/\/\*[\s\S]*?\*\//g, '')

const PHONE = '(pointer: coarse) and (max-width: 767px), (pointer: coarse) and (max-height: 580px)'

// A top-level block (at a line start): the phone variant's own ``@media``
// sits indented inside ``@custom-variant``.
const topLevelAt = (media: string) => {
  const at = css.indexOf(`\n@media ${media} {`)
  return at < 0 ? -1 : at + 1
}

const block = (media: string) => blockFrom(css, topLevelAt(media))

describe('phone scale', () => {
  const phone = block(PHONE)

  it('has one phone query, the same one useIsMobile reads, on touch only', () => {
    expect(phone).not.toBe('')
    expect(css).toMatch(new RegExp(`@custom-variant phone \\{\\s*@media ${PHONE.replace(/[()]/g, '\\$&')} \\{\\s*@slot;\\s*\\}\\s*\\}`))
  })

  // D3: an iPhone SE or mini (375pt) takes the text a notch smaller, never
  // the rows and controls, which stay at the touch floor of their step.
  it('keeps rows and controls full size on a 375pt phone, shrinking only the text', () => {
    const narrow = block('(max-width: 389px)')
    expect(narrow).toMatch(/--oa-phone-body:/)
    expect(narrow).not.toMatch(/--oa-phone-row:/)
    expect(narrow).not.toMatch(/--oa-phone-control:/)
  })

  it('reads the phone steps for UI text and session, second lines and code, and times', () => {
    expect(phone).toMatch(/--text-xs:\s*var\(--oa-phone-body\);/)
    expect(phone).toMatch(/--text-sm:\s*var\(--oa-phone-body\);/)
    expect(phone).toMatch(/--text-subhead:\s*var\(--oa-phone-subhead\);/)
    expect(phone).toMatch(/--text-code:\s*var\(--oa-phone-subhead\);/)
    expect(phone).toMatch(/--text-meta:\s*var\(--oa-phone-meta\);/)
  })

  it('sizes rows, the header, every button and sheet rows from the phone steps, 4px more in the Android app', () => {
    expect(phone).toMatch(/--spacing-list-row:\s*var\(--oa-phone-row\);/)
    expect(phone).toMatch(/--spacing-app-header:\s*var\(--oa-phone-header\);/)
    expect(phone).toMatch(/--phone-control:\s*var\(--oa-phone-control\);/)
    expect(phone).toMatch(/\[data-slot="button"\]\s*\{\s*min-height:\s*var\(--oa-phone-control\);\s*min-width:\s*var\(--oa-phone-control\);/)
    expect(phone).toMatch(/html\[data-mobile-shell="android"\]\s*\{\s*--spacing-list-row:\s*calc\(var\(--oa-phone-row\) \+ 0\.25rem\);\s*--phone-control:\s*calc\(var\(--oa-phone-control\) \+ 4px\);/)
    expect(phone).toMatch(/html\[data-mobile-shell="android"\] \[data-slot="button"\]\s*\{\s*min-height:\s*calc\(var\(--oa-phone-control\) \+ 4px\);\s*min-width:\s*calc\(var\(--oa-phone-control\) \+ 4px\);/)
  })

  it('keeps a 44px hit area for every button, small icon and inline link', () => {
    expect(phone).toMatch(/\.touch-hit::before,\s*\[data-slot="button"\]::before\s*\{\s*inset:\s*min\(0px, calc\(\(100% - 44px\) \/ 2\)\);/)
    expect(phone).toMatch(/\[data-file-ref\]::before\s*\{\s*inset:\s*calc\(\(100% - 44px\) \/ 2\) 0;/)
  })

  it('steps with Text size: Default the composer\'s 15px, 44px rows and 40px buttons, Compact 14px / 36px, Large Apple\'s 17px / 44px', () => {
    const steps = (selector: string) => {
      const body = new RegExp(`${selector.replace(/[[\]()]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? ''
      const value = (name: string) => new RegExp(`--oa-phone-${name}:\\s*([^;]+);`).exec(body)?.[1]
      return {
        body: value('body'), subhead: value('subhead'), meta: value('meta'), title: value('title'),
        row: value('row'), control: value('control'), header: value('header'),
      }
    }
    expect(steps(':root')).toEqual({ body: '0.9375rem', subhead: '0.8125rem', meta: '0.75rem', title: '1.75rem', row: '2.75rem', control: '40px', header: '2.75rem' })
    expect(steps(':root[data-text-size="compact"]')).toEqual({ body: '0.875rem', subhead: '0.75rem', meta: '0.6875rem', title: '1.625rem', row: '2.25rem', control: '36px', header: '2.5rem' })
    expect(steps(':root[data-text-size="large"]')).toEqual({ body: '1.0625rem', subhead: '0.9375rem', meta: '0.8125rem', title: '2.125rem', row: '2.75rem', control: '44px', header: '2.75rem' })
  })

  it('sizes a touch control outside Button at 44px off a phone', () => {
    expect(css).toMatch(/:root\s*\{\s*--oa-text-scale:\s*calc\(13 \/ 12\);\s*--phone-control:\s*44px;\s*--phone-row:\s*44px;/)
  })

  it('keeps the desktop text steps, with 32px rows', () => {
    expect(css).toMatch(/--text-xs:\s*calc\(0\.75rem \* var\(--oa-text-scale\)\);/)
    expect(css).toMatch(/--text-meta:\s*calc\(0\.6875rem \* var\(--oa-text-scale\)\);/)
    expect(css).toMatch(/--text-subhead:\s*calc\(0\.6875rem \* var\(--oa-text-scale\)\);/)
    expect(css).toMatch(/--spacing-list-row:\s*2rem;/)
  })
})

describe('phone controls', () => {
  it('draws the switch at the iOS 51×31 on a phone', () => {
    const sw = read('../../components/ui/switch.tsx')
    expect(sw).toContain('phone:h-switch-phone-h phone:w-switch-phone-w')
    expect(sw).toContain('phone:h-switch-phone-thumb')
    expect(sw).toContain("'w-4 phone:w-switch-phone-thumb'")
    // px, not rem: iOS fixes the switch in points while Dynamic Type scales rem.
    expect(css).toMatch(/--spacing-switch-phone-w:\s*51px;/)
    expect(css).toMatch(/--spacing-switch-phone-h:\s*31px;/)
  })

  it('keeps Send a 36px circle on a phone, its touch area grown to 44px', () => {
    // The composer folder as one text: the class string lives in whichever of its modules draws Send.
    const dir = fileURLToPath(new URL('../../components/InputComposer/', import.meta.url))
    const composer = readdirSync(dir).filter((f) => /\.tsx?$/.test(f)).map((f) => readFileSync(`${dir}${f}`, 'utf8')).join('\n')
    expect(composer).toMatch(/const sendSlotClass =\s*'relative touch-hit [^']*pointer-coarse:size-9'/)
    expect(composer).not.toMatch(/const sendSlotClass =\s*'[^']*phone:size-11/)
  })
})

/**
 * The phone block redeclares ``--text-*`` on ``:root``, so a utility must read
 * the variable. In an ``@theme inline`` block Tailwind writes the value into
 * the utility instead (``text-xs`` → ``calc(0.75rem * …)``) and the phone
 * scale silently does nothing. Compile the real stylesheet and look.
 */
describe('phone type utilities', () => {
  const base = fileURLToPath(new URL('../..', import.meta.url))
  const STEPS = ['text-meta', 'text-subhead', 'text-xs', 'text-sm', 'text-title', 'text-stat', 'text-code', 'text-large-title']

  // One scale: meta, subhead, xs, code, sm (= title) and one display size,
  // stat. Tailwind's larger steps and the old 14.5px Reading made near
  // duplicates (15 / 15.2 / 17.3px) that drifted per file.
  it('builds no step off the scale', async () => {
    const compiler = await compile(read('../../index.css'), { base, onDependency() {} })
    const off = ['text-base', 'text-lg', 'text-xl', 'text-2xl', 'text-3xl', 'text-4xl', 'text-reading']
    const out = compiler.build(off)
    for (const name of off) expect({ name, built: new RegExp(`\\.${name}\\s*\\{`).test(out) }).toEqual({ name, built: false })
  })

  it('sets a title in the UI step, so it follows the phone scale, and a stat at the one display size', () => {
    expect(css).toMatch(/--text-title:\s*var\(--text-sm\);/)
    expect(css).toMatch(/--text-stat:\s*calc\(1\.25rem \* var\(--oa-text-scale\)\);/)
  })

  // The variant's query has a comma (portrait or landscape phone). Written as
  // the shorthand, Tailwind split it there and read the landscape half as a
  // selector: `.phone\:size-11 (pointer: coarse) and …`, invalid, so a phone
  // held sideways got none of the phone: utilities.
  it('compiles phone: utilities into one valid rule under both phone queries', async () => {
    const compiler = await compile(read('../../index.css'), { base, onDependency() {} })
    const out = compiler.build(['phone:size-11'])
    expect(out).not.toMatch(/\.phone\\:size-11\s*\(/)
    expect(out.replace(/\s+/g, ' ')).toMatch(
      /@media \(pointer: coarse\) and \(max-width: 767px\), \(pointer: coarse\) and \(max-height: 580px\) \{ \.phone\\:size-11 \{/,
    )
  })

  it('reads the variable the phone block overrides, not an inlined value', async () => {
    const compiler = await compile(read('../../index.css'), { base, onDependency() {} })
    const out = compiler.build(STEPS)
    const utility = (name: string) =>
      (new RegExp(`\\.${name}\\s*\\{([^}]*)\\}`).exec(out)?.[1] ?? '').replace(/\s+/g, ' ').trim()
    for (const name of STEPS) {
      expect({ name, css: utility(name) }).toEqual({
        name,
        css: expect.stringContaining(`font-size: var(--${name})`),
      })
    }
  })

  it('keeps the type scale out of @theme inline', () => {
    const inline = /@theme inline\s*\{[^}]*\}/.exec(css)?.[0] ?? ''
    expect(inline).not.toBe('')
    expect(inline).not.toMatch(/--text-/)
  })

  it('has a large title that follows Text size (28px at Default)', () => {
    expect(css).toMatch(/--text-large-title:\s*var\(--oa-phone-title\);/)
  })
})

describe('phone sheets', () => {
  const phone = block(PHONE)

  it('makes a phone\'s modal overlay a full-width sheet with 12px top corners', () => {
    const sheet = /\.app-overlay-modal,[^{]*\{([^}]*)\}/.exec(phone)?.[1] ?? ''
    expect(sheet).toMatch(/left:\s*0;/)
    expect(sheet).toMatch(/right:\s*0;/)
    expect(sheet).toMatch(/bottom:\s*0;/)
    expect(sheet).toMatch(/border-radius:\s*0\.75rem 0\.75rem 0 0;/)
    expect(sheet).toMatch(/padding-bottom:\s*env\(safe-area-inset-bottom/)
  })

  it('outranks the mobile shell\'s app-level card height', () => {
    expect(phone).toContain('html[data-mobile-shell] .app-overlay-modal[data-overlay-level="app"]')
  })

  it('comes after every card rule it overrides', () => {
    const phoneEnd = topLevelAt(PHONE) + phone.length
    expect(css.slice(phoneEnd)).not.toContain('.app-overlay-modal')
  })
})
