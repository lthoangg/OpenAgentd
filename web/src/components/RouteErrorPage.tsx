/**
 * The router's page for an error in a route (``defaultErrorComponent``), in
 * the app's words and buttons rather than the router's built-in box: Try
 * again renders the route afresh, Reload restarts the app.
 */
import { Button } from '@/components/ui/button'
import { ErrorDetails } from '@/components/ui/error-details'
import { Splash } from '@/components/ui/splash'
import { CopyErrorButton, errorOf } from '@/components/ErrorNotice'

export function RouteErrorPage({ error, reset }: { error: unknown; reset: () => void }) {
  const err = errorOf(error)
  return (
    <Splash
      tone="alert"
      title="Something went wrong"
      message="This screen hit an unexpected error."
      actions={(
        <>
          <Button variant="primary" onClick={reset}>Retry</Button>
          <Button variant="quiet" onClick={() => window.location.reload()}>Reload page</Button>
          <CopyErrorButton error={err} />
        </>
      )}
    >
      <ErrorDetails of="this screen" error={err.message} className="flex flex-col items-center" />
    </Splash>
  )
}
