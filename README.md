# Termflow

SSH client for macOS aimed at network work (Electron + React + xterm.js + ssh2).

## Run

```sh
npm install
npm run dev      # development, hot reload
npm run build    # production build into out/
```

## macOS app

```sh
npm run dist     # dist/Termflow-<version>-arm64.dmg (+ .zip), Apple Silicon
```

Open the `.dmg` and drag **Termflow** to Applications. Hosts, groups and saved passwords are the
same as in development (`~/Library/Application Support/Termflow/`).

- Signed with a Developer ID (hardened runtime) and notarized by Apple, so it opens on any Mac without a
  Gatekeeper warning. Building needs the "Developer ID Application" certificate in the Keychain and a
  notarytool profile: `xcrun notarytool store-credentials termflow-notary --apple-id … --team-id FHJV635JGF`.
- The first time it saves or reads a password, macOS asks to let Termflow use "Termflow Safe Storage" in the
  Keychain: choose **Always Allow**.
- Hardened package: Electron fuses disable running as Node, `NODE_OPTIONS`, `--inspect` and loading code
  outside the integrity-checked `app.asar`; the app also refuses `--remote-debugging-port`.
- `npm run test:dist` builds a test package (same packaging, debugging allowed) and runs the whole suite on it.
- Icon: `build/icon.png` and the dashboard logo `src/renderer/src/assets/logo.png`, both drawn by `python3 build/make-icon.py`.

## Tests

```sh
npm test         # build + Playwright end-to-end suite
```

The suite drives the real Electron app against an in-process fake SSH device
(`tests/helpers.ts`): password / keyboard-interactive / OTP / publickey / agent auth,
legacy-only algorithms (incl. IOS 12.2-style group1-sha1), host-key trust and change, security lockdown, session logs, 6 MB output,
resize, tabs, host CRUD, groups and dashboard, quick connect, the sidebar and local terminal tabs (`/bin/sh` via `TERMFLOW_LOCAL_SHELL`). Each test uses a fresh
temp data dir. `npm run test:dist` runs the same suite against a packaged app (see above).

Serial tests use `@serialport/binding-mock` (`TERMFLOW_SERIAL_MOCK=1`).

Not covered automatically: real network devices, real USB console cables and drivers, the first-time macOS Keychain
prompt, and agents configured only in a shell profile (e.g. 1Password).

## Where data is stored

`~/Library/Application Support/Termflow/` (button "Open data folder" in the app):

| File | Contents |
|---|---|
| `hosts.json` | host list — name, IP, port, user, group, auth method, key path. No secrets. |
| `groups.json` | group paths such as `Site A/Building 1` (so empty groups are kept) |
| `secrets.json` | passwords / key passphrases, encrypted with Electron `safeStorage` (key held in macOS Keychain) |
| `known_hosts.json` | trusted host-key fingerprints (`host:port` → SHA256) |
| `logs/ssh/`, `logs/console/` | plain-text session logs for SSH and console sessions with "Log session" on (owner-only, may contain device configs) |

Private keys are referenced by path (e.g. `~/.ssh/id_ed25519`), never copied.
Set `TERMFLOW_DATA_DIR` to use a different data directory.

## Features

