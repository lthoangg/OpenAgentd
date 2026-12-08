/**
 * Mocks `@/hooks/use-platform` so its hook and its getter both return
 * `read()` at each call (pass a closure over a `let` to switch platforms
 * between tests). Call it at the top level, before the code under test runs.
 */
import { mock } from 'bun:test'

export function mockPlatform(read: () => object) {
  mock.module('@/hooks/use-platform', () => ({ usePlatform: read, getPlatform: read }))
}
