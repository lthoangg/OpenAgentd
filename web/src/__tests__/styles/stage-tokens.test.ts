/**
 * The Stage colour roles (design/redesign.md → Stage colour roles) are
 * today's tokens under new names. This holds the table to tokens.css, so the
 * chapter and the palette cannot drift: each row's dark and light values must
 * be what its token resolves to in that theme.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const tokens = readFileSync(fileURLToPath(new URL('../../styles/tokens.css', import.meta.url)), 'utf8')
const chapter = readFileSync(fileURLToPath(new URL('../../../../design/redesign.md', import.meta.url)), 'utf8')

/** The declarations of the theme rule whose selector list ends in ``selector``. */
function block(selector: string): Map<string, string> {
  const start = tokens.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`no ${selector} block`)
  const body = tokens.slice(tokens.indexOf('{', start) + 1, tokens.indexOf('\n}', start))
  const vars = new Map<string, string>()
  for (const m of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) vars.set(m[1], m[2].trim())
  return vars
}

function resolve(vars: Map<string, string>, name: string): string {
  let value = vars.get(name)
  for (let hops = 0; value?.startsWith('var('); hops++) {
    if (hops > 5) throw new Error(`var() loop at ${name}`)
    value = vars.get(value.slice(4, -1).trim())
  }
  if (!value) throw new Error(`${name} is not defined`)
  return value.toUpperCase()
}

interface Role { role: string; dark: string; light: string; darkToken: string; lightToken: string }

function roles(): Role[] {
  const section = chapter.slice(chapter.indexOf('## Stage colour roles'), chapter.indexOf('## Stage type'))
  return [...section.matchAll(/^\| ([A-Z][\w ]+) \| (#[0-9A-F]{6}) \| (#[0-9A-F]{6}) \| (.+) \|$/gim)].map((m) => {
    const named = [...m[4].matchAll(/`(--[\w-]+)`/g)].map((t) => t[1])
    const darkToken = named[0] ?? '--bg-stage'
    return { role: m[1], dark: m[2].toUpperCase(), light: m[3].toUpperCase(), darkToken, lightToken: named[1] ?? darkToken }
  })
}

describe('Stage colour roles', () => {
  const dark = block(':root.dark')
  const light = block(':root.light')

  it('lists fifteen roles', () => {
    expect(roles().map((r) => r.role)).toHaveLength(15)
  })

  for (const r of roles()) {
    it(`${r.role} matches ${r.darkToken} (dark) and ${r.lightToken} (light)`, () => {
      expect(resolve(dark, r.darkToken)).toBe(r.dark)
      expect(resolve(light, r.lightToken)).toBe(r.light)
    })
  }
})
