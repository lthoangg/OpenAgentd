/**
 * Theme gradient wash (`html[data-theme-wash]` in styles/theme-wash.css).
 *
 * The wash anchors to the viewport (`background-attachment: fixed`)
 * so the outer stage, panel gaps, sidebar, chat, docked composer bar, right dock,
 * phone screens, sticky headers, and Settings share one continuous gradient.
 * A drift theme moves each surface with its own animation, all in step.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render } from '@testing-library/react'
import { readSrc, stripComments } from '@/__tests__/helpers/rest/css'
import { SettingsPage } from '@/components/settings/SettingsPage'

const indexCss = stripComments(readSrc('index.css'))
const css = stripComments(readSrc('styles/theme-wash.css'))

afterEach(cleanup)

function washRule(): { selectors: string[]; body: string } {
  for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (m[2].includes('var(--theme-wash)')) {
      const header = m[1].split(';').at(-1) ?? m[1]
      return {
        selectors: header.split(',').map((s) => s.trim().replace(/\s+/g, ' ')),
        body: m[2],
      }
    }
  }
  throw new Error('Missing var(--theme-wash) rule in styles/theme-wash.css')
}

describe('theme gradient wash', () => {
  it('imports styles/theme-wash.css from index.css and anchors the wash to the viewport', () => {
    expect(indexCss).toContain('@import "./styles/theme-wash.css"')
    const { body } = washRule()
    expect(body).toMatch(/background-image:\s*var\(--theme-wash\)/)
    expect(body).toMatch(/background-attachment:\s*fixed/)
  })

  it('drifts only for a drift theme, only without reduced motion, on the motion token', () => {
    // Still unless both variables are set: no animation, auto size.
    const { body } = washRule()
    expect(body).toMatch(/animation:\s*var\(--wash-drift, none\)/)
    expect(body).toMatch(/background-size:\s*var\(--wash-drift-size, auto\)/)
    const before = css.slice(0, css.indexOf('@media'))
    expect(before).not.toMatch(/--wash-drift(-size)?:/)
    const media = css.slice(css.indexOf('@media (prefers-reduced-motion: no-preference)'))
    expect(media).toContain('html[data-theme-wash][data-theme-drift] {')
    expect(media).toContain('--wash-drift-size: 200% 200%')
    expect(media).toMatch(/--wash-drift:\s*oa-wash-drift var\(--motion-drift\) var\(--ease-in-out\) infinite/)
    expect(css).toMatch(/@keyframes oa-wash-drift\s*\{\s*50%\s*\{\s*background-position:\s*100% 100%;\s*\}\s*\}/)
  })

  it('lists every surface the wash covers', () => {
    const { selectors } = washRule()
    const required = [
      'html[data-theme-wash] [data-chat-shell]',
      'html[data-theme-wash] [data-stage]',
      'html[data-theme-wash] [data-stage-panel]',
      'html[data-theme-wash] [data-sidebar-page]',
      'html[data-theme-wash] [data-review-dock]',
      'html[data-theme-wash] [data-dock-strip]',
      'html[data-theme-wash] [data-list-header]',
      'html[data-theme-wash] [data-composer-dock]',
      'html[data-theme-wash] header.mobile-safe-header',
      'html[data-theme-wash] [data-phone-stack-page]',
      'html[data-theme-wash] [data-phone-shell-skeleton]',
      'html[data-theme-wash] [data-phone-dashboard]',
      'html[data-theme-wash] [data-servers-screen]',
      'html[data-theme-wash] [data-computers-actions]',
      'html[data-theme-wash] [data-overlay-variant]:has(> [data-settings-modal])',
      'html[data-theme-wash] [data-settings-nav]',
      'html[data-theme-wash] [data-settings-modal] [data-slot="overlay-header"]',
      'html[data-theme-wash] [data-settings-modal] [data-editor-kind]',
      'html[data-theme-wash] [data-settings-modal] main',
      'html[data-theme-wash] [data-settings-page]',
      'html[data-theme-wash] [data-memory-editor="phone"]',
      'html[data-theme-wash] [data-agents-editor="phone"]',
    ]
    for (const sel of required) {
      expect(selectors).toContain(sel)
    }
    // The phone's sidebar panel is see-through inside the washed Sessions page.
    expect(selectors).not.toContain('html[data-theme-wash] [data-sidebar-panel]')
    // The inline composer is see-through inside the washed chat shell.
    expect(selectors).not.toContain('html[data-theme-wash] [data-focus-region="composer"]')
  })

  it('places data-settings-page on the rendered SettingsPage surface box in both scroll and fill layouts', () => {
    for (const layout of ['scroll', 'fill'] as const) {
      const { container, unmount } = render(
        <SettingsPage title="Appearance" layout={layout}>
          <p>Content</p>
        </SettingsPage>,
      )
      const surface = container.querySelector('[data-settings-page]')
      expect(surface).not.toBeNull()
      expect(surface?.className).toContain('bg-(--bg-page)')
      unmount()
    }
  })

  it('keeps the composer, phone, overlay, editor, and Settings wash markers wired', () => {
    expect(readSrc('components/composer/Composer.tsx')).toContain('data-composer-dock=')
    expect(readSrc('components/Sidebar.tsx')).toContain('data-sidebar-page=')
    expect(readSrc('components/phone/PhoneStack.tsx')).toContain('data-phone-stack-page=')
    // Every header the wash matches paints its own colour, so the wash is not laid twice.
    for (const file of ['components/phone/ServersScreen.tsx', 'components/phone/PhoneShellSkeleton.tsx']) {
      for (const header of readSrc(file).match(/<header className="mobile-safe-header[^"]*"/g) ?? []) {
        expect(header).toContain('bg-(--bg-page)')
      }
    }
    expect(readSrc('components/phone/ServersScreen.tsx')).toContain('data-servers-screen=')
    expect(readSrc('components/phone/ServersScreen.tsx')).toContain('data-computers-actions=')
    expect(readSrc('components/ui/app-overlay.tsx')).toContain('data-overlay-variant=')
    expect(readSrc('components/ui/app-overlay.tsx')).toContain('data-slot="overlay-header"')
    expect(readSrc('components/settings/EditorSubHeader.tsx')).toContain('data-editor-kind=')
    expect(readSrc('components/SettingsModal.tsx')).toContain('data-settings-nav=')
    expect(readSrc('components/settings/SettingsMobileIndex.tsx')).toContain('data-settings-page=')
  })

  it('gives iOS, which ignores a fixed attachment, the wash on a fixed layer clipped to each bar', () => {
    const ios = css.slice(css.indexOf('@supports (-webkit-touch-callout: none)'))
    const rules = [...ios.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1].split(',').map((s) => s.trim()), body: m[2] }))
    const clipped = rules.find((r) => r.body.includes('clip-path: inset(0)'))
    const layer = rules.find((r) => r.body.includes('position: fixed'))
    expect(clipped?.selectors).toContain('html[data-theme-wash] header.mobile-safe-header')
    expect(clipped?.selectors).toContain('html[data-theme-wash] [data-list-header]')
    // Each box that gives up its own wash gets the layer, and the layer never escapes a box.
    expect(layer?.selectors).toEqual(clipped?.selectors.map((s) => `${s}::before`))
    expect(layer?.body).toContain('var(--theme-wash)')
    // The composer's lists open above its box, so it is never clipped.
    expect(clipped?.selectors.some((s) => s.includes('data-composer-dock'))).toBe(false)
  })
})
