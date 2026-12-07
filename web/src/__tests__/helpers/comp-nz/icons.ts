/**
 * Every lucide-react icon as a component that renders nothing, for tests that
 * mock the icon set (`mock.module('lucide-react', iconStubs)`). The names are
 * read from the real package, so an icon a component starts using needs no
 * change here.
 */
import * as lucide from 'lucide-react'

const NAMES = Object.keys(lucide)
const Icon = () => null

export function iconStubs(): Record<string, () => null> {
  return Object.fromEntries(NAMES.map((name) => [name, Icon]))
}
