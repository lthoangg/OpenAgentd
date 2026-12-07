import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'

import { EditorSubHeader } from '@/components/settings/EditorSubHeader'
import { PAGE_BODY, TEXT } from '@/components/settings/tokens'

afterEach(cleanup)

function renderHeader(props: Partial<Parameters<typeof EditorSubHeader>[0]> = {}) {
  return render(
    <EditorSubHeader
      name="code-reviewer"
      path="~/.openagentd/skills/code-reviewer/SKILL.md"
      kind="skill"
      dirty
      invalid={false}
      saving={false}
      mode="form"
      onModeChange={() => {}}
      onBack={() => {}}
      {...props}
    />,
  )
}

describe('EditorSubHeader — phone layout', () => {
  it('moves the Form/Source switch to its own row below sm, leaving the name the width', () => {
    const { container } = renderHeader()
    const header = container.querySelector('header') as HTMLElement
    expect(header.className).toContain('max-sm:flex-wrap')
    const tabs = screen.getByRole('tab', { name: 'Form' }).closest('[data-editor-mode]') as HTMLElement
    expect(tabs.className).toContain('max-sm:order-last')
    expect(tabs.className).toContain('max-sm:w-full')
  })

})

describe('EditorSubHeader — a page header like the others', () => {
  it('names the item in the page title, in the page column', () => {
    const { container } = renderHeader()
    const title = screen.getByRole('heading', { level: 1, name: 'code-reviewer' })
    for (const token of TEXT.pageTitle.split(' ')) expect(title.className).toContain(token)
    expect((container.querySelector('header') as HTMLElement).className).toContain(PAGE_BODY)
  })

  it("goes back with the pages' own Back: the parent's name, quiet and small", () => {
    renderHeader({ kind: 'mcp' })
    const back = screen.getByRole('button', { name: 'Back to Connectors' })
    expect(back.textContent).toBe('Connectors')
    expect(back.getAttribute('data-variant')).toBe('quiet')
  })
})

describe('EditorSubHeader — one way to save', () => {
  it('has no Save of its own: the editor saves with the SaveBar under its form', () => {
    renderHeader()
    expect(screen.queryByRole('button', { name: /save|create/i })).toBeNull()
    expect(screen.getByRole('button', { name: 'Back to Skills' })).toBeTruthy()
  })

  it('still says why a save failed, or what to fix', () => {
    const failed = renderHeader({ error: 'disk is full' })
    expect(screen.getByRole('alert').textContent).toContain("Couldn't save")
    expect(screen.getByRole('alert').textContent).toContain('disk is full')
    failed.unmount()

    renderHeader({ invalid: true, validationHint: 'name is required' })
    expect(screen.getByRole('alert').textContent).toContain('Fix this to save')
    expect(screen.getByRole('alert').textContent).toContain('name is required')
  })
})
