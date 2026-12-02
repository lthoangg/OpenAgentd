import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

// Each file row draws one icon per render, so the call count is the number
// of file rows that rendered.
let fileRowRenders = 0
mock.module('@/components/FileTypeIcon', () => ({
  FileTypeIcon: () => {
    fileRowRenders += 1
    return null
  },
}))

const { CommitDetail } = await import('@/components/WorkspacePanel/CommitDetail')
type Props = import('@/components/WorkspacePanel/CommitDetail').CommitDetailProps
type ChangedFileInfo = import('@/components/WorkspacePanel/diff-helpers').ChangedFileInfo

afterEach(cleanup)

const filesOf = (n: number): ChangedFileInfo[] =>
  Array.from({ length: n }, (_, i) => ({ path: `src/file${String(i).padStart(4, '0')}.ts`, status: 'M', additions: 1, deletions: 1 }))

const noop = () => {}
function props(files: ChangedFileInfo[], expanded: Set<string> = new Set()): Props {
  return {
    commitDiff: { isLoading: false, isError: false },
    commitChangedFiles: files,
    commitDiffSections: new Map(),
    expandedCommitFiles: expanded,
    setExpandedCommitFiles: noop,
    mobile: false,
    setMobileFileActions: noop,
    setDesktopFileActions: noop,
  }
}

describe('CommitDetail with many files', () => {
  it('lists the first 100 files and offers the rest', () => {
    render(<CommitDetail {...props(filesOf(250))} />)
    expect(screen.getAllByRole('listitem')).toHaveLength(100)
    expect(screen.queryByText('src/file0100.ts')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Show 100 more files (150 not shown)' }))
    expect(screen.getAllByRole('listitem')).toHaveLength(200)
    fireEvent.click(screen.getByRole('button', { name: 'Show 50 more files (50 not shown)' }))
    expect(screen.getAllByRole('listitem')).toHaveLength(250)
    expect(screen.queryByRole('button', { name: /more files/ })).toBeNull()
  })

  it('shows no Show more button for a commit with up to 100 files', () => {
    render(<CommitDetail {...props(filesOf(100))} />)
    expect(screen.getAllByRole('listitem')).toHaveLength(100)
    expect(screen.queryByRole('button', { name: /more files/ })).toBeNull()
  })

  it('renders only the toggled file row when one file opens', () => {
    const files = filesOf(80)
    const view = render(<CommitDetail {...props(files)} />)
    fileRowRenders = 0
    view.rerender(<CommitDetail {...props(files, new Set([files[5].path]))} />)
    expect(fileRowRenders).toBe(1)
  })
})
