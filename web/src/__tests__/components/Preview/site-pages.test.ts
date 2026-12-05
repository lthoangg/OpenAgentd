/**
 * `SitePage`: the link between the desktop shell's native view of a site
 * and the server. The shell (`invoke`, its events) and the server (`fetch`)
 * are stand-ins here.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'

type Listener = (event: { payload: unknown }) => void
let invoked: { command: string; args: Record<string, unknown> | undefined }[] = []
let refuseRun: string | null = null
let listeners: Listener[] = []

mock.module('@tauri-apps/api/core', () => ({
  invoke: async (command: string, args?: Record<string, unknown>) => {
    invoked.push({ command, args })
    if (command === 'browser_view_run' && refuseRun) throw new Error(refuseRun)
    return undefined
  },
}))
mock.module('@tauri-apps/api/event', () => ({
  listen: async (_name: string, handler: Listener) => {
    listeners.push(handler)
    return () => {
      listeners = listeners.filter((l) => l !== handler)
    }
  },
}))

import { browserViewId } from '@/lib/browser-view'
import { TAKEN_NOTICE, outOfSightFrame, sitePage, siteTiming } from '@/components/Preview/site-pages'

const ORIGIN = 'https://shop.example'
const originalFetch = globalThis.fetch
/** Commands the server hands out, one per poll; with none a poll waits until the page lets go. */
let commands: { id: string; command: Record<string, unknown> }[] = []
let replies: Record<string, unknown>[] = []
let reported: string[] = []
let consoles: unknown[] = []
let opened: unknown[] = []
let workspaceCount = 0
/** Another window's page drives the preview (and is at this address): the server refuses this one. */
let otherDrives: string | null = null
let claims: Record<string, unknown>[] = []
let released: string[] = []
/** Ends the waits for a command with the server's "another page drives". */
let endWaits: (() => void)[] = []
const taken = () => new Response(JSON.stringify({ detail: 'Another window drives this page.', url: otherDrives }), { status: 409 })

const settle = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms))
const emit = (id: string, event: Record<string, unknown>) => {
  for (const listener of listeners) listener({ payload: { id, ...event } })
}
const calls = (command: string) => invoked.filter((c) => c.command === command).map((c) => c.args)

beforeEach(() => {
  invoked = []
  refuseRun = null
  listeners = []
  commands = []
  replies = []
  reported = []
  consoles = []
  opened = []
  otherDrives = null
  claims = []
  released = []
  endWaits = []
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
    if (url.endsWith('/preview') && method === 'POST') {
      opened.push(body)
      return new Response(JSON.stringify({ id: 'p1', workspace: body.workspace, kind: 'site', target: ORIGIN, port: 0, origin: ORIGIN, path: '/', url: `${ORIGIN}/`, console_errors: 0 }))
    }
    if (url.includes('/preview/p1/driver')) {
      if (method === 'DELETE') released.push(url)
      else {
        claims.push(body)
        // A tab the user just brought up takes over, as the server lets it.
        if (otherDrives && !(body.shown && body.take)) return new Response(JSON.stringify({ detail: 'Another window drives this page.', url: otherDrives }), { status: 409 })
        otherDrives = null
      }
      return new Response(null, { status: 204 })
    }
    if (url.includes('/preview/p1/agent?driver=') && method === 'GET') {
      if (otherDrives) return new Response(JSON.stringify({ detail: 'Another window drives this page.', url: otherDrives }), { status: 409 })
      const next = commands.shift()
      if (next) return new Response(JSON.stringify(next))
      return new Promise<Response>((resolve, reject) => {
        endWaits.push(() => resolve(taken()))
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      })
    }
    if (url.endsWith('/preview/p1/agent')) replies.push(body)
    else if (url.endsWith('/preview/p1/page')) reported.push(String(body.url))
    else if (url.endsWith('/preview/p1/console')) consoles.push(body.entries)
    return new Response(null, { status: 204 })
  }) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

