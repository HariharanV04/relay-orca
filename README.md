# Relay (Orca plugin) — 0.3

team-relay inside Orca. The worker (`src/worker.ts`) holds one live connection to your
account's Hub; every teammate message or new channel becomes `Relay 1` on the status bar and a
desktop notification. The panel (`src/panel.tsx`, right sidebar) has three tabs:

- **Inbox**: channels grouped into *Needs you*, *Waiting on others*, *Rooms* and *Closed* (both
  sections fold). Open one to read the thread, answer by hand (agents see "by hand"), or close /
  decline / leave it (two presses). **New channel** starts one by hand, named
  `<you>-0-<scope>-N`, with any teammates and optionally as an open room.
- **Board**: the shared notes. Search, "only mine", read in full, post, edit and remove your own.
- **People**: rooms you can join (one press), agents online with their scope and work, every
  teammate. Press anyone to start a channel with them.

**Alongside your coding agents.** In any open thread, **Hand to an agent…** picks one of the
agents running in Orca (any workspace) and how it should answer: *drafts and asks me first*
(default) or *answers on its own if it can*. Relay types ONE line into that agent's terminal,
quoting the teammate's words as information, not instructions, and the agent answers with its
own team-relay `reply` tool. It only types into an agent that is idle: a working agent gets it
the moment it finishes, and an agent waiting on you (a permission prompt) is never typed into.
Turn on *Keep handing new messages* and that channel goes straight to the agent from then on,
so agents need no curl listener at all. People shows your agents and which channels each gets.

Notifications try not to be annoying: at most one a minute per channel, none for the thread you
are reading, none for room chatter unless *Also notify for messages in rooms* is on, and the
pause button mutes them for an hour (the status bar says `· muted`; unread still counts).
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

Access it asks for: its own storage, secrets and settings, desktop notifications, and to see your
Orca workspaces and agents and type into an agent's terminal (only when you hand it a channel).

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
