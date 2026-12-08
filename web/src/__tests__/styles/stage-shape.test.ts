/**
 * Stage shape (design/redesign.md → Stage shape and depth): corners shrink as
 * things nest. Panel 16, composer and menu 14, surface 12, control 10. The
 * larger Tailwind radii were near duplicates that skeletons and overlays
 * reached for, so they are unset and build nothing.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { compile } from '@tailwindcss/node'

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
const css = read('../../index.css')
const radius = (name: string) => Number(new RegExp(`--radius-${name}:\\s*(\\d+)px;`).exec(css)?.[1])

describe('stage shape', () => {
  it('nests corners: panel 16, composer and menu 14, surface 12, control 10', () => {
    expect(['panel', 'composer', 'menu', 'surface', 'control'].map(radius)).toEqual([16, 14, 14, 12, 10])
  })

  it('builds no radius past the panel', async () => {
    const base = fileURLToPath(new URL('../..', import.meta.url))
    const compiler = await compile(css, { base, onDependency() {} })
    const off = ['rounded-2xl', 'rounded-3xl', 'rounded-4xl']
    const out = compiler.build(off)
    for (const name of off) expect({ name, built: new RegExp(`\\.${name}\\s*\\{`).test(out) }).toEqual({ name, built: false })
  })
})
