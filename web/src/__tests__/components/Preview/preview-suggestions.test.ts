import { describe, expect, it } from 'bun:test'

import { addressParts, addressSuggestions, shortAddress } from '@/components/Preview/preview-suggestions'

// As the server sends them: most recently changed first.
const pages = ['.agents/plans/a-plan/mockup.html', 'index.html', 'site/pricing.html']

describe('shortAddress', () => {
  it('drops http:// and keeps https://, the one that differs', () => {
    expect(shortAddress('http://localhost:5173/pricing')).toBe('localhost:5173/pricing')
    expect(shortAddress('https://localhost:8443/')).toBe('https://localhost:8443/')
    expect(shortAddress('/docs/index.html')).toBe('/docs/index.html')
  })
})

describe('addressParts', () => {
  it("leads with a file's name, then its folder", () => {
    expect(addressParts('/docs/site/index.html')).toEqual({ name: 'index.html', rest: 'docs/site/' })
    expect(addressParts('/index.html')).toEqual({ name: 'index.html', rest: '' })
    expect(addressParts('/')).toEqual({ name: '/', rest: '' })
  })

  it("leads with a server's host, then its path", () => {
    expect(addressParts('http://localhost:5173/app/settings')).toEqual({ name: 'localhost:5173', rest: '/app/settings' })
    expect(addressParts('http://localhost:5173/')).toEqual({ name: 'localhost:5173', rest: '' })
    expect(addressParts('https://localhost:8443/a')).toEqual({ name: 'https://localhost:8443', rest: '/a' })
    expect(addressParts('localhost:3000')).toEqual({ name: 'localhost:3000', rest: '' })
  })
})

describe('addressSuggestions', () => {
  it("does not offer the server root the tab shows, with or without its slash", () => {
    const rows = addressSuggestions({ recent: ['http://localhost:5999', 'http://localhost:3000/'], pages: [], query: '', current: 'localhost:5999/' })
    expect(rows.map((r) => r.value)).toEqual(['http://localhost:3000/'])
  })

  it('lists this session\'s pages, then recent ones, then the workspace\'s in the order given', () => {
    const list = addressSuggestions({
      mentioned: ['http://localhost:3000/admin', 'docs/mockup.html'],
      recent: ['site/pricing.html', 'http://localhost:4000/'],
      pages,
      query: '',
      current: 'http://localhost:5173/',
    })
    expect(list.map((s) => [s.group, s.title])).toEqual([
      ['mentioned', 'localhost:3000/admin'],
      ['mentioned', 'docs/mockup.html'],
      ['recent', 'site/pricing.html'],
      ['recent', 'localhost:4000/'],
      ['page', '.agents/plans/a-plan/mockup.html'],
      ['page', 'index.html'],
    ])
  })

  it('shows a file by its name with its folder apart, and a URL whole', () => {
    const [file, root, url] = addressSuggestions({ mentioned: ['.agents/plans/a-plan/mockup.html', './index.html', 'http://localhost:3000/a'], recent: [], pages: [], query: '', current: '' })
    expect(file).toEqual({ group: 'mentioned', label: 'mockup.html', folder: '.agents/plans/a-plan/', title: '.agents/plans/a-plan/mockup.html', value: '.agents/plans/a-plan/mockup.html' })
    expect(root).toEqual({ group: 'mentioned', label: 'index.html', title: 'index.html', value: 'index.html' })
    expect(url).toEqual({ group: 'mentioned', label: 'localhost:3000/a', title: 'localhost:3000/a', value: 'http://localhost:3000/a' })
  })

  it('shows a page once, in the first group that has it', () => {
    const list = addressSuggestions({ mentioned: ['index.html'], recent: ['./index.html', 'http://localhost:3000/'], pages: ['index.html', 'a.html'], query: '', current: '' })
    expect(list.map((s) => [s.group, s.title])).toEqual([['mentioned', 'index.html'], ['recent', 'localhost:3000/'], ['page', 'a.html']])
  })

  it('leaves out the address the tab already shows', () => {
    const list = addressSuggestions({ recent: ['http://localhost:5173/pricing', 'http://localhost:3000/'], pages: ['index.html'], query: '', current: 'http://localhost:5173/pricing' })
    expect(list.map((s) => s.title)).toEqual(['localhost:3000/', 'index.html'])
    // A file tab shows its page as a rooted path.
    expect(addressSuggestions({ recent: [], pages: ['index.html', 'a.html'], query: '', current: '/index.html' }).map((s) => s.title)).toEqual(['a.html'])
  })

  it('filters every group by the whole address, whatever the case, with or without http://', () => {
    const args = { mentioned: ['docs/plans/x.html'], recent: ['http://localhost:3000/admin', 'http://localhost:5173/pricing'], pages, current: '' }
    expect(addressSuggestions({ ...args, query: 'PRIC' }).map((s) => s.title)).toEqual(['localhost:5173/pricing', 'site/pricing.html'])
    expect(addressSuggestions({ ...args, query: 'http://localhost:3' }).map((s) => s.title)).toEqual(['localhost:3000/admin'])
    expect(addressSuggestions({ ...args, query: 'plans' }).map((s) => s.title)).toEqual(['docs/plans/x.html', '.agents/plans/a-plan/mockup.html'])
    expect(addressSuggestions({ ...args, query: 'nothing-like-this' })).toEqual([])
  })

  it('shows at most eight rows a group, and typing reaches the rest', () => {
    const many = Array.from({ length: 20 }, (_, i) => `p${String(i).padStart(2, '0')}.html`)
    expect(addressSuggestions({ recent: many, pages: many, query: '', current: '' }).map((s) => s.group)).toEqual([...Array(8).fill('recent'), ...Array(8).fill('page')])
    expect(addressSuggestions({ recent: [], pages: many, query: 'p19', current: '' }).map((s) => s.title)).toEqual(['p19.html'])
  })
})
