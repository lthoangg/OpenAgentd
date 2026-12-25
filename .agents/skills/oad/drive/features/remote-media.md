# Media from another site

An image, video or audio file a reply points at another website shows a
compact placeholder — "Image from example.com" with a **Load image** /
**Load video** / **Load audio** button, and the alt text when there is one — and loads only what
the person asks for, one item at a time. The host shown is the real one
(punycode for lookalikes, no userinfo). Workspace files, `data:`, `blob:`
and this server's own `/api/` URLs load as before.

## Sub-features

- The placeholder names the kind, the real host and the alt text.
- Nothing is fetched from the other host before the click.
- One click loads that one item; the keyboard loads it too.
- An address stays loaded until the page is reloaded, also when the next
  message redraws the reply; an item that changes address asks again.
- Markdown images, reference-style images, videos and audio (extension routing),
  raw HTML images (`allowHtml`) and a `<picture>`'s remote `srcset`
  candidate are all covered; a remote `srcset` candidate is dropped.

## How to get to it (user POV)

- A reply containing `![alt](https://other.example/a.png)` shows the
  placeholder in the transcript; "Load image" loads it.
- A reply containing `![alt](https://other.example/clip.mp4)` shows the
  video placeholder; "Load video" loads the player.

## Driving it with Playwright

- The stub echoes the prompt, so a prompt holding the markdown image is
  the reply's markdown image. The "other site" is `http://127.0.0.1:9` —
  a port nothing listens on, so a request that gets there is recorded
  (`page.on("request")`) but never answered.
- The placeholder's text is "Image from {host}: {alt}" / "Video from
  {host}: {alt}".

## Gotchas

- A loaded item whose URL fails shows the broken-image placeholder
  afterwards; the journey counts requests, not the loaded pixels.
- happy-dom errors on `data:` URIs, so the unit tests check `data:`
  passthrough through `isRemoteMediaSrc` rather than a rendered image.
