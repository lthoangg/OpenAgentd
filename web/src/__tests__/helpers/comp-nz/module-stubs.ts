/** Module factories for `mock.module`, shared by the component tests. */

/** `@/hooks/use-platform` as a desktop browser on Linux: not Tauri, no macOS overlay. */
export function linuxBrowserPlatform() {
  return {
    usePlatform: () => ({ isTauri: false, os: 'linux', isMacOverlay: false }),
    getPlatform: () => ({ isTauri: false, os: 'linux', isMacOverlay: false }),
  }
}

/** `@/lib/pdfjs-loader` serving a one-page PDF whose page renders nothing. */
export function onePagePdfjs() {
  return {
    loadPdfjs: async () => ({
      getDocument: () => ({
        promise: Promise.resolve({
          numPages: 1,
          getPage: async () => ({
            getViewport: ({ scale }: { scale: number }) => ({ width: 100 * scale, height: 140 * scale }),
            render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
          }),
        }),
      }),
    }),
  }
}

/** A `window.matchMedia` whose lists match when `matches(query)` is true and never change. */
export function fakeMatchMedia(matches: (query: string) => boolean): typeof window.matchMedia {
  return ((query: string) => ({
    matches: matches(query),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}

export type TauriHandler = (args?: Record<string, unknown>) => unknown
export type TauriCall = { command: string; args?: Record<string, unknown> }

/**
 * `@tauri-apps/api/core` whose `invoke` records each call in `calls()` and
 * answers from `handlers()`; a command with no handler throws. Both are read
 * per call, so a test may reassign its lists between tests.
 */
export function recordingInvoke(handlers: () => Record<string, TauriHandler>, calls: () => TauriCall[]) {
  return () => ({
    invoke: async (command: string, args?: Record<string, unknown>) => {
      calls().push({ command, args })
      const handler = handlers()[command]
      if (!handler) throw new Error(`unexpected command: ${command}`)
      return handler(args)
    },
  })
}
