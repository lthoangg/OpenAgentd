# The computer stops answering

A frozen server (SIGSTOP on its process) looks like a healthy connection:
the stream stays open and delivers nothing. A sent message says "Not sent
yet" on its own row within 5 s, and the connection strip shows within a
minute of the freeze (35 s of silence, then one health check that fails).
When the server resumes, the strip leaves by itself, the message's request
finishes, the reply arrives, and the mark goes — the message is stored
exactly once, because the app never resends.

The freeze is also the "connection really dead but not closed" case: the
kernel keeps the TCP connection open while no byte flows, so the feed that
had delivered bytes is treated as down at 35 s of silence whatever health
says. It reopens from the saved cursor when the server resumes; a final
step sends a second message to prove the reopened feed carries the app
again (the strip leaving already proves the global feed reopened — its
recheck runs on the feed's open).

## How to get to it (user POV)

- The computer running OpenAgentd stops responding (frozen process, hung
  disk, sleeping laptop with a dead link); send a message and watch.

## Driving it with Playwright

- `kill -STOP $(cat $DRIVE_DIR/api.pid)` freezes the drive's own backend;
  `kill -CONT` resumes it. The journey always resumes in a `finally`, even
  when a step fails.

## Gotchas

- The strip needs 35 s of silence plus one 5 s health check; allow 60 s.
- A phone reaches the computer through a relay that drops the server's
  pings: a feed that never delivered a byte beyond its headers is condemned
  only by a failed health check. A feed that DID deliver (this journey's
  read its resume frame) is dead at 35 s of silence whatever health says.
  The journey runs the same at both widths.
- While frozen, reconnect attempts queue behind the hung feed and settle
  on resume; do not assert an exact reconnect count.
