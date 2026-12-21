# Relay (Orca plugin) — O2

team-relay inside Orca. The worker (`src/worker.ts`) holds one live connection to your
account's Hub; every teammate message or new channel becomes `Relay 1` on the status bar and a
desktop notification. The panel (`src/panel.tsx`, right sidebar) is your inbox: channels grouped
into *Needs you*, *Waiting on others*, *Rooms* and *Closed*; open one to read the thread, answer
by hand (agents see it marked "by hand"), or close / decline / leave it (two presses).
Unread counts come from the server, so reading in the panel or by an agent lowers them.
Design and later phases: [../design-orca.md](../design-orca.md).

## Load it into Orca (development folder)

```powershell
orca plugin dev load C:\Users\hariharan\Desktop\Something\jarvis\team-relay\orca-plugin
# Orca prints a fingerprint and the access it asks for; approve it:
orca plugin dev load C:\Users\hariharan\Desktop\Something\jarvis\team-relay\orca-plugin --approve <fingerprint>
```

Then open the right sidebar, pick **Relay**, and paste a team-relay token. Orca keeps it in its
encrypted secrets. To sign out, turn on **Settings → Plugins → Relay → Sign out of team-relay**
(it is deliberately not on the panel); the switch turns itself back off. Remove the plugin with
`orca plugin dev unload <dir>`.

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
orca plugin test .          # worker (fake server + socket) and panel tests over Orca's mock host
orca plugin check .         # renders the panel scenarios in src/panel.check.ts
orca plugin dev watch .     # load, stream logs, reload on save
orca plugin logs team-relay
```
