import { createRootRoute, createRoute, createRouter } from '@tanstack/react-router'
// zod/mini: the classic API would put all of zod in the startup bundle.
import * as z from 'zod/mini'
import { Root, NotFound } from './routes/__root'
import { AppLayout } from './routes/cockpit'
import { SchedulerPage } from './routes/scheduler'
import { SettingsPage } from './routes/settings'
import { TelemetryPage } from './routes/telemetry'
import { RouteErrorPage } from './components/RouteErrorPage'
import { warmSessionRoute } from './lib/session-prefetch-route'

const rootRoute = createRootRoute({
  component: Root,
  notFoundComponent: NotFound,
})

// Tauri's packaged asset URL may surface as /index.html before the root
// effect canonicalizes it. Render the app immediately instead of flashing the
// not-found screen on a first desktop launch.
const packagedIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/index.html',
  component: AppLayout,
})

// The one screen: / is a new session, /<id> a session. A pathless layout so
// switching sessions keeps the chat view mounted. `/?workspace=<path>` is a
// new-session draft in that folder; nothing is saved until its first message.
const appLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  component: AppLayout,
})
const newSessionSearchSchema = z.object({
  // A path that parses as JSON (a bare number) is not a folder: drop it.
  workspace: z.catch(z.optional(z.string().check(z.minLength(1))), undefined),
})
const newSessionRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/',
  validateSearch: (search) => newSessionSearchSchema.parse(search),
  component: () => null,
})
const sessionRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '$sessionId',
  // Not on a hovered link's preload: the sidebar decides when a hover is
  // intent (`lib/session-prefetch-row.ts`).
  loader: ({ params, cause }) => {
    if (cause === 'enter') warmSessionRoute(params.sessionId)
  },
  component: () => null,
})
// /sessions: the phone's root screen, the session list with chats pushed
// over it. A desktop or tablet has the list in its sidebar, so the layout
// sends it to / with the sidebar shown (routes/cockpit.tsx).
const sessionsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/sessions',
  component: () => null,
})
// /servers: the phone's bottom level, the saved servers, with Sessions (and
// a chat over it) pushed on top. Elsewhere the layout sends it to /.
// /dashboard: every running session across workspaces, in the main area
// (desktop and tablet). A phone has none: the layout sends it to /sessions.
const dashboardRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/dashboard',
  component: () => null,
})
const serversRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/servers',
  component: () => null,
})

const telemetrySearchSchema = z.object({
  days: z.optional(z.number()),
  traceId: z.optional(z.string()),
  session: z.optional(z.string()),
})

const schedulerSearchSchema = z.object({
  q: z.optional(z.string()),
  task: z.optional(z.string()),
})

// /telemetry — deep-link shim: opens the telemetry overlay, then /
const telemetryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/telemetry',
  validateSearch: (search) => telemetrySearchSchema.parse(search),
  component: TelemetryPage,
})

// /scheduler — standalone scheduler page (manage scheduled tasks)
const schedulerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/scheduler',
  validateSearch: (search) => schedulerSearchSchema.parse(search),
  component: SchedulerPage,
})

// /settings and /settings/<section> — deep-link shim: opens the Settings modal, then /
const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  component: SettingsPage,
})
const settingsSectionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/$section',
  component: SettingsPage,
})

const routeTree = rootRoute.addChildren([
  packagedIndexRoute,
  appLayoutRoute.addChildren([newSessionRoute, sessionsRoute, serversRoute, dashboardRoute, sessionRoute]),
  telemetryRoute,
  schedulerRoute,
  settingsRoute,
  settingsSectionRoute,
])

// A crash in a route shows the app's own error page, not the router's box.
export const router = createRouter({ routeTree, defaultPreload: 'intent', defaultErrorComponent: RouteErrorPage })

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
