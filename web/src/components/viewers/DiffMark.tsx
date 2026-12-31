/**
 * The + or − of a changed line, between its number and its text: colour alone
 * leaves added and removed lines alike for red-green colour blindness and in
 * forced colours. An unchanged line keeps the space, so text lines up. A
 * screen reader says the word; selecting the code leaves the sign out.
 */
const MARKS = {
  add: { sign: '+', label: 'Added' },
  del: { sign: '−', label: 'Removed' },
} as const

/** What the mark and the text's padding take from an unwrapped line's width. */
export const DIFF_LINE_INSET = '2rem'

export function DiffMark({ kind }: { kind: 'add' | 'del' | 'ctx' }) {
  const mark = kind === 'ctx' ? null : MARKS[kind]
  return (
    <span data-find-skip="" className="w-4 shrink-0 select-none py-0.5 text-right">
      {mark && <span role="img" aria-label={mark.label} data-diff-mark={kind}>{mark.sign}</span>}
    </span>
  )
}
