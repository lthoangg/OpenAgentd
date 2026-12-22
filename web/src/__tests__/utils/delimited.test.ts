import { describe, expect, it } from 'bun:test'

import { delimiterFor, parseDelimited } from '@/utils/delimited'

describe('parseDelimited', () => {
  it('reads rows and cells across line endings, without blank lines or a BOM', () => {
    expect(parseDelimited('\uFEFFname,qty\r\npen,2\n\nink,3\rpad,4\n', ',')).toEqual([['name', 'qty'], ['pen', '2'], ['ink', '3'], ['pad', '4']])
    expect(parseDelimited('', ',')).toEqual([])
  })

  it('keeps delimiters, line breaks and escaped quotes inside a quoted cell', () => {
    expect(parseDelimited('a,"x, y"\n"line 1\nline 2","say ""hi"""\n', ',')).toEqual([['a', 'x, y'], ['line 1\nline 2', 'say "hi"']])
  })

  it('keeps empty cells, also at the end of a row and of the file', () => {
    expect(parseDelimited('a,,c\n,b,\n"",\nx,', ',')).toEqual([['a', '', 'c'], ['', 'b', ''], ['', ''], ['x', '']])
  })

  it('reads a quote that is never closed as an ordinary character', () => {
    expect(parseDelimited('size\tname\n"5\tpipe\n6\tcap\n', '\t')).toEqual([['size', 'name'], ['"5', 'pipe'], ['6', 'cap']])
    expect(parseDelimited('5" pipe,1\n', ',')).toEqual([['5" pipe', '1']])
  })
})

describe('delimiterFor', () => {
  it('goes by the extension, and by the first row for .csv', () => {
    expect(delimiterFor('tsv', 'a,b\tc')).toBe('\t')
    expect(delimiterFor('psv', 'a|b')).toBe('|')
    expect(delimiterFor('csv', 'a,b,c\n')).toBe(',')
    expect(delimiterFor('csv', '\nname;price\npen;1,5\n')).toBe(';')
    expect(delimiterFor('csv', 'a\tb\n')).toBe('\t')
    // Delimiters inside quotes do not count.
    expect(delimiterFor('csv', '"a,b,c";d\n')).toBe(';')
    expect(delimiterFor('csv', 'one column\n')).toBe(',')
  })
})
