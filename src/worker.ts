// Relay's worker: the only part that talks to team-relay. It keeps the token in Orca's
// encrypted secrets, holds one WebSocket to this account's Hub (design-v7.md section 3), and
// turns each push into an unread count on the status bar, a desktop notification and a post to
// open panels. Orca keeps it running while the plugin is enabled (it has a status bar item).
import type { OrcaWorkerApi } from 'orca/worker'
import type { RelayEvent, RelayState } from './protocol'

const DEFAULT_SERVER = 'https://team-relay.hariharanv040304.workers.dev'
const PING_MS = 30_000
const RECENT = 20

/** What the worker reaches outside Orca; tests replace it. */
export const net = {
  fetch: (url: string, init?: RequestInit): Promise<Response> => fetch(url, init),
  socket: (url: string): WebSocket => new WebSocket(url),
  setTimeout: (fn: () => void, ms: number): unknown => setTimeout(fn, ms),
  clearTimeout: (t: unknown): void => clearTimeout(t as ReturnType<typeof setTimeout>),
  setInterval: (fn: () => void, ms: number): unknown => setInterval(fn, ms),
  clearInterval: (t: unknown): void => clearInterval(t as ReturnType<typeof setInterval>)
}

type Live = {
  ws: WebSocket | null
  ping: unknown
  retry: unknown
  attempt: number
  generation: number
  state: RelayState
}

let live: Live | null = null

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const unread = await orca.storage.get('unread')
  const recent = await orca.storage.get('recent')
  live = {
    ws: null,
    ping: null,
    retry: null,
    attempt: 0,
    generation: 0,
    state: {
      signedIn: false,
      account: null,
      connection: 'signed-out',
      detail: '',
      unread: typeof unread === 'number' ? unread : 0,
      recent: Array.isArray(recent) ? (recent as unknown as RelayEvent[]) : [],
      server: DEFAULT_SERVER
    }
  }
  const L = live

  orca.panels.handle('relay.state', () => L.state)
  orca.panels.handle('relay.signIn', async ({ token }) => {
    const clean = String(token || '').trim()
    if (clean.length < 32) throw coded('invalid_params', 'That does not look like a team-relay token.')
    const server = await serverUrl(orca)
    const r = await net.fetch(`${server}/live/ticket`, { method: 'POST', headers: { Authorization: `Bearer ${clean}` } })
    if (r.status === 401) throw coded('invalid_params', 'team-relay refused this token.')
    if (!r.ok) throw coded('unavailable', `team-relay answered HTTP ${r.status}; try again.`)
    await orca.secrets.set('token', clean)
    await connect(orca, L)
    return L.state
  })
  orca.panels.handle('relay.signOut', async () => {
    await orca.secrets.delete('token')
    stop(L)
    await change(orca, L, { signedIn: false, account: null, connection: 'signed-out', detail: '' })
    return L.state
  })
  orca.panels.handle('relay.markRead', () => markRead(orca, L))
  orca.panels.handle('relay.reconnect', async () => {
    await connect(orca, L)
    return L.state
  })

  orca.commands.register('relay.open', async () => {
    try {
      await orca.host.call('commands.run', { action: 'sidebar.right.toggle' })
      return 'Relay is in the right sidebar.'
    } catch {
      return 'Open the right sidebar to see Relay.'
    }
  })
  orca.commands.register('relay.reconnect', async () => {
    await connect(orca, L)
    return `Relay: ${L.state.connection}`
  })
  orca.commands.register('relay.markRead', async () => {
    await markRead(orca, L)
    return 'Relay: all read.'
  })

  orca.settings.onDidChange((c) => {
    if (c.key === 'serverUrl') void connect(orca, L)
  })

  // Not awaited: activate returns at once and the connection comes up in the background.
  void connect(orca, L)
}

export function deactivate(): void {
  if (live) stop(live)
  live = null
}

async function serverUrl(orca: OrcaWorkerApi): Promise<string> {
  const v = await orca.settings.get('serverUrl')
  const s = typeof v === 'string' && /^https?:\/\//.test(v) ? v : DEFAULT_SERVER
  return s.replace(/\/+$/, '')
}

