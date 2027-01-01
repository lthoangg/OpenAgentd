# Provider sign-in

Signing in to a provider with an account (ChatGPT, Copilot, Grok Build), in the
Settings page it was asked for on, or a task card in the notices column
anywhere else.

## How a user reaches it

- Settings → Models → a provider → **Connect**, **Add account** or **Reconnect**.
- A new session with no model: **Sign in** beside ChatGPT or GitHub Copilot.
- Back (in Settings), − or Escape folds it to one line; **Open** brings it back.
- **Cancel sign-in** is the only thing that ends the attempt.

## How the journey drives it

`provider-sign-in` starts from Settings, folds, closes Settings, reopens,
lets the attempt fail while folded, tries again and signs in. It then starts
one from a new session and cancels it.

## Gotchas

- No provider is asked. The journey runs its own login stream on this machine
  and sends `/api/auth/<provider>/login` to it, so nothing is stored and the
  provider still says Connect at the end.
- The sign-in page opens in a new tab (the stand-in's); the journey closes it.
