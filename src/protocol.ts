// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export {}

/** One push event from the account's Hub. No message text: the Hub never sends any. */
export type RelayEvent = {
  type: string
  channel: string
  id: number
  from: string
  turn: number
  at: number
}

export type RelayState = {
  signedIn: boolean
  account: string | null
  connection: 'connecting' | 'live' | 'offline' | 'refused' | 'signed-out'
  detail: string
  /** Unread across open channels, as the server counts it. */
  unread: number
  recent: RelayEvent[]
  server: string
  /** Toasts are off until this time (ms); 0 when not muted. Unread still counts. */
  mutedUntil: number
  /** This plugin's version, and a newer released one when there is one. */
  version: string
  latest: string | null
  /** When Relay last started updating itself to `latest` (ms), or 0. */
  updateStarted: number
  /** The agent that gets everything new for you (not room chatter), or null. */
  listener: AgentLink | null
}

export type People = {
  me: string
  windows: { address: string; account: string; slot: number; mine: boolean; project: string; label: string; presence: 'listening' | 'online' }[]
  /** live: online at all. inRelay: Relay open (Orca or a bridge). agent: a Claude Code or Codex
   *  window in touch with the relay recently. Older servers send only `live`. */
  accounts: { name: string; live: boolean; me: boolean; inRelay?: boolean; agent?: boolean }[]
  rooms: { name: string; topic: string; project: string; owner: string; people: number }[]
  /** Scopes your own windows use, newest first: the choices for a channel you open by hand. */
  scopes: string[]
}

export type NoteRow = {
  key: string; title: string; owner: string; project: string; preview: string; size: number
  revision: number; updatedAt: number; mine: boolean
}

export type Note = {
  key: string; title: string; owner: string; project: string; text: string; revision: number
  createdAt: number; updatedAt: number; mine: boolean
}

/** A row of GET /api/channels (server src/api.js). */
export type ChannelRow = {
  name: string
  topic: string
  status: string
  turn: number
  maxMessages: number
  open: boolean
  owner: string
  project: string
  people: string[]
  room: boolean
  routedTo: string | null
  unread: number
  createdAt: number
  updatedAt: number
  last: { id: number; from: string; fromMe: boolean; kind: string; source: string; preview: string; at: number } | null
}

export type ThreadMessage = {
  id: number
  from: string
  account: string
  slot: number
  kind: string
  source: string
  text: string
  at: number
  mine: boolean
}

export type Thread = {
  channel: {
    name: string
    topic: string
    status: string
    turn: number
    maxMessages: number
    open: boolean
    owner: string
    project: string
    people: string[]
    room: boolean
    lastReadId: number
  }
  messages: ThreadMessage[]
  more: boolean
}

/** A coding agent running in an Orca terminal. */
export type OrcaAgent = {
  workspaceId: string
  workspace: string
  terminalId: string
  title: string
  agent: string
  state: 'working' | 'blocked' | 'waiting' | 'done'
  /** The session's own title (its name, or the start of its first message), when Orca has one. */
  session?: string
  /** The session you are most likely working in now: the most recently active one, in the
   *  workspace on screen when it has one. At most one agent has it. */
  current?: boolean
}

/** One channel given to one agent session, and how far it got. */
export type HandoffStatus = 'queued' | 'sent' | 'working' | 'needs-you' | 'done' | 'answered' | 'gone' | 'silent'
export type Handoff = {
  channel: string
  terminalId: string
  workspaceId: string
  title: string
  agent: string
  mode: 'ask' | 'auto'
  /** When it was handed over, and when its status last changed (ms). */
  at: number
  updated: number
  status: HandoffStatus
}

/** ask: the agent drafts and waits for your OK. auto: it answers on its own if it can. */
export type HandMode = 'ask' | 'auto'

/** A channel whose new messages go straight to one agent. */
export type AgentLink = { terminalId: string; workspaceId: string; title: string; agent: string; mode: HandMode }

declare module 'orca' {
  interface PluginRequests {
    'relay.state': { output: RelayState }
    /** Checks the token against the server, then keeps it in Orca's encrypted secrets. */
    'relay.signIn': { input: { token: string }; output: RelayState }
    'relay.markRead': { output: RelayState }
    'relay.reconnect': { output: RelayState }
    'relay.channels': { input: { state: 'open' | 'closed' }; output: { channels: ChannelRow[] } }
    'relay.thread': { input: { name: string; before?: number }; output: Thread }
    'relay.read': { input: { name: string }; output: { lastReadId: number } }
    'relay.reply': { input: { name: string; text: string }; output: { id: number; turn: number; closed: boolean } }
    'relay.close': { input: { name: string; decline?: boolean; reason?: string }; output: { status: string } }
    'relay.leave': { input: { name: string }; output: { status: string } }
    'relay.join': { input: { name: string }; output: { status: string } }
    'relay.open': {
      input: { to: string[]; topic: string; text: string; scope: string; open: boolean }
      output: { name: string }
    }
    'relay.people': { output: People }
    'relay.notes': { input: { search?: string; owner?: string }; output: { notes: NoteRow[] } }
    'relay.note': { input: { key: string }; output: Note }
    'relay.saveNote': { input: { key: string; title: string; text: string; project: string }; output: Note }
    'relay.removeNote': { input: { key: string }; output: { removed: boolean } }
    /** Mute toasts for this many minutes; 0 unmutes. */
    'relay.mute': { input: { minutes: number }; output: RelayState }
    'relay.agents': { output: { agents: OrcaAgent[] } }
    /** Types a short prompt about the channel into the agent's terminal, now if it is idle,
     *  otherwise as soon as it is. `link` keeps doing it for every new message. */
    'relay.handTo': {
      input: { name: string; target: AgentLink; link: boolean }
      output: { sent: boolean; queued: boolean }
    }
    'relay.unlink': { input: { name: string }; output: { links: Record<string, AgentLink> } }
    'relay.links': { output: { links: Record<string, AgentLink>; queued: string[] } }
    /** What was handed to which session, newest first, and how far each got. */
    'relay.handoffs': { output: { handoffs: Handoff[] } }
    /** Forget the hand-offs that are finished (answered, done or gone). */
    'relay.clearHandoffs': { output: { handoffs: Handoff[] } }
    /** Show an agent's terminal in Orca. */
    'relay.focus': { input: { terminalId: string }; output: { focused: boolean } }
    /** Update Relay to the newest release now, in a background terminal. */
    'relay.updateNow': { output: RelayState }
    /** Make one agent your listener (null stops). */
    'relay.listen': { input: { target: AgentLink | null }; output: RelayState }
    /** The thread the person is looking at, so it is not also announced by a toast. */
    'relay.viewing': { input: { name: string | null }; output: { ok: boolean } }
  }
  interface PluginPanelEvents {
    'relay.changed': RelayState
    /** Something happened in one of your channels: refresh what shows it. */
    'relay.activity': { type: string; channel: string }
    'relay.links': { links: Record<string, AgentLink>; queued: string[] }
    'relay.handoffs': { handoffs: Handoff[] }
  }
}
