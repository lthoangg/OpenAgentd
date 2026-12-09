# Opening a chat whose history does not come

A saved chat opens by loading its newest history page. When that request
fails (the connection dropped, or a gateway answered 502, 503 or 504), the
transcript says "Can't reach the server" with Retry instead of the empty
"Ask anything" state, which would pass the chat off as empty. An error the
server meant ("Couldn't load this chat") names it, with Retry too.

## Sub-features

- Retry loads the chat; so does a reconnect that reloads it.
- A chat already on screen whose reload fails keeps its transcript.
- New chat still opens a new chat while the failed one is shown.

## How to get to it (user POV)

- Open a chat while the server cannot answer, then Retry once it can.

## Driving it with Playwright

- The journey makes one chat through the API, then answers its
  `/agent/<id>/history` requests with 503 (`page.route`) to stand in for a
  gateway error, and lifts that before pressing Retry.

## Gotchas

- None yet.
