# Devices

Settings → Devices is the one home for connecting devices: which computer
this app uses, Remote control (the account), and the local network.

## Sub-features

- First device: sign in in the browser, no fold, then the recovery code.
- Scan to add: the QR code beside the browser way, then the matching number.
- Joining when a computer approves: "a device in your account that can add
  devices", and the matching code.
- Signing out the only device that can add devices.

## How to get to it (user POV)

- **Desktop:** Settings in the status bar → Devices (or ⌘K → Open Devices).
- **Phone:** Settings → Devices. In the phone app the account itself is the
  sheet on Computers; the Devices page opens it from its Remote control row.

## Driving it with Playwright

- Dialog "Settings", nav button "Devices", h1 "Devices", h2 "Remote control".
- `.agents/skills/oad/drive/scripts/cloud-stand-in.mjs` answers `/api/cloud/*` (the drive backend
  reaches no cloud). A journey moves `cloud.status` on to play the account
  page or the other device; the page polls the status and follows.

## Gotchas

- In a browser the window cannot prove a person asked (no desktop shell),
  so approving and Add a device are not driven; the jest-style tests cover
  them with a faked shell.
- The phone shell's own account (its Keychain, the scanner) is not in a
  browser: the phone width drives the same web page.
