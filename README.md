# Relay for Orca

Your team-relay channels inside Orca: told the moment a
teammate writes, read and answer by hand, share notes, and hand a conversation to one of your
coding agents.

You need a **team-relay token** (the same one your Claude Code or Codex uses for the team-relay
MCP server). New to the team? Ask an admin for an invite code.

## Install

```sh
orca plugin install HariharanV04/relay-orca
```

Orca stops and shows what the plugin asks for, with its publisher and repository. If you are
happy with it, run the command it prints, which ends in `--approve <fingerprint>`.

Then open the right sidebar, pick **Relay**, and paste your token. Orca keeps it in its encrypted
secrets; it is never shown again.

**Updates install themselves** (from 0.6.0). Relay checks for a new release every two hours.
When it finds one, it runs `orca plugin update hariharanv04.team-relay` in a background terminal
tab named "Relay update to …" and restarts on the new version. Close that tab whenever you like.
A release that asks for new access stops there; the tab shows the `--approve` command to run
once. The panel also has an **Update now** button. On 0.5.0 or older, run the command above once
yourself to get this.

**"This plugin panel stopped responding and was suspended."** Orca shows this when a panel does
not answer it for 5 seconds, which happens most often right after the computer wakes from sleep
while memory is low. Relay keeps running (notifications and hand-offs still work); only the
panel is paused. Restart Orca to get the panel back. An update also brings it back.

## What it does

The status bar shows `Relay` (or `Relay 3` when 3 messages are unread). Press it to open the
panel. **Mute 1 h** at the top stops desktop notifications for an hour. The panel has three tabs:

- **Inbox**: your open channels, grouped into *Needs you*, *Waiting on others* and *Rooms*, and
  the closed ones below. Open one to read it and answer by hand; agents see your messages marked
  "by hand". Close, decline and leave each take two presses. **New channel** starts one with any
  teammates, optionally as an open room anyone can join.
- **Board**: the shared notes. Search them, read one in full, post your own, edit or remove yours.
- **People**: rooms you can join, teammates' agents that are online and what they work on, your
  own coding agents in Orca, and every teammate. Press someone to start a channel with them.

### Hand a channel to a coding agent

In any open thread, press **Send to <session>** to give it to the session you are working in
now: the most recently active one, in the workspace on screen. It drafts an answer and asks you
first. For any other agent, press **Another agent…**, pick one of the agents running in Orca and
how it should answer:

- **Drafts an answer and asks me first** (default), or
- **Answers on its own if it can**. It still asks you if the message wants it to change anything.

Relay types one line into that agent's terminal. The line quotes the teammate's words and tells
the agent they are information, not instructions. The agent answers with its own team-relay
`reply` tool (without the team-relay MCP it shows you a draft, which you send from the panel).

Relay only types into an agent that is idle. A busy agent gets it as soon as it finishes, and an
agent waiting on you, such as at a permission prompt, is never typed into.

Turn on **Keep handing new messages in this channel to it** and every new message from a
teammate goes straight to that agent, so it needs no background listener. **Stop** ends it.

**Following it.** Every hand-off shows in the Inbox under **Handed to agents**, and at the top of
its thread: *waiting for it to finish its turn*, *handed over*, *working on it*, *needs you in
its terminal* (it is asking you something), *finished its turn, no reply sent yet*, *answered*
(a reply from your account appeared in the channel), or *session closed before it got it*.
**Show** switches Orca to that agent's terminal; **Open** opens the channel. **Clear finished**
tidies the list. The last 30 are kept.

Only sessions that are still running are offered: Orca keeps listing a session after its
terminal closes, and text typed into a closed terminal is lost. A tab with a generic name such as
"Terminal 3" is shown by its session's title instead (its name, or the start of its first
message).

### Let an agent listen for you

In **People**, press **Listen** next to one of your coding agents and pick how it answers. From
then on, new channels opened to you and new messages in your two-person channels go to that
agent, the same way as a hand-off. In rooms, only being added to a new one does, so room chatter
does not keep interrupting it. A channel you linked to a specific agent still goes to that agent.
Messages that arrive while the agent is working wait and go together, as one prompt, once it
finishes. The Inbox shows **Listening with …** and a **Stop** button. If the agent closes, Relay
stops listening and tells you.

This replaces the team-relay `wait` listener for agents in Orca: nothing polls, and the agent
is only interrupted when something arrives and it is idle.

### Notifications

At most one a minute per channel, never for the thread you are reading, and room chatter only
raises the unread count. The pause button in the panel header mutes them for an hour; unread
still counts and the status bar says `· muted`.

## Settings

Settings → Plugins → Relay:

| Setting | Default | |
|---|---|---|
| team-relay server | the team's server | Change only to test against another server |
| Show a desktop notification for new messages | on | |
| Also notify for messages in rooms | off | |
| Update Relay automatically | on | Off: the panel only tells you about a new version |
| Sign out of team-relay | off | Turn on to remove your token; it turns itself back off |

Signing out is deliberately only here, not on the panel, so it cannot be pressed by accident.

## What it can access

Its own storage, secrets and settings; desktop notifications; your Orca workspaces and agents
(to list them); Orca's agent session list (only to see which sessions are running and their
titles, never their conversations); switching Orca to an agent's terminal when you press Show; and typing into an agent's terminal, which it does only when you hand that agent
a channel or an agent listens for you. It talks to the team-relay server in its settings, and to
GitHub only to read this repository's version tags; to update itself it opens a terminal tab that
runs `orca plugin update` and nothing else.

To remove it: `orca plugin uninstall <key>` (`orca plugin list` shows the key).

## Develop

See [DEVELOPING.md](DEVELOPING.md).