- Dashboard (⌘0): summary tiles, quick connect, recent hosts, colour-coded group tiles you drill into (breadcrumb), grid or table view of hosts, filter with group path, ⋯ menus for hosts and groups
- Sidebar: one box to search or connect (`user@host:port`, ⌘K), folder tree with right-click / ⋯ menus (connect, edit, duplicate, delete, add subgroup, rename), keyboard navigation, collapse all
- Password, private key, and ssh-agent auth; keyboard-interactive (Cisco/Juniper/TACACS/RADIUS, OTP)
- Password is checked before a tab opens: a wrong one is reported in the dialog (one attempt per click, no AAA lockout), and a rejected saved password can be replaced right there
- Old devices just work, no setting: legacy algorithms (DH group14/gex/group1-sha1, aes-cbc/3des-cbc/blowfish/arcfour, ssh-dss, hmac-sha1-96/md5) are offered after the modern ones, so modern devices still negotiate modern crypto. Hosts that needed them get a `legacy` badge automatically
- Trust-on-first-use host key check, loud warning when a key changes
- Tabs (⌘1–9, ⌘W; drag one along the tab bar to reorder), keepalive every 15 s, Enter to reconnect
- Closing a tab (✕), a pane (✕ / ⌘W) or the app (⌘Q / the window's close button) while SSH, console or terminal sessions are still connected asks first and lists each one; ended sessions close without asking
- Split panes: several devices side by side in one tab, arranged any way you like
  - **Split button** (top right of the tab bar, ⌘T): search hosts or console ports, or type `user@host`; choose the side (Auto / ← → ↑ ↓, or ⌥ + arrow), Enter connects. On the Dashboard it opens a new tab instead
  - Each pane's header: split *that* pane, zoom it to fill the tab (⇧⌘↵; the others stay connected), move it to its own tab (⇱), close it
  - Drag a pane by its header, a tab, or a host from the sidebar onto any edge of a pane; drop a pane on the tab bar to give it its own tab; Esc cancels
  - Host menu → **Open in Split**, ⌥-click / ⌥↵ a host, ⌘D / ⌘⇧D split right / down with the same device, ⌥⌘ arrows move between panes, drag a divider to resize (double-click evens it out), Shell → Even Out Panes, ⌘W closes the focused pane
  - Panes keep their sessions through every layout change; a console port already open is greyed out
- Open text files (⌘O, or **Open file** on the dashboard): configs, logs, `.txt` or any other text, read-only in a tab that looks and works like a terminal (colours, find, text size, split beside a session); arrows, Space, Page Up / Down, Home and End scroll. Up to 5 MB. The dialog starts in the folder you last opened from
- Find in the terminal (⌘F, ⌘G / ⌘⇧G), with match count and match case
- Multi-line paste asks first and shows what will run; "Paste line by line" sends one line every 150 ms for slow consoles, with progress and Stop
- Text size ⌘+ / ⌘− and View → Terminal Font…, remembered
- ⌘-click opens http(s) links in the browser
- Session log to file with ANSI codes stripped
- Console (serial): detects USB console cables (callout `/dev/cu.*` devices, built-in Mac ports hidden) and notices when one is plugged in; quick connect at 9600 8N1 or any baud (also from the cable notice); saved console hosts (baud, data bits, parity, stop bits, flow control) that find the cable again by USB serial number if its path changes; a tab whose cable is pulled — or whose device's USB console port drops while it reboots — reconnects by itself with the same settings when the cable comes back (no "new cable" notice for it); Send Break (⌘B) for ROMMON / password recovery; session logs for saved console hosts and, with "Log session to file" in the Open console dialog, for quick sessions too (the choice is remembered for quick connects)

## Security

- Saved passwords / passphrases are encrypted with `safeStorage` (Keychain); if Keychain encryption is unavailable they are not saved at all, never stored in plain text. The renderer never receives a saved secret, only whether one exists.
- Data folder and logs are owner-only (`0700` folders, `0600` files).
- Electron: `contextIsolation`, `sandbox`, no Node in the page, strict CSP. The window can only show the app's own page (links, dropped files and redirects are blocked), `window.open` only hands `http(s)` links to the browser, and every IPC call is refused unless it comes from the app page's top frame. Web permissions are denied; DevTools are disabled in packaged builds.
- SSH: trust-on-first-use host keys with a loud warning when a key changes. Algorithm negotiation is covered by the key-exchange hash, so offering legacy algorithms last can't be used to downgrade a modern device.
- Session logs are plain text and contain whatever the device printed (e.g. `show run`); treat them like config backups.

## Next

SFTP, port forwarding / jump host, snippets, import from `~/.ssh/config`, Intel / universal build.

## License

[MIT](LICENSE)
