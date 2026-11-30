/**
 * What every sandboxed MCP Apps frame the app hosts shares: an MCP app
 * result in the transcript (``MCPAppResult``) and a plugin's dock panel
 * (``PluginPanelView``). The page runs in an origin of its own and talks to
 * the host only through postMessage (JSON-RPC, the MCP Apps protocol).
 */
import { JSONRPCMessageSchema } from '@modelcontextprotocol/core'
import type { CallToolResult, JSONRPCMessage, Transport, TransportSendOptions } from '@modelcontextprotocol/client'
import { frameKeyForwarderScript, frameKeymap } from '@/lib/keyboard/frames'
import { getPlatform } from '@/hooks/use-platform'

export const HOST_INFO = { name: 'OpenAgentd', version: '1.0.0' }
export const THEME_CHANGE_EVENT = 'oa-theme-change'
export const APP_STORAGE_NS = 'oa-mcp-app-storage'

export function currentTheme(): 'light' | 'dark' {
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light'
}

export function isWebUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * The frame's origin has no storage of its own, so the page gets stand-ins.
 * `localStorage` starts from what the backend kept for the app's server
 * (handed over in `__OA_APP_STORAGE__`) and tells the host about every
 * write, which the host passes on; `sessionStorage` lasts as long as the page.
 */
function storageShimScript(): string {
  return `<script>(function(){var kept=window.__OA_APP_STORAGE__||{};try{delete window.__OA_APP_STORAGE__}catch{}var LIMIT=5242880;function createStorage(seed,persist){var data=new Map(Object.entries(seed));function size(){var n=0;data.forEach(function(v,k){n+=k.length+v.length});return n}function tell(m){if(!persist)return;m.ns='${APP_STORAGE_NS}';m.v=1;try{parent.postMessage(m,'*')}catch{}}return{get length(){return data.size},key:function(index){return Array.from(data.keys())[index]||null},getItem:function(key){key=String(key);return data.has(key)?data.get(key):null},setItem:function(key,value){key=String(key);value=String(value);var old=data.get(key);data.set(key,value);if(size()>LIMIT){if(old===undefined)data.delete(key);else data.set(key,old);throw new DOMException('The quota has been exceeded.','QuotaExceededError')}tell({op:'set',key:key,value:value})},removeItem:function(key){key=String(key);if(data.delete(key))tell({op:'remove',key:key})},clear:function(){data.clear();tell({op:'clear'})}}}[['localStorage',kept,true],['sessionStorage',{},false]].forEach(function(s){try{void window[s[0]]}catch{Object.defineProperty(window,s[0],{value:createStorage(s[1],s[2]),configurable:true})}})})();</script>`
}

/** The host's own scripts for the app's page; they run before the app's. */
export function hostHeadScripts(): string {
  // Key presses stay in the frame: forward app shortcuts and Escape the app
  // did not use, so ⌘W and fullscreen Escape work while it has focus.
  const keys = `<script>${frameKeyForwarderScript(frameKeymap(getPlatform().os))}</script>`
  return `${storageShimScript()}${keys}`
}

export function errorToolResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] }
}

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export class DeferredPostMessageTransport implements Transport {
  private target: Window | null = null
  private closed = false
  private readonly queuedMessages: Array<{ message: JSONRPCMessage; options?: TransportSendOptions }> = []
  private readonly messageListener: (event: MessageEvent) => void
  private readonly getSource: () => MessageEventSource | null

  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: Transport['onmessage']
  sessionId?: string
  setProtocolVersion?: (version: string) => void

  constructor(getSource: () => MessageEventSource | null) {
    this.getSource = getSource
    this.messageListener = (event) => {
      const source = this.getSource()
      if (source && event.source !== source) return
      if (!source && event.origin !== 'null') return

      const parsed = JSONRPCMessageSchema.safeParse(event.data)
      if (parsed.success) {
        this.onmessage?.(parsed.data)
      } else if (event.data?.jsonrpc === '2.0') {
        this.onerror?.(new Error(`Invalid JSON-RPC message received: ${parsed.error.message}`))
      }
    }
  }

  async start(): Promise<void> {
    window.addEventListener('message', this.messageListener)
  }

  async send(message: JSONRPCMessage, options?: TransportSendOptions): Promise<void> {
    if (this.closed) return
    if (!this.target) {
      this.queuedMessages.push({ message, options })
      return
    }
    this.target.postMessage(message, '*')
  }

  setTarget(target: Window): void {
    this.target = target
    const queued = this.queuedMessages.splice(0)
    for (const item of queued) {
      void this.send(item.message, item.options)
    }
  }

  async close(): Promise<void> {
    this.closed = true
    this.queuedMessages.length = 0
    window.removeEventListener('message', this.messageListener)
    this.onclose?.()
  }
}
