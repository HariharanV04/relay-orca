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
  }
  interface PluginPanelEvents {
    'relay.changed': RelayState
    /** Something happened in one of your channels: refresh what shows it. */
    'relay.activity': { type: string; channel: string }
  }
}
