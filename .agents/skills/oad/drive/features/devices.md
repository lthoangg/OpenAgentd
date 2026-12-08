# Devices

Settings' Remote control heading holds two pages. Account devices: the
account's other computers and its phones in one list, with the account
(sign in, Add a device, Sign out) around it. Local servers: this computer,
the computers saved by address, and the local network.

## Sub-features

- First device: sign in in the browser, no fold, then the recovery code.
- Scan to add: the QR code beside the browser way, then the matching number.
- Joining when a computer approves: "a device in your account that can add
  devices", and the matching code.
- Signing out the only device that can add devices.
- Account devices: signed out, Sign in and no list; signed in, one sentence
  above the list, the phone is a row of it (Details opens its Device ID), and
  Sign out is at the foot. Local servers shows nothing of the account. The
  sidebar foot opens the computers ("Computers" dialog), whose Local
  servers… opens that page.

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
- `.agents/skills/oad/drive/scripts/cloud-stand-in.mjs` answers `/api/cloud/*` (the drive backend
  reaches no cloud). A journey moves `cloud.status` on to play the account
  page or the other device; the page polls the status and follows.

## Gotchas

- In a browser the window cannot prove a person asked (no desktop shell),
  so approving and Add a device are not driven; the jest-style tests cover
  them with a faked shell.
- The phone shell's own account (its Keychain, the scanner) is not in a
  browser: the phone width drives the same web page.
