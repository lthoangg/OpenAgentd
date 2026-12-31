import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { LazyMotion } from 'framer-motion'
import './index.css'
import './highlights.css'
import App from './App.tsx'
import { AppErrorBoundary } from './components/AppErrorBoundary'
import { installDesktopAuth } from './api/auth'
import { enableSharedStreams } from './api/stream-hub'
import { backgroundSuspendsSockets } from './hooks/use-platform'
import { installAndroidBackButton } from './lib/back/back-button'
import { initBackgroundThrottle } from './lib/background-throttle'
import { installCleanCopy } from './lib/text/clean-copy'
import { installDesktopShell } from './lib/desktop-shell'
import { initTheme } from './lib/theme'
// Side effect: watches for a hardware keyboard from the first key (Settings asks later).
import './hooks/use-hardware-keyboard'
import { lockViewportZoomInApp } from './lib/mobile-app'
import { installSessionReadSync } from './stores/useUnreadStore'

// Install the desktop session token interceptor *before* any other module
// has a chance to capture a reference to the original `window.fetch`.
installDesktopAuth()
initBackgroundThrottle()
initTheme()
lockViewportZoomInApp()
installDesktopShell()
installSessionReadSync()
installCleanCopy()
installAndroidBackButton()
if (!backgroundSuspendsSockets()) enableSharedStreams()

// Animation features stay out of the startup bundle (`motion-features.ts`).
const loadMotionFeatures = () => import('./motion-features').then((module) => module.default)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <LazyMotion features={loadMotionFeatures}>
        <App />
      </LazyMotion>
    </AppErrorBoundary>
  </StrictMode>,
)
