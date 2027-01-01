// Global test setup — registers Happy DOM so React components can render.
import React from "react";
import { mock, afterEach, beforeEach, setDefaultTimeout } from "bun:test";
import { readFileSync } from "node:fs";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { menuBlink } from "@/components/ui/menu/_menu-blink";
import { setStrictMachines } from "@/utils/machine";
import { useTranscriptFoldStore } from "@/stores/useTranscriptFoldStore";

// A test may take 10 s (Bun's default is 5 s): the parallel run shares the
// machine with builds, and a component test that takes 1 s alone can take 6 s
// then. Set here because `bunfig.toml` has no key for it, and a `--timeout`
// flag would have to be on every command that runs tests.
setDefaultTimeout(10_000);

// Stub every material-icon-theme SVG `?url` import so Bun's module loader
// doesn't crash on them (Bun doesn't run Vite transforms). Each stub returns a
// predictable string that encodes the icon name — FileTypeIcon.test.tsx asserts
// on these strings, and all other tests just need a non-null value.
// The names are read from the icon map itself, so adding an icon there needs
// no change here.
const ICON_SOURCE = readFileSync(new URL("../utils/file-type-icon.ts", import.meta.url), "utf8");
const SVG_ICONS = new Set(
  Array.from(ICON_SOURCE.matchAll(/material-icon-theme\/icons\/([\w-]+)\.svg(\?[\w&-]+)/g), (m) => `${m[1]}.svg${m[2]}`),
);
for (const file of SVG_ICONS) {
  mock.module(`material-icon-theme/icons/${file}`, () => ({
    default: `stub:${file.split("?")[0]}`,
  }))
}

// Stub framer-motion globally to eliminate animation loops and gesture overhead.
const motionCache = new Map<string, unknown>()
mock.module('framer-motion', () => ({
  AnimatePresence: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
  LayoutGroup: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
  LazyMotion: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
  domMax: {},
  m: new Proxy(
    {},
    {
      get: (_target, prop: string) => {
        if (!motionCache.has(prop)) {
          const Component = ({ children, ...props }: { children?: React.ReactNode; [key: string]: unknown }) => {
            const cleanProps: Record<string, unknown> = {}
            for (const [key, val] of Object.entries(props)) {
              if (
                !key.startsWith('while') &&
                !key.startsWith('animate') &&
                !key.startsWith('initial') &&
                !key.startsWith('exit') &&
                !key.startsWith('transition') &&
                !key.startsWith('variants') &&
                !key.startsWith('layout') &&
                !key.startsWith('drag') &&
                !key.startsWith('onDrag')
              ) {
                cleanProps[key] = val
              }
            }
            return React.createElement(prop, cleanProps, children)
          }
          motionCache.set(prop, Component)
        }
        return motionCache.get(prop)
      },
    },
  ),
  useDragControls: () => ({ start: () => {}, subscribe: () => () => {} }),
  useAnimation: () => ({ start: () => Promise.resolve(), stop: () => {}, set: () => {} }),
  useMotionValue: (v: unknown) => ({ get: () => v, set: () => {}, onChange: () => () => {} }),
  useTransform: () => 0,
  useSpring: (v: unknown) => ({ get: () => v, set: () => {} }),
  useReducedMotion: () => false,
}))

// Menu rows blink for ~110ms before they act (ui/menu/_menu-blink.ts). Off here so
// a click runs its action synchronously; ui/MenuBlink.test.tsx turns it on.
menuBlink.enabled = false;

// Stub TerminalView globally: it renders xterm DOM owned by the terminal
// store. Tests that need terminal behaviour use TerminalKeyBar directly,
// drive useTerminalStore, or mock the WS layer (@/api/terminal).
mock.module("@/components/Terminal/TerminalView", () => ({
  TerminalView: () => null,
}))

// Stub the xterm construction module globally: @xterm/xterm ships a CSS
// import Bun's test loader can't process. useTerminalStore (imported by
// panels app-wide) pulls this in transitively. Store tests override this
// with their own instrumented mock.
mock.module("@/components/Terminal/xterm-instance", () => ({
  createXterm: () => ({
    term: {
      write: () => {},
      dispose: () => {},
      focus: () => {},
      onData: () => {},
      open: () => {},
      scrollToBottom: () => {},
      options: {},
      rows: 24,
      cols: 80,
    },
    fit: { fit: () => {} },
  }),
}))

// Pass an explicit ``url`` so ``window.location.origin`` is a real origin
// instead of ``"null"`` (the about:blank default). This matters for any
// test that calls ``new URL("/api/x", window.location.origin)``,
// constructs a ``Request`` from a relative URL, or asserts on
// same-origin behaviour (e.g. auth interceptor, image lightbox).
// happy-dom 21 stopped loading iframe pages by default; the preview tests
// mount the inspector in a real iframe, so turn it back on.
GlobalRegistrator.register({ url: "http://localhost:5173/", settings: { enableIframePageLoading: true } });

// A failed `expect(node).toBe(other)` prints both values. Printed as plain
// objects, a Happy DOM node drags in its document and window: one failure
// took 4 s and built a 650 MB message, and inside `waitFor` every poll that
// missed paid that again (a 30 ms wait for focus ran 28 s in CI and failed).
// Nodes print as their opening tag instead.
Object.defineProperty(Node.prototype, Symbol.for("nodejs.util.inspect.custom"), {
  configurable: true,
  value(this: Node) {
    if (!(this instanceof Element)) return this.nodeName;
    const attributes = Array.from(this.attributes, (attribute) => ` ${attribute.name}="${attribute.value}"`).join("");
    return `<${this.localName}${attributes}>`.slice(0, 300);
  },
});

// The suite runs as an install that exists and shows Full detail, where every
// thinking trace and tool row is on screen. A new install starts in Simple;
// the tests of that clear this key and rehydrate useDisplayPrefsStore.
localStorage.setItem("oa.display.v1", JSON.stringify({ state: { transcriptStyle: "detailed", detailSeeded: true }, version: 0 }));

// The mouse starts away from the page's corner, where user-event hovers: a
// hover at the spot of the last key or press is a resting pointer and opens
// no hint (ui/tooltip).
beforeEach(() => {
  if (typeof window !== "undefined") window.dispatchEvent(new MouseEvent("pointermove", { screenX: 1, screenY: 1 }));
});

// Clean up DOM after each test to prevent test interference
afterEach(() => {
  // Clear all children from body
  if (typeof document !== "undefined" && document.body) {
    document.body.innerHTML = "";
  }
  // The Review panel remembers its tabs per session in localStorage; a test
  // that renders it for the same session id would otherwise start with the
  // previous test's tabs.
  if (typeof localStorage !== "undefined") localStorage.removeItem("oa.dockTabs.v1");
  // Folds the reader opened are remembered by key, and tests reuse block ids.
  useTranscriptFoldStore.setState({ open: new Set() });
});

// A move a machine's table does not list throws in tests (`utils/machine.ts`).
setStrictMachines(true);
