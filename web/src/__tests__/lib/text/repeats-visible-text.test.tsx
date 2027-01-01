import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render } from '@testing-library/react'
import { MiddleCut } from '@/components/ui/text/middle-cut'
import { repeatsVisibleText } from '@/lib/text/repeats-visible-text'

afterEach(cleanup)

const size = (el: Element, client: number, scroll: number) => {
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: client })
  Object.defineProperty(el, 'scrollWidth', { configurable: true, value: scroll })
}

describe('repeatsVisibleText', () => {
  it('is true for a name shown in full, false once it is cut', () => {
    const { container } = render(<button><span>Fix the retry</span></button>)
    const name = container.querySelector('span')!
    size(name, 90, 90)
    expect(repeatsVisibleText(container.querySelector('button')!, 'Fix the retry')).toBe(true)
    size(name, 60, 90)
    expect(repeatsVisibleText(container.querySelector('button')!, 'Fix the retry')).toBe(false)
  })

  it('is false when the hint says more', () => {
    const { container } = render(<button>retry.ts</button>)
    expect(repeatsVisibleText(container.querySelector('button')!, 'src/retry.ts')).toBe(false)
  })

  it('reads a middle-cut name as one name', () => {
    const { container } = render(<div><MiddleCut text="feature/a-rather-long-branch-name" /></div>)
    expect(repeatsVisibleText(container.firstElementChild!, 'feature/a-rather-long-branch-name')).toBe(true)
  })

  it('is false where the box just outside clips it', () => {
    const { container } = render(<div><span>Fix the retry</span></div>)
    size(container.firstElementChild!, 40, 90)
    expect(repeatsVisibleText(container.querySelector('span')!, 'Fix the retry')).toBe(false)
  })
})
