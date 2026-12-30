import { expect, it } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lazySurfaceFailures, measureBundle } from '../../../scripts/check-startup.mjs'

// A tiny production build: index.html loads index.js, which imports app.js
// and lazily imports Settings.js.
function fakeDist(files) {
  const dir = mkdtempSync(join(tmpdir(), 'oad-startup-'))
  mkdirSync(join(dir, 'assets'))
  writeFileSync(join(dir, 'index.html'), '<script type="module" src="/assets/index-a1.js"></script>')
  for (const [name, source] of Object.entries(files)) writeFileSync(join(dir, 'assets', name), source)
  return dir
}

it('lists the chunks the startup path loads', () => {
  const dir = fakeDist({
    'index-a1.js': 'import "./app-b2.js"; const s = () => import("./SettingsModal-c3.js")',
    'app-b2.js': 'export const a = 1',
    'SettingsModal-c3.js': 'export const s = 1',
  })
  expect(measureBundle(dir).eagerChunks.sort()).toEqual(['app-b2.js', 'index-a1.js'])
})

it('fails when a lazy surface is pulled into the startup path', () => {
  const lazy = fakeDist({ 'index-a1.js': 'const s = () => import("./SettingsModal-c3.js")', 'SettingsModal-c3.js': '' })
  expect(lazySurfaceFailures(lazy, ['SettingsModal'])).toEqual([])
  const eager = fakeDist({ 'index-a1.js': 'import "./SettingsModal-c3.js"', 'SettingsModal-c3.js': '' })
  expect(lazySurfaceFailures(eager, ['SettingsModal'])).toEqual(['SettingsModal loads with the startup path; keep it behind lazySurface'])
})

it('fails when a lazy surface has no chunk of its own (bundled into another one)', () => {
  const dir = fakeDist({ 'index-a1.js': 'export const settings = 1' })
  expect(lazySurfaceFailures(dir, ['SettingsModal'])).toEqual(['SettingsModal has no chunk of its own; keep it behind lazySurface'])
})
