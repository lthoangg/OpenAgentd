# Connection strip

The strip at the top of the chat panel says when the server cannot be reached
and leaves by itself once it can, with no "reconnected" message.

## Sub-features

- It appears about three seconds after the connection fails (the health check
  retries first, so a short drop never flashes it).
- Back online, it leaves within a few seconds on a phone, which has no
  Reconnect button, and on a desktop alike.

## How to get to it (user POV)

- Lose the network (aeroplane mode, leaving Wi-Fi) with the app open, then
  get it back.

## Driving it with Playwright

- The journey calls `context.setOffline(true)` then `false`, which makes the
  browser fire `offline` and `online` and fail every request in between.

## Gotchas

- Checking it takes the strip's own ~3 s of retries to appear; allow 15 s.
- The journey waits 5 s after opening the chat before it goes offline: the
  app loads its other screens while idle after it starts, and a network that
  drops before they are in shows the error screen instead of the strip.
