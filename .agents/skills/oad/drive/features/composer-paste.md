# Long paste as a chip

Paste a long log or file into the composer, check it, and send it.

## Sub-features

- A text paste of 40 or more lines (or 4,000 characters) becomes a
  "Pasted text, N lines" chip in the box, above its text; the text stays as it was.
- ⌘Z / Ctrl+Z right after puts the text in the box instead.
- The chip opens a peek (popover on desktop, bottom sheet on a phone) with
  the whole text to read or edit, "Put in the box" and "Done".
- On send the paste follows the typed text as a `<pasted-text lines chars>`
  block; the prompt shows a closed card under the bubble that opens in
  place to the text with Copy.

## How to get to it (user POV)

- **Desktop and phone:** paste into the message box (⌘V, or the phone's
  Paste). Click or tap the chip to look inside.

## Driving it with Playwright

- A browser will not paste for a script: the journey dispatches a
  `ClipboardEvent("paste")` with a `DataTransfer` on the box.

## Gotchas

- Multipart form posts turn line ends into CRLF: compare stored content
  after replacing `\r\n` with `\n`.
- The transcript remounts a prompt's bubble when its id changes from the
  optimistic `user-<time>` to the server's, after the send is accepted. The
  journey holds that POST back 1.5 s and checks the card after the reply, so
  a card that closes on the remount fails every run, not only a slow one.
- With the stub, a short question is its own title: the step checks the
  server's `title`, which must not hold the `<pasted-text` block.
