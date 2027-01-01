/**
 * Text size (Settings → General): three steps, remembered per device and
 * applied to <html> as ``data-text-size`` so every rem type step scales with
 * the ``--oa-text-*`` steps (index.css). Default is a step above the old density;
 * Compact keeps it.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { DISPLAY_PREFS_STORAGE_KEY, TEXT_SIZES, applyTextSize, useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'

const css = readFileSync(fileURLToPath(new URL('../../index.css', import.meta.url)), 'utf8')

afterEach(() => {
  useDisplayPrefsStore.setState({ transcriptStyle: 'detailed', textSize: 'default' })
  localStorage.removeItem(DISPLAY_PREFS_STORAGE_KEY)
  delete document.documentElement.dataset.textSize
})

describe('text size', () => {
  it('offers Compact, Default and Large, defaulting to Default', () => {
    expect(TEXT_SIZES.map((s) => s.label)).toEqual(['Compact', 'Default', 'Large'])
    expect(useDisplayPrefsStore.getState().textSize).toBe('default')
  })

  it('remembers a pick and applies it to the document', () => {
    useDisplayPrefsStore.getState().setTextSize('large')

    expect(document.documentElement.dataset.textSize).toBe('large')
    expect(JSON.parse(localStorage.getItem(DISPLAY_PREFS_STORAGE_KEY) ?? '{}').state).toEqual({ transcriptStyle: 'detailed', detailSeeded: true, textSize: 'large', previewOpen: 'panel', diffLayout: 'unified', chatWidth: 'standard', keyHintViews: 0 })
  })

  it('reads an unknown stored size as Default', async () => {
    localStorage.setItem(DISPLAY_PREFS_STORAGE_KEY, JSON.stringify({ state: { transcriptStyle: 'reader', textSize: 'huge' }, version: 0 }))

    await useDisplayPrefsStore.persist.rehydrate()

    expect(useDisplayPrefsStore.getState().textSize).toBe('default')
  })

  it('applies a size without touching the store', () => {
    applyTextSize('compact')
    expect(document.documentElement.dataset.textSize).toBe('compact')
  })

  it('sets every type step in whole pixels, a step larger each time', () => {
    const steps = (selector: string) => {
      const body = css.split(`${selector} {`).slice(1).map((rest) => rest.slice(0, rest.indexOf('}'))).join('\n')
      return ['meta', 'xs', 'code', 'sm', 'stat'].map((name) => Number(new RegExp(`--oa-text-${name}:\\s*([\\d.]+)rem`).exec(body)?.[1]) * 16)
    }
    expect(steps(':root[data-text-size="compact"]')).toEqual([11, 12, 13, 14, 20])
    expect(steps(':root')).toEqual([12, 13, 14, 15, 22])
    expect(steps(':root[data-text-size="large"]')).toEqual([13, 14, 15, 16, 24])
    for (const [step, from] of [['meta', 'meta'], ['subhead', 'meta'], ['xs', 'xs'], ['code', 'code'], ['sm', 'sm'], ['stat', 'stat']]) {
      expect(css).toContain(`--text-${step}: var(--oa-text-${from});`)
    }
  })
})
