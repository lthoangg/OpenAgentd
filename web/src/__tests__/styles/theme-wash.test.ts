/**
 * Theme gradient wash (`html[data-theme-wash]` in index.css).
 *
 * The wash anchors to the viewport (`background-attachment: fixed`) so adjacent
 * surfaces (sidebar, chat, right review dock, sticky headers, and Settings)
 * share one continuous gradient without seams or solid bars cutting across the
 * window.
 */
import { describe, expect, it } from 'bun:test'
import { readSrc, stripComments } from '@/__tests__/helpers/rest/css'

const css = stripComments(readSrc('index.css'))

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
  throw new Error('Missing var(--theme-wash) rule in index.css')
}

describe('theme gradient wash (index.css)', () => {
  it('anchors the wash to the viewport so adjacent panels share one seamless gradient', () => {
    const { body } = washRule()
    expect(body).toMatch(/background-image:\s*var\(--theme-wash\)/)
    expect(body).toMatch(/background-attachment:\s*fixed/)
  })

  it('covers the shell, sidebar, chat, right dock, sticky headers, and Settings', () => {
    const { selectors } = washRule()
    const required = [
      'html[data-theme-wash] [data-chat-shell]',
      'html[data-theme-wash] [data-stage-panel]',
      'html[data-theme-wash] [data-sidebar-panel]',
      'html[data-theme-wash] [data-review-dock]',
      'html[data-theme-wash] [data-dock-strip]',
      'html[data-theme-wash] [data-list-header]',
      'html[data-theme-wash] [data-chat-shell] header.mobile-safe-header',
      'html[data-theme-wash] [data-phone-dashboard]',
      'html[data-theme-wash] [data-settings-nav]',
      'html[data-theme-wash] [data-settings-modal] main',
      'html[data-theme-wash] [data-settings-page]',
    ]
    for (const sel of required) {
      expect(selectors).toContain(sel)
    }
  })

  it('does not cover the chat wash with an opaque composer wrapper and keeps Settings wash markers wired', () => {
    expect(readSrc('components/InputComposer/index.tsx')).not.toContain("'bg-(--bg-page) px-4 py-3'")
    expect(readSrc('components/SettingsModal.tsx')).toContain('data-settings-nav=')
    expect(readSrc('components/settings/SettingsPage.tsx')).toContain('data-settings-page=')
    expect(readSrc('components/settings/SettingsMobileIndex.tsx')).toContain('data-settings-page=')
  })
})
