/**
 * framer-motion's animation features load after startup (`lib/motion-features`,
 * `LazyMotion` in `main.tsx`). A component that imports `motion` instead of
 * `m` pulls them all back into the startup bundle (about 30 kB gzip), and no
 * size limit is close enough to notice. Only `lib/motion-features` may name
 * the feature bundles.
 */
import { describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = fileURLToPath(new URL('../../', import.meta.url))

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path)
    return /\.(ts|tsx)$/.test(name) ? [path] : []
  })
}

const FULL_MOTION = /import\s*\{[^}]*\b(?:motion|domMax|domAnimation)\b[^}]*\}\s*from\s*'framer-motion'/

describe('framer-motion in app source', () => {
  it('renders with m, so animation features stay out of startup', () => {
    const offenders = sourceFiles(SRC)
      .filter((file) => relative(SRC, file) !== join('lib', 'motion-features.ts'))
      .filter((file) => FULL_MOTION.test(readFileSync(file, 'utf8')))
      .map((file) => relative(SRC, file))
    expect(offenders).toEqual([])
  })
})
