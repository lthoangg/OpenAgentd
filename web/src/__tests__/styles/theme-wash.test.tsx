/**
 * Static theme gradient wash (`html[data-theme-wash]` in styles/theme-wash.css).
 *
 * The wash stays static and anchors to the viewport (`background-attachment: fixed`)
 * so the outer stage, panel gaps, sidebar, chat, docked composer bar, right dock,
 * phone screens, sticky headers, and Settings share one continuous gradient.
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
  it('imports styles/theme-wash.css from index.css, anchors the wash to the viewport, and guards breathing behind reduced motion', () => {
    expect(indexCss).toContain('@import "./styles/theme-wash.css"')
    const { body } = washRule()
    expect(body).toMatch(/background-image:\s*var\(--theme-wash\)/)
    expect(body).toMatch(/background-attachment:\s*fixed/)
    expect(css).toContain('@keyframes oa-theme-breathe')
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\)[\s\S]*html\[data-theme-wash\]\[data-theme-breathe\]/)
    expect(css).toContain('var(--theme-breathe-duration, 14s)')
  })

  it('lists every surface the wash covers', () => {
    const { selectors } = washRule()
    const required = [
      'html[data-theme-wash] [data-chat-shell]',
      'html[data-theme-wash] [data-stage]',
      'html[data-theme-wash] [data-stage-panel]',
      'html[data-theme-wash] [data-sidebar-panel]',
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
})
