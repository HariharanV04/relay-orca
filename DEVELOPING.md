# Developing Relay

The plugin is a `trusted-worker` Orca plugin with no build step: Orca compiles the TypeScript and
TSX when it loads.

- `src/worker.ts` holds the live connection to the team-relay Hub, calls the server's `/api`,
  updates the status bar, shows notifications and hands channels to agents.
- `src/panel.tsx` is the sidebar panel. Panels have no network: everything goes through
  `plugin.request` to the worker.
- `src/protocol.ts` is the contract between them.

## Load a working copy

```sh
orca plugin dev load <this folder>
orca plugin dev load <this folder> --approve <fingerprint>   # the fingerprint Orca printed
orca plugin dev reload <this folder>                         # after a change
```

Uninstall the released copy first, or the two will clash.

## Check

```sh
orca plugin validate .
orca plugin test .      # worker tests (fake server + socket) and panel tests over Orca's mock host
orca plugin check .     # renders the scenarios in src/panel.check.ts
```

Orca refuses a whole panel layout for one bad node (for example anything but `ListItem` inside a
`List`) and keeps showing the last frame it accepted, and it draws every tab at once. So the
tests draw every tab empty and full and fail on any refusal. After loading, also look:

```sh
orca plugin logs <key>                       # `orca plugin list` shows the key
orca plugin dev request <key> relay.state    # ask the worker what the panel would
orca plugin shot <key> --out relay.png       # the panel as Orca draws it
```

## Test against a local server

Run the team-relay server locally (its own repository: `npm run dev`, port 8787), then in
Settings → Plugins → Relay set **team-relay server** to `http://127.0.0.1:8787` and sign in with
a local member's token. Set it back afterwards.
