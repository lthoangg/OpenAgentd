/**
 * Regex lookbehind is a parse-time SyntaxError on Safari/WebKit before 16.4.
 * The desktop app supports macOS 11 and the mobile app iOS 15, whose WebKit
 * can be older, and one such literal in the startup chunk stops the whole app
 * from loading. Named groups (``(?<name>``) are fine; lookahead is fine.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { SRC, sourceFiles } from '../helpers/source-scan'

describe('app source', () => {
  it('uses no regex lookbehind', () => {
    const offenders = sourceFiles(SRC).flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line, i) => (/\(\?<[=!]/.test(line) ? [`${relative(SRC, file)}:${i + 1}`] : [])),
    )
    expect(offenders).toEqual([])
  })
})
