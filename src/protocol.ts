// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export {}

/** One push event from the account's Hub, as the panel shows it. No message text: the Hub
 *  never sends any (design-v7.md section 3). */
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
  /** connecting | live | offline | refused (token rejected) | signed-out */
  connection: 'connecting' | 'live' | 'offline' | 'refused' | 'signed-out'
  detail: string
  unread: number
  recent: RelayEvent[]
  server: string
}

declare module 'orca' {
  interface PluginRequests {
    'relay.state': { output: RelayState }
    /** Checks the token against the server, then keeps it in Orca's encrypted secrets. */
    'relay.signIn': { input: { token: string }; output: RelayState }
    'relay.signOut': { output: RelayState }
    'relay.markRead': { output: RelayState }
    'relay.reconnect': { output: RelayState }
  }
  interface PluginPanelEvents {
    'relay.changed': RelayState
  }
}
