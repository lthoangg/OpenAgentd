/**
 * The desktop shells grant the app's page its microphone (voice input). A
 * framed page (a preview, a plugin's panel, an MCP app) is refused by the
 * browser only while no frame hands it on. An MCP app may declare what it
 * wants (`permissions`): `MCPAppResult` drops the microphone from it, which
 * `MCPAppResult.test.tsx` checks.
 */
import { expect, it } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

it('no other frame hands the microphone or camera on to the page in it', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const offenders: string[] = []
  for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(file) || file.startsWith('__tests__') || file.endsWith('MCPAppResult.tsx')) continue
    const text = readFileSync(join(root, file), 'utf8')
    if (/\ballow=\{?["'`][^"'`]*(?:microphone|camera|\*)/.test(text) || /setAttribute\(\s*["']allow["']/.test(text)) offenders.push(file)
  }
  expect(offenders).toEqual([])
})
