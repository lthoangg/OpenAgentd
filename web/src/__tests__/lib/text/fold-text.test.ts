import { describe, expect, it } from 'bun:test'

import { findFolded, foldText } from '@/lib/text/fold-text'

const cut = (text: string, query: string) => findFolded(text, query).map(([from, to]) => text.slice(from, to))

describe('foldText', () => {
  it('ignores accents, case and how an accent is stored', () => {
    for (const text of ['Tiếng Việt', 'TIẾNG VIỆT', 'Tiếng Việt'.normalize('NFD'), 'tieng viet']) expect(foldText(text)).toBe('tieng viet')
    expect(foldText('Đường dẫn')).toBe('duong dan')
  })
})

describe('findFolded', () => {
  it('gives the matched part of the text as it is written', () => {
    expect(cut('Sửa lỗi tiếng Việt', 'tieng viet')).toEqual(['tiếng Việt'])
    expect(cut('Sửa lỗi TIẾNG', 'tiếng')).toEqual(['TIẾNG'])
    expect(cut('đi đến Đà Nẵng', 'đ')).toEqual(['đ', 'đ', 'Đ'])
  })

  it('keeps an accent stored on its own with the letter it belongs to', () => {
    const stored = 'lỗi ở đây'.normalize('NFD')
    expect(cut(stored, 'lỗi').map((part) => part.normalize())).toEqual(['lỗi'])
    expect(cut(stored, 'o').map((part) => part.normalize())).toEqual(['ỗ', 'ở'])
  })

  it('finds plain text as before, and nothing for an empty query', () => {
    expect(findFolded('Auth then auth', 'auth')).toEqual([[0, 4], [10, 14]])
    expect(findFolded('aaa', 'aa')).toEqual([[0, 2]])
    expect(findFolded('abc', '')).toEqual([])
    expect(cut('done 👍 xong', 'xong')).toEqual(['xong'])
  })
})
