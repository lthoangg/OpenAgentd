/**
 * Media a reply points at another site loads only after a click: the
 * placeholder names the real host, and the item stays loaded while the
 * chat is on screen. Workspace files, `data:` and this server's own
 * `/api/` URLs never reach the gate.
 */
import { afterEach, beforeAll, describe, expect, it } from 'bun:test'
import '@testing-library/jest-dom'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MarkdownBlock } from '@/utils/markdown'
import { resolveImageSrc } from '@/utils/media-src'
import { isRemoteMediaSrc, remoteMediaHost } from '@/utils/remote-media'
import { RemoteHtmlImage } from '@/components/media/RemoteMedia'
import { renderSafeHtml } from '@/utils/readme-html'
import { prefetchSurfaces } from '@/lib/lazy-surface'

// The viewer and notices load lazily; load them before the tests render.
beforeAll(async () => {
  await prefetchSurfaces()
})

afterEach(() => {
  cleanup()
  delete window.__OAD_API_BASE_URL__
  delete window.__OAD_TOKEN__
})

describe('isRemoteMediaSrc', () => {
  it('gates absolute http(s) and protocol-relative URLs', () => {
    expect(isRemoteMediaSrc('https://example.com/img.png')).toBe(true)
    expect(isRemoteMediaSrc('http://example.com/img.png')).toBe(true)
    expect(isRemoteMediaSrc('//cdn.example.com/a.png')).toBe(true)
  })

  it('leaves workspace files, data:, blob: and relative paths alone', () => {
    expect(isRemoteMediaSrc('chart.png')).toBe(false)
    expect(isRemoteMediaSrc('/api/agent/x/media/chart.png')).toBe(false)
    expect(isRemoteMediaSrc('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')).toBe(false)
    expect(isRemoteMediaSrc('blob:http://localhost/uuid')).toBe(false)
    expect(isRemoteMediaSrc(undefined)).toBe(false)
  })

  it('leaves this server\'s own /api/ URLs alone, whatever their address', () => {
    // A mobile client's API is an absolute address; the media proxy under
    // it is this server's own.
    window.__OAD_API_BASE_URL__ = 'http://192.168.1.5:8000/api'
    expect(isRemoteMediaSrc('http://192.168.1.5:8000/api/agent/x/media/chart.png')).toBe(false)
    expect(isRemoteMediaSrc('http://192.168.1.5:9000/api/agent/x/media/chart.png')).toBe(true)
    expect(isRemoteMediaSrc('https://example.com/api/agent/x/media/chart.png')).toBe(true)
  })
})

describe('remoteMediaHost', () => {
  it('shows the real host: no userinfo, no port, punycode for lookalikes', () => {
    expect(remoteMediaHost('https://example.com/a.png')).toBe('example.com')
    expect(remoteMediaHost('https://alice:pw@example.com:8443/a.png')).toBe('example.com')
    expect(remoteMediaHost('//cdn.example.com/a.png')).toBe('cdn.example.com')
    // A lookalike in another script is shown as the address really is.
    expect(remoteMediaHost('https://例え.テスト/a.png')).toBe('xn--r8jz45g.xn--zckzah')
    // A bidirectional override in a name cannot spoof the label: the URL
    // parser refuses those characters in a host, so none reaches it.
    expect(remoteMediaHost('https://ex\u202Eample.com/a.png')).toBeNull()
  })
})

