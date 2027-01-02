/**
 * The app source the guard tests scan: every file under `web/src/` whose
 * name matches `ext`, with `__tests__` and `*.test.*` files left out.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** `web/src/`, with a trailing slash. */
export const SRC = fileURLToPath(new URL('../../', import.meta.url))

export function sourceFiles(dir: string = SRC, ext: RegExp = /\.(ts|tsx)$/): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path, ext)
    return ext.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}

export interface SourceFile {
  file: string
  lines: string[]
}

let snapshot: SourceFile[] | null = null

/**
 * Every scanned file's lines, read once per process. The guard tests walk
 * the same tree rule after rule; re-walking and re-reading all of it per
 * rule made design-lint the web suite's slowest startup. A snapshot is
 * safe here because tests never write to the source and each Bun test file
 * runs in its own process.
 */
export function sourceSnapshot(): SourceFile[] {
  snapshot ??= sourceFiles(SRC).map((file) => ({ file, lines: readFileSync(file, 'utf8').split('\n') }))
  return snapshot
}