async function connect(orca: OrcaWorkerApi, L: Live): Promise<void> {
  stop(L)
  const gen = ++L.generation
  const server = await serverUrl(orca)
  const token = await orca.secrets.get('token')
  if (!token) {
    await change(orca, L, { signedIn: false, connection: 'signed-out', detail: 'Sign in in the Relay panel.', server })
    return
  }
  await change(orca, L, { signedIn: true, connection: 'connecting', detail: '', server })
  let url: string
  try {
    const r = await net.fetch(`${server}/live/ticket`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } })
    if (r.status === 401) {
      await change(orca, L, { connection: 'refused', detail: 'team-relay refused the stored token. Sign in again.' })
      return
    }
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const t = (await r.json()) as { url: string; account: string }
    url = `${t.url}&kind=orca`
    L.state.account = t.account
  } catch (e) {
    return retry(orca, L, gen, (e as Error).message)
  }
  if (gen !== L.generation) return

  let ws: WebSocket
  try {
    ws = net.socket(url)
  } catch (e) {
    return retry(orca, L, gen, (e as Error).message)
  }
  L.ws = ws
  ws.addEventListener('open', () => {
    if (gen !== L.generation) return
    L.attempt = 0
    L.ping = net.setInterval(() => {
      try {
        if (ws.readyState === 1) ws.send('ping')
      } catch {}
    }, PING_MS)
    void change(orca, L, { connection: 'live', detail: '' })
  })
  ws.addEventListener('message', (e: MessageEvent) => {
    if (gen !== L.generation || e.data === 'pong') return
    let ev: RelayEvent
    try {
      ev = JSON.parse(String(e.data))
    } catch {
      return
    }
    void onEvent(orca, L, ev)
  })
  ws.addEventListener('close', (e: CloseEvent) => {
    if (gen !== L.generation) return
    void retry(orca, L, gen, `closed (${e.code})`)
  })
  ws.addEventListener('error', () => {})
}

async function onEvent(orca: OrcaWorkerApi, L: Live, ev: RelayEvent): Promise<void> {
  if (ev.type === 'hello') {
    if (typeof (ev as unknown as { account?: string }).account === 'string') {
      L.state.account = (ev as unknown as { account: string }).account
    }
    return change(orca, L, {})
  }
  // A new channel to you, or a new message in one, is news; joins and closes are not (yet).
  if (ev.type !== 'message' && ev.type !== 'opened') return
  // Our own windows' and our own panel's messages are not news.
  const from = String(ev.from)
  const me = L.state.account
  if (me && (from === me || from.startsWith(`${me}-`))) return
  const item: RelayEvent = { type: ev.type, channel: ev.channel, id: ev.id, from: ev.from, turn: ev.turn, at: ev.at || Date.now() }
  const recent = [item, ...L.state.recent.filter((r) => r.id !== item.id)].slice(0, RECENT)
  const unread = L.state.unread + 1
  await orca.storage.set('recent', recent as never)
  await orca.storage.set('unread', unread)
  await change(orca, L, { recent, unread })
  if ((await orca.settings.get('notify')) !== false) {
    try {
      await orca.host.call('notifications.show', {
        title: `Relay · ${item.channel}`,
        body: `${ev.type === 'opened' ? 'New channel' : 'New message'} #${item.id} from ${item.from} (turn ${item.turn})`
      })
    } catch (e) {
      orca.log(`notification failed: ${(e as Error).message}`)
    }
  }
}

async function markRead(orca: OrcaWorkerApi, L: Live): Promise<RelayState> {
  await orca.storage.set('unread', 0)
  await change(orca, L, { unread: 0 })
  return L.state
}

function retry(orca: OrcaWorkerApi, L: Live, gen: number, why: string): Promise<void> {
  if (gen !== L.generation) return Promise.resolve()
  stopSocket(L)
  const delay = Math.min(60_000, 1000 * 2 ** L.attempt) + Math.floor(Math.random() * 500)
  L.attempt++
  L.retry = net.setTimeout(() => {
    if (gen === L.generation) void connect(orca, L)
  }, delay)
  return change(orca, L, { connection: 'offline', detail: `${why}; retrying in ${Math.round(delay / 1000)} s` })
}

function stopSocket(L: Live): void {
  if (L.ping) net.clearInterval(L.ping)
  L.ping = null
  const ws = L.ws
  L.ws = null
  if (ws) {
    try {
      ws.close(1000, 'relay')
    } catch {}
  }
}

function stop(L: Live): void {
  L.generation++
  if (L.retry) net.clearTimeout(L.retry)
  L.retry = null
  stopSocket(L)
}

async function change(orca: OrcaWorkerApi, L: Live, patch: Partial<RelayState>): Promise<void> {
  L.state = { ...L.state, ...patch }
  const s = L.state
  const text =
    s.connection === 'live' ? (s.unread ? `Relay ${s.unread}` : 'Relay')
      : s.connection === 'connecting' ? 'Relay …'
        : s.connection === 'signed-out' ? 'Relay · sign in'
          : 'Relay · offline'
  const tone = s.connection === 'live' ? (s.unread ? 'accent' : 'neutral') : s.connection === 'connecting' ? 'neutral' : 'warning'
  const last = s.recent.slice(0, 3).map((r) => `${r.channel} #${r.id} from ${r.from}`).join('\n')
  const tooltip = [s.account ? `team-relay as ${s.account}: ${s.connection}` : `team-relay: ${s.connection}`, s.detail, last]
    .filter(Boolean)
    .join('\n')
  try {
    await orca.host.call('statusBar.update', { id: 'relay', text, tone, tooltip, icon: 'bell' })
  } catch (e) {
    orca.log(`status bar: ${(e as Error).message}`)
  }
  orca.panels.post('relay.changed', s)
}

function coded(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}
