/**
 * Theme gradient wash (`html[data-theme-wash]` in index.css).
 *
 * The wash anchors to the viewport (`background-attachment: fixed`) so the outer
 * stage, panel gaps, sidebar, chat, composer footer, right review dock, phone
 * pages, sticky headers, and Settings share one continuous gradient, with
 * matching 1px gradient frames and opt-in Breathing Aurora animation (off under
 * reduced motion).
 */
import { describe, expect, it } from 'bun:test'
import { readSrc, stripComments } from '@/__tests__/helpers/rest/css'

const indexCss = stripComments(readSrc('index.css'))
const css = stripComments(readSrc('styles/theme-wash.css'))

function washRule(): { selectors: string[]; body: string } {
  for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (m[2].includes('var(--theme-wash)') && !m[2].includes('var(--theme-wash-border)')) {
      const header = m[1].split(';').at(-1) ?? m[1]
      return {
        selectors: header.split(',').map((s) => s.trim().replace(/\s+/g, ' ')),
        body: m[2],
      }
    }
  }
  throw new Error('Missing var(--theme-wash) rule in index.css')
}

describe('theme gradient wash (index.css)', () => {
  it('imports styles/theme-wash.css from index.css and anchors the wash to the viewport', () => {
    expect(indexCss).toContain('@import "./styles/theme-wash.css"')
    const { body } = washRule()
    expect(body).toMatch(/background-image:\s*var\(--theme-wash\)/)
    expect(body).toMatch(/background-attachment:\s*fixed/)
  })

  it('covers the shell, outer stage gaps, sidebar, chat, composer bar, right dock, phone pages, headers, and Settings', () => {
    const { selectors } = washRule()
    const required = [
      'html[data-theme-wash] [data-chat-shell]',
      'html[data-theme-wash] [data-stage]',
      'html[data-theme-wash] [data-stage-panel]',
      'html[data-theme-wash] [data-sidebar-panel]',
      'html[data-theme-wash] [data-review-dock]',
      'html[data-theme-wash] [data-dock-strip]',
      'html[data-theme-wash] [data-list-header]',
      'html[data-theme-wash] [data-focus-region="composer"]',
      'html[data-theme-wash] [data-chat-shell] header.mobile-safe-header',
      'html[data-theme-wash] [data-phone-stack-page]',
      'html[data-theme-wash] [data-phone-dashboard]',
      'html[data-theme-wash] [data-settings-nav]',
      'html[data-theme-wash] [data-settings-modal] [data-slot="overlay-header"]',
      'html[data-theme-wash] [data-settings-modal] main',
      'html[data-theme-wash] [data-settings-page]',
    ]
    for (const sel of required) {
      expect(selectors).toContain(sel)
    }
  })

  it('paints gradient frames using border-box clipping and guards breathing behind prefers-reduced-motion', () => {
    expect(css).toContain('var(--theme-wash-border)')
    expect(css).toContain('html[data-theme-wash] .oa-composer-pill')
    expect(css).toContain('[data-session-row]:has([aria-current="page"])')
    expect(css).toContain('[data-user-bubble] .rounded-control')
    expect(css).toContain('[data-slot="segmented-control"]')
    expect(css).toContain('[data-slot="button"][data-variant="secondary"]')
    expect(css).toContain('[data-slot="dialog-content"]')
    expect(css).toContain('[data-slot="input"]')
    expect(css).toContain('kbd.rounded-xs')
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\)[\s\S]*html\[data-theme-wash\]\[data-theme-breathe\]/)
    expect(css).toContain('@keyframes oa-theme-breathe')
  })

  it('keeps the docked composer, phone stack, overlay header, and Settings wash markers wired', () => {
    expect(readSrc('components/composer/Composer.tsx')).toContain('data-focus-region="composer"')
    expect(readSrc('components/phone/PhoneStack.tsx')).toContain('data-phone-stack-page=')
    expect(readSrc('components/ui/app-overlay.tsx')).toContain('data-slot="overlay-header"')
    expect(readSrc('components/SettingsModal.tsx')).toContain('data-settings-nav=')
    expect(readSrc('components/settings/SettingsPage.tsx')).toContain('data-settings-page=')
    expect(readSrc('components/settings/SettingsMobileIndex.tsx')).toContain('data-settings-page=')
  })
})
