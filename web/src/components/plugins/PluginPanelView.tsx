/**
 * A plugin's panel in the Review dock: the plugin's HTML page in a sandboxed
 * frame, hosted like an MCP app (``mcp-app/host``). The page comes from the
 * backend by a single-use address, in an origin of its own under the policy
 * its manifest declares, so it can reach neither the app nor the API. Its
 * ``tools/call`` requests reach this plugin's own tools and nothing else; a
 * ``ui/message`` goes into the composer for the user to send.
 */
import { useEffect, useRef, useState } from 'react'
import { AppBridge } from '@modelcontextprotocol/ext-apps/app-bridge'
import type { CallToolResult } from '@modelcontextprotocol/client'
import { callPluginPanelTool, issuePluginPanelFrameUrl, issuePluginSettingsFrameUrl } from '@/api/client'
import { usePluginPanelStore } from '@/stores/usePluginPanelStore'
import { useFrameKeys } from '@/lib/keyboard/frames'
import { openExternalUrl } from '@/lib/open-external'
import { requestComposerInsert } from '@/lib/composer/composer-insert'
import {
  currentTheme,
  DeferredPostMessageTransport,
  errorToolResult,
  HOST_INFO,
  hostHeadScripts,
  isJsonObject,
  isWebUrl,
  THEME_CHANGE_EVENT,
} from '../mcp-app/host'

export interface PluginPanelViewProps {
  plugin: string
  panel: string
  title: string
  /** Changes when the plugin's contributions are read again (a reload): the page loads again. */
  version?: number
  /** `'settings'` loads the plugin's custom HTML settings page instead of a named panel. */
  mode?: 'panel' | 'settings'
}

/** The text of a ``ui/message`` request's content blocks. */
function messageText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => (isJsonObject(block) && block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .filter(Boolean)
    .join('\n\n')
}

export function PluginPanelView({ plugin, panel, title, version = 0, mode = 'panel' }: PluginPanelViewProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  useFrameKeys(iframeRef)
  const [error, setError] = useState<string | null>(null)
  const lastEvent = usePluginPanelStore((s) => s.lastEvent)

  // Forward live `ui.emit` events from this plugin into matching open panel frames.
  useEffect(() => {
    if (!lastEvent || lastEvent.plugin !== plugin || lastEvent.panel !== panel) return
    iframeRef.current?.contentWindow?.postMessage(
      { type: 'openagentd:plugin-event', event: lastEvent.event, payload: lastEvent.payload },
      '*',
    )
  }, [lastEvent, plugin, panel])

  useEffect(() => {
    const iframe = iframeRef.current
    if (!iframe) return undefined
    let cancelled = false
    setError(null)
    const bridge = new AppBridge(
      null,
      HOST_INFO,
      { openLinks: {}, logging: {}, serverTools: {}, message: { text: {} } },
      {
        hostContext: {
          theme: currentTheme(),
          platform: 'web',
          displayMode: 'inline',
          availableDisplayModes: ['inline'],
          containerDimensions: { height: iframe.clientHeight, width: iframe.clientWidth },
        },
      },
    )
    const syncTheme = () => bridge.setHostContext({ theme: currentTheme() })
    const observer = new MutationObserver(syncTheme)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    window.addEventListener(THEME_CHANGE_EVENT, syncTheme)

    bridge.onopenlink = async ({ url }) => {
      if (!isWebUrl(url)) return { isError: true }
      await openExternalUrl(url)
      return {}
    }
    bridge.onloggingmessage = ({ level, logger, data }) => {
      console.debug(`[plugin ${plugin}]`, level, logger, data)
    }
    bridge.onmessage = async ({ content }) => {
      const text = messageText(content)
      if (text) requestComposerInsert(text)
      return {}
    }
    bridge.oncalltool = async ({ name, arguments: args }): Promise<CallToolResult> => {
      if (args !== undefined && !isJsonObject(args)) return errorToolResult('Tool arguments must be a JSON object.')
      try {
        return (await callPluginPanelTool(plugin, name, args ?? {})) as CallToolResult
      } catch (exc) {
        return errorToolResult(exc instanceof Error ? exc.message : 'The tool call failed.')
      }
    }

    // No allow-same-origin: the page gets an origin of its own, without this
    // page's storage, API access or DOM.
    iframe.setAttribute('sandbox', 'allow-scripts allow-forms')
    const transport = new DeferredPostMessageTransport(() => iframe.contentWindow)
    const attachTarget = () => {
      if (iframe.contentWindow) transport.setTarget(iframe.contentWindow)
    }
    iframe.addEventListener('load', attachTarget)
    void (async () => {
      try {
        await bridge.connect(transport)
        const url = mode === 'settings'
          ? await issuePluginSettingsFrameUrl(plugin, hostHeadScripts())
          : await issuePluginPanelFrameUrl(plugin, panel, hostHeadScripts())
        if (cancelled) return
        iframe.src = url
        attachTarget()
      } catch (exc) {
        if (!cancelled) setError(exc instanceof Error ? exc.message : String(exc))
      }
    })()

    return () => {
      cancelled = true
      iframe.removeEventListener('load', attachTarget)
      window.removeEventListener(THEME_CHANGE_EVENT, syncTheme)
      observer.disconnect()
      void bridge.close().catch(() => undefined)
    }
  }, [plugin, panel, version, mode])

  return (
    <div className="flex h-full min-h-0 flex-col">
      {error && (
        <p role="alert" className="m-2 rounded-control bg-(--color-error-subtle) px-2 py-1 font-mono text-xs md:text-meta text-(--color-error)">
          {`The ${title} panel could not load: ${error}`}
        </p>
      )}
      <iframe ref={iframeRef} title={title} className="min-h-0 w-full flex-1 border-0 bg-(--bg-page)" />
    </div>
  )
}