describe('MarkdownBlock with media from another site', () => {
  it('shows a placeholder instead of loading, and loads the one item on click', () => {
    render(<MarkdownBlock content={'Here is the chart:\n\n![sales chart](https://example.com/chart.png)'} />)
    expect(screen.getByText('Image from example.com: sales chart')).toBeTruthy()
    expect(screen.queryByRole('img')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Load image' }))
    const img = screen.getByRole('img')
    expect(img.getAttribute('src')).toBe('https://example.com/chart.png')
    expect(img.getAttribute('alt')).toBe('sales chart')
  })

  it('names the video and loads it the same way', () => {
    render(<MarkdownBlock content={'![clip](https://example.com/clip.mp4)'} />)
    expect(screen.getByText('Video from example.com: clip')).toBeTruthy()
    expect(screen.queryByRole('img')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Load video' }))
    expect(document.querySelector('video')).toBeTruthy()
  })

  it('loads a workspace image and this server\'s /api/ URL as before', () => {
    const sid = '019d9777-ebc9-770e-8b8c-698c9baa5d50'
    render(<MarkdownBlock sessionId={sid} content={'![a](chart.png)\n\n![c](/api/agent/x/media/d.png)'} />)
    const imgs = screen.getAllByRole('img')
    expect(imgs).toHaveLength(2)
    expect(imgs[0].getAttribute('src')).toContain(`/api/agent/${sid}/media/chart.png`)
    expect(imgs[1].getAttribute('src')).toBe('/api/agent/x/media/d.png')
    expect(screen.queryByRole('button', { name: 'Load image' })).toBeNull()
  })

  it('keeps the loaded item while the reply keeps streaming', () => {
    const { rerender } = render(<MarkdownBlock content={'![a](https://example.com/streamed.png)'} />)
    fireEvent.click(screen.getByRole('button', { name: 'Load image' }))
    expect(screen.getByRole('img')).toBeTruthy()
    rerender(<MarkdownBlock content={'![a](https://example.com/streamed.png)\n\nand more text arrives'} />)
    expect(screen.getByRole('img')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Load image' })).toBeNull()
  })

  it('keeps the loaded item when the message is drawn again', () => {
    // The next message redraws the reply from the saved history.
    const reply = <MarkdownBlock content={'![a](https://example.com/redrawn.png)'} />
    const { unmount } = render(reply)
    fireEvent.click(screen.getByRole('button', { name: 'Load image' }))
    unmount()
    render(reply)
    expect(screen.getByRole('img').getAttribute('src')).toBe('https://example.com/redrawn.png')
    expect(screen.queryByRole('button', { name: 'Load image' })).toBeNull()
  })

  it('asks again when a loaded item comes to point at another address', () => {
    const { rerender } = render(<MarkdownBlock content={'![a](https://example.com/asked.png)'} />)
    fireEvent.click(screen.getByRole('button', { name: 'Load image' }))
    rerender(<MarkdownBlock content={'![a](https://other.example/asked.png)'} />)
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByText('Image from other.example: a')).toBeTruthy()
  })

  it('leaves resolveImageSrc passing remote URLs through: the gate is where they render', () => {
    expect(resolveImageSrc('https://example.com/img.png', undefined)).toBe('https://example.com/img.png')
  })
})

describe('raw HTML with media from another site (allowHtml)', () => {
  it('gates the img and drops a remote srcset candidate', () => {
    const nodes = renderSafeHtml('<img src="https://example.com/a.png" alt="logo"><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="><picture><source srcset="https://example.com/a.png 2x"><img src="local.png"></picture>', { resolveSrc: (s) => s, remoteImage: RemoteHtmlImage })
    render(<>{nodes}</>)
    // The remote <img> is the placeholder; the data: one loads at once.
    expect(screen.getByText('Image from example.com: logo')).toBeTruthy()
    const imgs = document.querySelectorAll('img')
    expect(imgs).toHaveLength(2)
    expect(imgs[0].getAttribute('src')).toMatch(/^data:image/)
    expect(imgs[1].getAttribute('src')).toBe('local.png')
    // The picture's remote candidate is dropped: nothing left to fetch.
    expect(document.querySelectorAll('source')).toHaveLength(0)
  })

  it('RemoteHtmlImage loads on click', () => {
    render(<RemoteHtmlImage src="https://example.com/logo.png" alt="logo" />)
    expect(screen.getByText('Image from example.com: logo')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Load image' }))
    expect(screen.getByRole('img').getAttribute('alt')).toBe('logo')
  })
})
