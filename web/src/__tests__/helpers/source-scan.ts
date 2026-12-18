/**
 * The app source the guard tests scan: every file under `web/src/` whose
 * name matches `ext`, with `__tests__` and `*.test.*` files left out.
 */
import { readdirSync, statSync } from 'node:fs'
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
