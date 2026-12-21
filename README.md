# Relay (Orca plugin) — O0 spike

team-relay inside Orca. The worker (`src/worker.ts`) holds one live connection to your
account's Hub; every teammate message becomes `Relay 1` on the status bar and a desktop
notification. The panel (`src/panel.tsx`, right sidebar) signs you in and lists what arrived.
Design and later phases: [../design-orca.md](../design-orca.md).

## Load it into Orca (development folder)

```powershell
orca plugin dev load C:\Users\hariharan\Desktop\Something\jarvis\team-relay\orca-plugin
# Orca prints a fingerprint and the access it asks for; approve it:
orca plugin dev load C:\Users\hariharan\Desktop\Something\jarvis\team-relay\orca-plugin --approve <fingerprint>
```

Then open the right sidebar, pick **Relay**, and paste a team-relay token. Orca keeps it in its
encrypted secrets. Remove it with **Sign out**, and the plugin with `orca plugin dev unload <dir>`.

Access it asks for: its own storage, secrets and settings, and desktop notifications.

## Try it without touching the live relay

Point it at the local worker and the throwaway P0 members:

```powershell
cd ..                                   # team-relay
node scripts/p0-local.mjs setup
npm run dev                             # second terminal
node scripts/p0-local.mjs channel
node -e "console.log(require('./.p0/state.json').me)"   # the token to paste
```

In Orca: Settings → Plugins → Relay → **team-relay server** = `http://127.0.0.1:8787`, sign in
with that token, then `node scripts/p0-local.mjs send "hello"`. Set the server back afterwards.

## Develop

```sh
orca plugin validate .
orca plugin test .          # src/worker.test.ts over Orca's mock host, network faked
orca plugin check .         # renders the panel scenarios in src/panel.check.ts
orca plugin dev watch .     # load, stream logs, reload on save
orca plugin logs team-relay
```
