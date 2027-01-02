# Devices

Settings' Remote control heading holds two pages. Account devices: the
account's other computers and its phones in one list, with the account
(sign in, Add a device, Sign out) around it. Local servers: this computer,
the computers saved by address, and the local network.

## Sub-features

- Setup is three steps, each under "Step 2 of 3" (Sign in → Add this device → Done):
  one card with Sign in, More options folded (Use as, recovery code, link).
- First device: Sign in waits for the browser (no QR code), then the
  recovery code (Download, Copy code, two groups typed back), then Done.
- Scan to add from `agentd remote login`: a phone scanned this computer,
  tap Add on the phone, then the matching number here.
- Joining an account with devices: "Approve on a device in your account",
  the matching code large, the recovery code the one fallback, then Done.
- Signing out the only device that can add devices.
- Add a device on a computer (`devices-add-phone`): the click opens the code
  to scan at once, in the page itself; "Get the app" swaps it for the QR code
  for the app's page and cancels the invitation, "Show a new code" asks for a
  fresh one. It stays while the window is hidden and goes on as one line when
  folded; Review device asks about the phone's Device ID, then Add.
- A device asks to join (`devices-join-request`, desktop app): one line, "A
  device wants to join your account"; Later hides it and the request stays in
  Account devices; Review device opens the matching code.
- The offer to add a phone (`devices-phone-offer`): one notice line after the
  first reply in the desktop app, while the account has no phone; its button
  opens the code to scan at once, and answered once it does not come back.
- Account devices: signed out, Sign in and no list; signed in, one sentence
  above the list, the phone is a row of it (Details opens its Device ID), and
  Sign out is at the foot. Local servers shows nothing of the account. The
  sidebar foot opens the computers ("Computers" dialog): groups "Connected
  to" (the one in use, alone), "Local servers" and, signed in on the
  desktop app, "Account devices"; its foot has Add by address (the form
  opens at the end of Local servers) and Local servers…, which opens that
  page.

## How to get to it (user POV)

- **Desktop:** Settings in the sidebar foot → Account devices or Local
  servers, under Remote control (or ⌘K → Open Account devices, Open Local
  servers). The sidebar foot's computer opens the list of computers.
- **Phone:** Settings → Account devices. In the phone app the account itself
  is the sheet on Computers; the page opens it from its Remote control row.

## Driving it with Playwright

- Dialog "Settings", nav button "Account devices", h1 "Account devices";
  signed out, h2 "Remote control" and no list. The list has no heading: its rows are
  `[data-server-row]`, and an account device that is not a computer is
  wrapped in `[data-device-row]` (a phone's line starts "Phone").
- A row's other actions are under "More actions for <name>": a sheet on
  touch (its Details button), a menu with a pointer. The Computers dialog's
  groups are `role="group"` named by their heading.
- `.agents/skills/oad/drive/scripts/cloud-stand-in.mjs` answers `/api/cloud/*` (the drive backend
  reaches no cloud). A journey moves `cloud.status` on to play the account
  page or the other device; the page polls the status and follows.

## Gotchas

- In a browser the window cannot prove a person asked (no desktop shell).
  `desktopShellStandIn` answers for it in `devices-add-phone`; Touch ID and
  the real shell are not driven, and neither is approving.
- In a browser "In use" holds "This server" (the page's own server)
  and the dialog has no Account devices group: the account rows need the
  desktop shell.
- The phone shell's own account (its Keychain, the scanner) is not in a
  browser: the phone width drives the same web page.
