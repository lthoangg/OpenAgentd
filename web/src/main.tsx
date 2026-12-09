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
import { installAndroidBackButton } from './lib/back-button'
import { initBackgroundThrottle } from './lib/background-throttle'
import { installDesktopShell } from './lib/desktop-shell'
import { initTheme } from './lib/theme'
import { installSessionReadSync } from './stores/useUnreadStore'

// Install the desktop session token interceptor *before* any other module
// has a chance to capture a reference to the original `window.fetch`.
installDesktopAuth()
initBackgroundThrottle()
initTheme()
installDesktopShell()
installSessionReadSync()
installAndroidBackButton()
if (!backgroundSuspendsSockets()) enableSharedStreams()

// Animation features stay out of the startup bundle (`lib/motion-features`).
const loadMotionFeatures = () => import('./lib/motion-features').then((module) => module.default)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <LazyMotion features={loadMotionFeatures}>
        <App />
      </LazyMotion>
    </AppErrorBoundary>
  </StrictMode>,
)
