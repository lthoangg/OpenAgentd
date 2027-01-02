import { describe, expect, it } from 'bun:test'

import { addressParts, addressSuggestions, shortAddress } from '@/components/Preview/preview-suggestions'

describe('shortAddress', () => {
  it('drops http:// and keeps https://, the one that differs', () => {
    expect(shortAddress('http://localhost:5173/pricing')).toBe('localhost:5173/pricing')
    expect(shortAddress('https://localhost:8443/')).toBe('https://localhost:8443/')
    expect(shortAddress('/docs/index.html')).toBe('/docs/index.html')
  })
})

describe('addressParts', () => {
  it("leads with a server's host, then its path", () => {
    expect(addressParts('http://localhost:5173/app/settings')).toEqual({ name: 'localhost:5173', rest: '/app/settings' })
    expect(addressParts('http://localhost:5173/')).toEqual({ name: 'localhost:5173', rest: '' })
    expect(addressParts('https://localhost:8443/a')).toEqual({ name: 'https://localhost:8443', rest: '/a' })
    expect(addressParts('localhost:3000')).toEqual({ name: 'localhost:3000', rest: '' })
  })
})

describe('addressSuggestions', () => {
  it("does not offer the server root the tab shows, with or without its slash", () => {
    const rows = addressSuggestions({ recent: ['http://localhost:5999', 'http://localhost:3000/'], query: '', current: 'localhost:5999/' })
    expect(rows.map((r) => r.value)).toEqual(['http://localhost:3000/'])
  })

  it("lists this session's addresses, then recent ones, without http://", () => {
    const list = addressSuggestions({
      mentioned: ['http://localhost:3000/admin'],
      recent: ['https://localhost:8443/', 'http://localhost:4000/'],
      query: '',
      current: 'http://localhost:5173/',
    })
    expect(list).toEqual([
      { group: 'mentioned', label: 'localhost:3000/admin', value: 'http://localhost:3000/admin' },
      { group: 'recent', label: 'https://localhost:8443/', value: 'https://localhost:8443/' },
      { group: 'recent', label: 'localhost:4000/', value: 'http://localhost:4000/' },
    ])
  })

  it('shows an address once, in the first group that has it, and not the one the tab shows', () => {
    const list = addressSuggestions({
      mentioned: ['http://localhost:3000'],
      recent: ['http://localhost:3000/', 'http://localhost:5173/pricing', 'http://localhost:4000/'],
      query: '',
      current: 'http://localhost:5173/pricing',
    })
    expect(list.map((s) => [s.group, s.label])).toEqual([['mentioned', 'localhost:3000'], ['recent', 'localhost:4000/']])
  })

  it('filters both groups by the whole address, whatever the case, with or without http://', () => {
    const args = { mentioned: ['http://localhost:4000/prices'], recent: ['http://localhost:3000/admin', 'http://localhost:5173/pricing'], current: '' }
    expect(addressSuggestions({ ...args, query: 'PRIC' }).map((s) => s.label)).toEqual(['localhost:4000/prices', 'localhost:5173/pricing'])
    expect(addressSuggestions({ ...args, query: 'http://localhost:3' }).map((s) => s.label)).toEqual(['localhost:3000/admin'])
    expect(addressSuggestions({ ...args, query: 'nothing-like-this' })).toEqual([])
  })

  it('shows at most eight rows a group, and typing reaches the rest', () => {
    const many = Array.from({ length: 20 }, (_, i) => `http://localhost:3000/p${String(i).padStart(2, '0')}`)
    expect(addressSuggestions({ recent: many, query: '', current: '' })).toHaveLength(8)
    expect(addressSuggestions({ recent: many, query: 'p19', current: '' }).map((s) => s.label)).toEqual(['localhost:3000/p19'])
  })
})