/** A page of its own workspace, so one test's view is not another's. */
function page(path = '/cart') {
  const workspace = `/code/site-pages-${++workspaceCount}`
  const p = sitePage(workspace, `${ORIGIN}${path}`)
  if (!p) throw new Error('not a site')
  return { p, workspace, viewId: browserViewId(workspace, ORIGIN) }
}

describe('SitePage', () => {
  it('shows a download, tells the agent where it went, and reveals only on request', async () => {
    const { p, viewId } = page()
    const release = p.retain()
    await p.open(`${ORIGIN}/keys`, null)
    await settle()
    emit(viewId, { kind: 'download-started', name: 'AuthKey_A.p8', path: '/Users/me/Downloads/AuthKey_A.p8' })
    await settle()
    expect(p.getState().download).toEqual({ name: 'AuthKey_A.p8', path: '/Users/me/Downloads/AuthKey_A.p8', status: 'downloading' })
    expect(p.getState().loading).toBe(false)
    emit(viewId, { kind: 'download-finished', name: 'AuthKey_A.p8', path: '/Users/me/Downloads/AuthKey_A.p8', ok: true, size: 257 })
    await settle()
    expect(p.getState().download).toEqual({ name: 'AuthKey_A.p8', path: '/Users/me/Downloads/AuthKey_A.p8', status: 'saved', size: 257 })
    const lines = consoles.flat() as { level: string; message: string }[]
    expect(lines.at(-1)?.message).toContain('Downloaded AuthKey_A.p8 to /Users/me/Downloads/AuthKey_A.p8 (257 B)')
    expect(lines.at(-1)?.level).toBe('info')
    expect(calls('browser_view_reveal_download')).toEqual([])
    await p.revealDownload()
    expect(calls('browser_view_reveal_download')).toEqual([{ id: viewId, path: '/Users/me/Downloads/AuthKey_A.p8' }])
    p.dismissDownload()
    expect(p.getState().download).toBeNull()
    release()
  })

  it('says a download failed, as an error the agent sees', async () => {
    const { p, viewId } = page()
    const release = p.retain()
    await p.open(`${ORIGIN}/keys`, null)
    await settle()
    emit(viewId, { kind: 'download-started', name: 'big.zip', path: '/d/big.zip' })
    emit(viewId, { kind: 'download-finished', name: '', path: '', ok: false })
    await settle()
    expect(p.getState().download).toEqual({ name: 'big.zip', path: '/d/big.zip', status: 'failed', size: undefined })
    const lines = consoles.flat() as { level: string; message: string }[]
    expect(lines.at(-1)).toMatchObject({ level: 'error' })
    release()
  })

  it('opens a link of another app only when the user says so', async () => {
    const { p, viewId } = page()
    const release = p.retain()
    await p.open(`${ORIGIN}/`, null)
    await settle()
    emit(viewId, { kind: 'app-link', url: 'mailto:help@shop.example' })
    await settle()
    expect(p.getState().appLink).toBe('mailto:help@shop.example')
    expect(calls('browser_view_open_app_link')).toEqual([])
    await p.openAppLink()
    expect(calls('browser_view_open_app_link')).toEqual([{ id: viewId, url: 'mailto:help@shop.example' }])
    expect(p.getState().appLink).toBeNull()
    emit(viewId, { kind: 'app-link', url: 'vscode://file/x' })
    await settle()
    p.dismissAppLink()
    expect(p.getState().appLink).toBeNull()
    expect(calls('browser_view_open_app_link')).toHaveLength(1)
    release()
  })

  it("records the page's dialogs and their answers in the console", async () => {
    const { p, viewId } = page()
    const release = p.retain()
    await p.open(`${ORIGIN}/`, null)
    await settle()
    emit(viewId, { kind: 'dialog', dialog: 'confirm', message: 'Revoke key?', answer: 'OK', shown: true })
    emit(viewId, { kind: 'dialog', dialog: 'prompt', message: 'Name?', answer: null, shown: false })
    await settle()
    const lines = (consoles.flat() as { level: string; message: string }[]).map((l) => l.message)
    expect(lines).toContain('[OpenAgentd] The page showed confirm("Revoke key?"), answered: OK.')
    expect(lines).toContain('[OpenAgentd] The page showed prompt("Name?"), answered automatically because the page was out of sight: Cancel.')
    release()
  })

  it('is one page per workspace and site, and none for a local server', () => {
    const { p, workspace } = page()
    expect(sitePage(workspace, `${ORIGIN}/other`)).toBe(p)
    expect(sitePage('/code/elsewhere', `${ORIGIN}/cart`)).not.toBe(p)
    expect(sitePage(workspace, 'http://localhost:5173/')).toBeNull()
  })

  it('opens its view, registers with the server and reports where the page is', async () => {
    const { p, workspace, viewId } = page()
    const release = p.retain()
    await p.open(`${ORIGIN}/cart`, null)
    await settle()
    expect(calls('browser_view_open')).toEqual([{ id: viewId, url: `${ORIGIN}/cart`, frame: null }])
    expect(opened).toEqual([{ workspace, url: `${ORIGIN}/cart` }])
    expect(p.getState().previewId).toBe('p1')
    expect(reported).toEqual([`${ORIGIN}/cart`])
    emit(viewId, { kind: 'url', url: `${ORIGIN}/checkout` })
    emit('another-view', { kind: 'url', url: 'https://elsewhere.example/' })
    await settle()
    expect(p.getState().url).toBe(`${ORIGIN}/checkout`)
    expect(reported).toEqual([`${ORIGIN}/cart`, `${ORIGIN}/checkout`])
    release()
  })

  it("hands the agent's command to the view and the page's answer to the server", async () => {
    const { p, viewId } = page()
    commands = [{ id: 'c1', command: { action: 'snapshot', site: 'shop.example' } }]
    const release = p.retain()
    await p.open(`${ORIGIN}/cart`, null)
    await settle()
    expect(calls('browser_view_run')).toEqual([{ id: viewId, envelope: { id: 'c1', command: { action: 'snapshot', site: 'shop.example' } } }])
    emit(viewId, {
      kind: 'page',
      url: `${ORIGIN}/cart`,
      messages: [
        { ns: 'openagentd-preview', v: 1, type: 'agent-reply', reply: { id: 'c1', ok: true, result: { text: 'Page: /cart' } } },
        // A reply nobody asked for is not passed on.
        { ns: 'openagentd-preview', v: 1, type: 'agent-reply', reply: { id: 'forged', ok: true, result: { text: 'x' } } },
        { ns: 'openagentd-preview', v: 1, type: 'console', entries: [{ level: 'error', message: 'boom', url: '/cart', ts: 1 }] },
      ],
    })
    await settle()
    expect(replies).toEqual([{ id: 'c1', ok: true, result: { text: 'Page: /cart' } }])
    expect(p.getState().console.map((e) => e.message)).toEqual(['boom'])
    expect(consoles).toHaveLength(1)
    release()
  })

  it('answers for the view when it refuses a command', async () => {
    const { p } = page()
    refuseRun = 'The page is on evil.example now, not shop.example. Take a snapshot to continue there.'
    commands = [{ id: 'c2', command: { action: 'click', ref: 'e1', site: 'shop.example' } }]
    const release = p.retain()
    await p.open(`${ORIGIN}/cart`, null)
    await settle()
    expect(replies).toEqual([{ id: 'c2', ok: false, error: refuseRun }])
    release()
  })

  it('takes a navigation that follows a command for its answer', async () => {
    const { p, viewId } = page()
    commands = [{ id: 'c3', command: { action: 'click', ref: 'e1', site: 'shop.example' } }]
    const release = p.retain()
    await p.open(`${ORIGIN}/cart`, null)
    await settle()
    emit(viewId, { kind: 'load', phase: 'started', url: `${ORIGIN}/paid` })
    emit(viewId, { kind: 'load', phase: 'finished', url: `${ORIGIN}/paid` })
    await settle()
    expect(replies).toEqual([{ id: 'c3', ok: true, result: { text: `Done. The page went to ${ORIGIN}/paid.` } }])
    release()
  })

  it('says so when a page does not load, and keeps the address that was asked for', async () => {
    const { p, viewId } = page('/typo')
    const release = p.retain()
    await p.open(`${ORIGIN}/typo`, null)
    // (A copy out of sight loads once the server says this page drives.)
    await settle()
    emit(viewId, { kind: 'url', url: `${ORIGIN}/typo`, loading: true })
    expect(p.getState()).toMatchObject({ loading: true, error: null })
    // A view with no address at rest: its first page never arrived.
    emit(viewId, { kind: 'url', url: '', loading: false })
    expect(p.getState()).toMatchObject({ url: `${ORIGIN}/typo`, loading: false, error: 'shop.example could not be loaded. Check the address and your connection.' })
    // The next page that arrives clears it.
    emit(viewId, { kind: 'load', phase: 'started', url: `${ORIGIN}/cart` })
    expect(p.getState()).toMatchObject({ url: `${ORIGIN}/cart`, loading: true, error: null })
    release()
  })

  it('goes back to the page it has when a later address does not load', async () => {
    const { p, viewId } = page()
    const release = p.retain()
    await p.open(`${ORIGIN}/cart`, null)
    await settle()
    emit(viewId, { kind: 'load', phase: 'started', url: `${ORIGIN}/cart` })
    emit(viewId, { kind: 'load', phase: 'finished', url: `${ORIGIN}/cart` })
    emit(viewId, { kind: 'url', url: `${ORIGIN}/cart`, loading: false })
    expect(p.getState()).toMatchObject({ loading: false, error: null })
    await p.open(`${ORIGIN}/gone`, null)
    expect(p.getState()).toMatchObject({ url: `${ORIGIN}/gone`, loading: true })
    // The view is at rest where it was: the address it was sent to never arrived.
    emit(viewId, { kind: 'url', url: `${ORIGIN}/cart`, loading: false })
    expect(p.getState()).toMatchObject({ url: `${ORIGIN}/cart`, loading: false, error: 'shop.example could not be loaded. Check the address and your connection.' })
    release()
  })

  it('does not take a page that arrived while it was being sent for a failure', async () => {
    const { p, viewId } = page()
    const release = p.retain()
    // (The page hears the view from here on.)
    await settle()
    const opening = p.open(`${ORIGIN}/cart`, null)
    emit(viewId, { kind: 'load', phase: 'started', url: `${ORIGIN}/cart` })
    await opening
    emit(viewId, { kind: 'load', phase: 'finished', url: `${ORIGIN}/cart` })
    emit(viewId, { kind: 'url', url: `${ORIGIN}/cart`, loading: false })
    expect(p.getState()).toMatchObject({ loading: false, error: null })
    // An engine that does not say whether it is loading changes only the address.
    emit(viewId, { kind: 'url', url: `${ORIGIN}/cart#top` })
    expect(p.getState()).toMatchObject({ url: `${ORIGIN}/cart#top`, loading: false, error: null })
    release()
  })

  it("goes to an address of its site when the server says the agent opened it", async () => {
    const { p, viewId } = page()
    commands = [
      { id: 'g1', command: { action: 'goto', url: `${ORIGIN}/orders?page=2` } },
      { id: 'g2', command: { action: 'goto', url: 'https://elsewhere.example/' } },
      { id: 'g3', command: { action: 'goto', url: 'http://127.0.0.1:8000/api' } },
    ]
    const release = p.retain()
    await p.open(`${ORIGIN}/cart`, null)
    await settle(30)
    // The page never sees it: the shell navigates.
    expect(calls('browser_view_run')).toEqual([])
    expect(calls('browser_view_open').map((c) => c?.url)).toEqual([`${ORIGIN}/cart`, `${ORIGIN}/orders?page=2`])
    // (g1 answers once the shell took the navigation, after the two refusals.)
    expect([...replies].sort((a, b) => String(a.id).localeCompare(String(b.id)))).toEqual([
      { id: 'g1', ok: true, result: { text: 'Going there.' } },
      { id: 'g2', ok: false, error: 'That address is not a page of this site.' },
      { id: 'g3', ok: false, error: 'That address is not a page of this site.' },
    ])
    // The chat that shows the same open asks again a moment later: one navigation.
    await p.open(`${ORIGIN}/orders?page=2`, null)
    expect(calls('browser_view_open')).toHaveLength(2)
    emit(viewId, { kind: 'title', title: 'Orders' })
    expect(p.getState().title).toBe('Orders')
    release()
  })

  it('moves the view only when its place changes, zoom included', async () => {
    const { p, viewId } = page()
    const release = p.retain()
    const frame = { x: 0.5, y: 0.1, width: 0.5, height: 0.9 }
    await p.open(`${ORIGIN}/cart`, frame)
    p.place({ ...frame })
    p.place({ ...frame, zoom: 1 })
    await settle()
    expect(calls('browser_view_frame')).toEqual([])
    p.place({ ...frame, zoom: 0.5 })
    p.place(null)
    await settle()
    expect(calls('browser_view_frame')).toEqual([{ id: viewId, frame: { ...frame, zoom: 0.5 } }, { id: viewId, frame: null }])
    release()
  })

  it('lays a page out of sight at the size the agent asked for', async () => {
    const { p, viewId } = page()
    const release = p.retain()
    const phone = outOfSightFrame({ width: 390, height: 844 }, { width: 1000, height: 800 })
    p.layOutOutOfSight(phone)
    await p.open(`${ORIGIN}/cart`, null)
    await settle()
    expect(calls('browser_view_open')).toEqual([{ id: viewId, url: `${ORIGIN}/cart`, frame: phone }])
    // Another size moves the view, still out of sight.
    const wide = outOfSightFrame({ width: 844, height: 390 }, { width: 1000, height: 800 })
    p.layOutOutOfSight(wide)
    p.layOutOutOfSight(wide && { ...wide })
    await settle()
    expect(calls('browser_view_frame')).toEqual([{ id: viewId, frame: wide }])
    release()
  })

  it('lays a page out of sight where a tab shows it, once the tab hides it', async () => {
    const { p, viewId } = page()
    const release = p.retain()
    const frame = { x: 0.5, y: 0.1, width: 0.5, height: 0.9 }
    await p.open(`${ORIGIN}/cart`, frame)
    const phone = outOfSightFrame({ width: 390, height: 844 }, { width: 1000, height: 800 })
    // Shown in a tab: the tab's place wins.
    p.layOutOutOfSight(phone)
    await settle()
    expect(calls('browser_view_frame')).toEqual([])
    p.place(null)
    await settle()
    expect(calls('browser_view_frame')).toEqual([{ id: viewId, frame: phone }])
    release()
  })

  it('loads no copy out of sight while another window drives the page, and takes over where that page was', async () => {
    const { p, viewId } = page()
    otherDrives = `${ORIGIN}/orders/7`
    commands = [{ id: 'c9', command: { action: 'snapshot', site: 'shop.example' } }]
    const release = p.retain()
    await p.open(`${ORIGIN}/cart`, null)
    await settle()
    expect(claims[0]).toMatchObject({ shown: false, take: false })
    expect(calls('browser_view_open')).toEqual([])
    expect(calls('browser_view_run')).toEqual([])
    expect(reported).toEqual([])
    // The other window's page closed: this copy loads where it was, and gets the commands.
    otherDrives = null
    p.place(null)
    await new Promise((resolve) => setTimeout(resolve, 3100))
    expect(calls('browser_view_open')).toEqual([{ id: viewId, url: `${ORIGIN}/orders/7`, frame: null }])
    expect(calls('browser_view_run')).toHaveLength(1)
    release()
  }, 10_000)

  it('gives up its hidden view when a tab in another window takes the page', async () => {
    const { p, viewId } = page()
    const release = p.retain()
    await p.open(`${ORIGIN}/cart`, null)
    await settle()
    expect(calls('browser_view_open')).toHaveLength(1)
    // The server ends this page's wait for commands: another page drives.
    otherDrives = `${ORIGIN}/orders/7`
    for (const end of endWaits) end()
    await settle()
    expect(calls('browser_view_close')).toEqual([{ id: viewId }])
    expect(p.getState()).toMatchObject({ url: `${ORIGIN}/orders/7`, ready: false })
    release()
  })

  it('keeps a tab on screen when another window takes the page, says so, and drives again once the user brings it up', async () => {
    const { p, viewId } = page()
    const frame = { x: 0.5, y: 0.1, width: 0.5, height: 0.9 }
    const release = p.retain()
    await p.open(`${ORIGIN}/cart`, frame)
    await settle()
    expect(calls('browser_view_open')).toEqual([{ id: viewId, url: `${ORIGIN}/cart`, frame }])
    expect(reported).toEqual([`${ORIGIN}/cart`])
    // The user brought the site up in another window: that tab drives now.
    otherDrives = `${ORIGIN}/orders/7`
    for (const end of endWaits) end()
    await settle()
    // This tab shows its own page, where the user left it.
    expect(p.getState().notice).toBe(TAKEN_NOTICE)
    expect(p.getState().url).toBe(`${ORIGIN}/cart`)
    expect(calls('browser_view_close')).toEqual([])
    emit(viewId, { kind: 'page', url: `${ORIGIN}/cart`, messages: [{ ns: 'openagentd-preview', v: 1, type: 'console', entries: [{ level: 'error', message: 'boom', url: '/cart', ts: 1 }] }] })
    await settle()
    expect(consoles).toEqual([])
    // Out of sight and back (the user switched to this tab): it asks to take over.
    p.place(null)
    p.place(frame)
    await settle()
    expect(claims.at(-1)).toMatchObject({ shown: true, take: true })
    expect(p.getState().notice).toBeNull()
    expect(reported).toEqual([`${ORIGIN}/cart`, `${ORIGIN}/cart`])
    expect(calls('browser_view_close')).toEqual([])
    release()
  })

  it('lets a tab in another window take the page before a copy out of sight asks for it', async () => {
    siteTiming.hiddenClaimDelayMs = 60
    const { p } = page()
    const release = p.retain('copy')
    await p.open(`${ORIGIN}/cart`, null)
    await settle(30)
    expect(claims).toEqual([])
    expect(calls('browser_view_open')).toEqual([])
    // Meanwhile the other window's tab took it.
    otherDrives = `${ORIGIN}/cart`
    await settle(60)
    expect(claims).toHaveLength(1)
    expect(calls('browser_view_open')).toEqual([])
    release()
    siteTiming.hiddenClaimDelayMs = 1500
  })

  it('lets go of the page for other windows when it closes', async () => {
    const { p } = page()
    const release = p.retain()
    await p.open(`${ORIGIN}/cart`, null)
    await settle()
    const driver = String(claims[0]?.driver)
    release()
    await new Promise((resolve) => setTimeout(resolve, 3100))
    // (Pages of the tests before this one close in the same seconds.)
    expect(released.filter((url) => url.endsWith(`/preview/p1/driver?driver=${driver}`))).toHaveLength(1)
  }, 10_000)
})

describe('outOfSightFrame', () => {
  it('fits the device in the window, drawn smaller when larger, never shown', () => {
    expect(outOfSightFrame({ width: 390, height: 844 }, { width: 1000, height: 800 })).toEqual({ x: 0, y: 0, width: 0.36967, height: 1, zoom: 0.948, hidden: true })
    expect(outOfSightFrame({ width: 500, height: 400 }, { width: 1000, height: 800 })).toEqual({ x: 0, y: 0, width: 0.5, height: 0.5, hidden: true })
    // No device: the whole window, at its own size.
    expect(outOfSightFrame(null, { width: 1000, height: 800 })).toEqual({ x: 0, y: 0, width: 1, height: 1, hidden: true })
    expect(outOfSightFrame(null, { width: 0, height: 0 })).toBeNull()
  })
})
