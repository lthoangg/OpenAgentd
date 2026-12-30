/** Audio a reply embeds as ``![title](file.m4a)`` gets a player, not a broken image. */
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { FileRefContext } from '@/components/FileRefLink'
import { MarkdownBlock } from '@/utils/markdown'

const media = '/api/agent/s1/media'
const audio = () => document.querySelector('audio')

afterEach(cleanup)

describe('audio in a reply', () => {
  for (const file of ['a.mp3', 'a.m4a', 'a.wav', 'a.ogg', 'a.oga', 'a.opus', 'a.flac', 'a.aac', 'a.weba', 'A.MP3', 'a.mp3?v=2']) {
    it(`plays ${file}`, () => {
      render(<MarkdownBlock content={`![Voice](out/${file})`} sessionId="s1" />)
      expect(audio()?.getAttribute('src')).toBe(`${media}/out/${file}`)
      expect(document.querySelector('img')).toBeNull()
    })
  }

  it('shows the title and file name, with controls, and never starts by itself', () => {
    render(<MarkdownBlock content="![New voice, 3:32](out/guide.m4a)" sessionId="s1" />)
    expect(screen.getByText('New voice, 3:32')).toBeTruthy()
    expect(screen.getByText('guide.m4a')).toBeTruthy()
    expect(screen.getByLabelText('New voice, 3:32')).toBe(audio()!)
    expect(audio()?.hasAttribute('controls')).toBe(true)
    expect(audio()?.hasAttribute('autoplay')).toBe(false)
  })

  it('plays a file named by its full path in the workspace', () => {
    render(
      <FileRefContext.Provider value={{ workspace: '/w/repo', canOpen: () => true, open: () => {} }}>
        <MarkdownBlock content="![Voice](/w/repo/out/a.m4a)" sessionId="s1" />
      </FileRefContext.Provider>,
    )
    expect(audio()?.getAttribute('src')).toBe(`${media}/out/a.m4a`)
  })

  it('keeps the same player while the reply streams on and when it ends', () => {
    const text = '![Voice](out/a.m4a)\n\n'
    const { rerender } = render(<MarkdownBlock content={text} sessionId="s1" isStreaming />)
    const player = audio()
    expect(player).not.toBeNull()
    rerender(<MarkdownBlock content={`${text}More words`} sessionId="s1" isStreaming />)
    rerender(<MarkdownBlock content={`${text}More words, done.\n\nEnd.`} sessionId="s1" />)
    expect(audio()).toBe(player)
  })

  it('says so when the file cannot load, and keeps the player through a passing error', () => {
    render(<MarkdownBlock content="![](out/gone.mp3)" sessionId="s1" />)
    const player = audio()!
    Object.defineProperty(player, 'NETWORK_NO_SOURCE', { value: 3 })
    Object.defineProperty(player, 'networkState', { value: 2, configurable: true })
    fireEvent.error(player)
    expect(audio()).toBe(player)
    Object.defineProperty(player, 'networkState', { value: 3 })
    fireEvent.error(player)
    expect(audio()).toBeNull()
    expect(screen.getByText('Audio unavailable')).toBeTruthy()
    expect(screen.getByText('gone.mp3')).toBeTruthy()
  })

  it('loads audio from another site only after a click', () => {
    render(<MarkdownBlock content="![Song](https://radio.example/song.mp3)" sessionId="s1" />)
    expect(audio()).toBeNull()
    expect(document.querySelector('img')).toBeNull()
    expect(screen.getByText('Audio from radio.example: Song')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Load audio' }))
    expect(audio()?.getAttribute('src')).toBe('https://radio.example/song.mp3')
  })
})
