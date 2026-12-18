/**
 * framer-motion's animation features load after startup (`motion-features.ts`,
 * `LazyMotion` in `main.tsx`). A component that imports `motion` instead of
 * `m` pulls them all back into the startup bundle (about 30 kB gzip), and no
 * size limit is close enough to notice. Only `motion-features.ts` may name
 * the feature bundles.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { SRC, sourceFiles } from './helpers/source-scan'

const FULL_MOTION = /import\s*\{[^}]*\b(?:motion|domMax|domAnimation)\b[^}]*\}\s*from\s*'framer-motion'/

describe('framer-motion in app source', () => {
  it('renders with m, so animation features stay out of startup', () => {
    const offenders = sourceFiles(SRC)
      .filter((file) => relative(SRC, file) !== 'motion-features.ts')
      .filter((file) => FULL_MOTION.test(readFileSync(file, 'utf8')))
      .map((file) => relative(SRC, file))
    expect(offenders).toEqual([])
  })
})
