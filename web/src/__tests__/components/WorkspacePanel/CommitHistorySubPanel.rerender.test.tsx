import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render } from '@testing-library/react'

import * as realHelpers from '@/components/WorkspacePanel/diff-helpers'

// Each commit row formats its date once per render, so the call count is the
// number of rows that rendered. A long history on a phone froze for half a
// second on every page load or expand while all rows rendered again.
let rowRenders = 0
const realFormat = realHelpers.formatCommitTime
mock.module('@/components/WorkspacePanel/diff-helpers', () => ({
  ...realHelpers,
  formatCommitTime: (ts: number) => {
    rowRenders += 1
    return realFormat(ts)
  },
}))

const { CommitHistorySubPanel } = await import('@/components/WorkspacePanel/CommitHistorySubPanel')
type Props = import('@/components/WorkspacePanel/CommitHistorySubPanel').CommitHistorySubPanelProps
type GitCommit = import('@/api/types').GitCommit

afterEach(cleanup)

const commitAt = (i: number): GitCommit => ({
  sha: i.toString(16).padStart(40, '0'),
  short_sha: i.toString(16).padStart(7, '0'),
  author_name: 'A',
  author_email: 'a@example.com',
  timestamp: 1_800_000_000 + i,
  subject: `commit ${i}`,
})

const noop = () => {}
const base: Omit<Props, 'commits'> = {
  workspace: 'ws',
  gitHistory: { isLoading: false, isError: false, isFetchingNextPage: false, hasNextPage: false, fetchNextPage: async () => {} },
  expandedCommitSha: null,
  setExpandedCommitSha: noop,
  expandedCommitFiles: new Set(),
  setExpandedCommitFiles: noop,
  commitDiff: { isLoading: false, isError: false },
  commitChangedFiles: [],
  commitDiffSections: new Map(),
  commitsScrollRef: { current: null },
  openCommitTab: noop,
  mobile: true,
  setMobileCommitActions: noop,
  setDesktopCommitActions: noop,
  setMobileFileActions: noop,
  setDesktopFileActions: noop,
}

describe('CommitHistorySubPanel re-renders', () => {
  const page1 = Array.from({ length: 50 }, (_, i) => commitAt(i))
  const page2 = Array.from({ length: 50 }, (_, i) => commitAt(50 + i))

  it('renders only the new rows when the next page arrives', () => {
    const view = render(<CommitHistorySubPanel {...base} commits={page1} />)
    rowRenders = 0
    view.rerender(<CommitHistorySubPanel {...base} commits={[...page1, ...page2]} />)
    expect(rowRenders).toBe(50)
  })

  it('renders only the opened row when a commit expands', () => {
    const commits = [...page1, ...page2]
    const view = render(<CommitHistorySubPanel {...base} commits={commits} />)
    rowRenders = 0
    view.rerender(<CommitHistorySubPanel {...base} commits={commits} expandedCommitSha={commits[3].sha} />)
    expect(rowRenders).toBe(1)
  })

  it('re-renders only the open row when its changes load', () => {
    const commits = [...page1, ...page2]
    const opened = { ...base, commits, expandedCommitSha: commits[3].sha }
    const view = render(<CommitHistorySubPanel {...opened} commitDiff={{ isLoading: true, isError: false }} />)
    rowRenders = 0
    view.rerender(<CommitHistorySubPanel {...opened} commitDiff={{ isLoading: false, isError: false }} />)
    expect(rowRenders).toBe(1)
  })
})
