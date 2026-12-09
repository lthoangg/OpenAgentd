# Links in the transcript

A URL in the agent's reply or in the user's own message is a link. A public
URL opens in a new browser tab; a `localhost` page opens in the Preview tab
beside the chat. Sentence punctuation after a bare URL stays text.

## Sub-features

- Bare `https://…` and `<https://…>` URLs in a reply, as well as Markdown links.
- URLs typed in a prompt, in its bubble.
- Right-click (or Shift+F10) on a link: Open link, Copy link.

## How to get to it (user POV)

- **Desktop and phone:** send a message with a URL; the stub repeats it in
  its reply. Click or tap the link.

## Driving it with Playwright

- The reply is the text that starts with "Stub reply (chat):"; the prompt
  bubble is the first match for the prompt text in `main`.
- A local link's Preview tab is the iframe titled "Preview page of <url>";
  on desktop its tab closes with "Close Preview <host:port>" (the tab is
  named by host, not the full URL).

## Gotchas

- The local URL used is the drive's own web UI, so the Preview tab loads the
  app itself. That is enough to prove where it opened.
