/**
 * design/redesign.md → Stage icons and words: file headers are text only.
 * A file, diff or attachment tab's toolbar names the file in words, with no
 * file-type icon before it.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (name: string) => readFileSync(fileURLToPath(new URL(`../../../components/WorkspacePanel/${name}`, import.meta.url)), 'utf8')

describe('file headers in the canvas', () => {
  for (const name of ['FilePreviewSubPanel.tsx', 'DiffTabView.tsx', 'AttachmentTabView.tsx']) {
    it(`${name} names the file with no file-type icon`, () => {
      expect(read(name)).not.toContain('FileTypeIcon')
    })
  }
})
