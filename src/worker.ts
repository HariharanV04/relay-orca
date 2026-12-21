// Relay's worker: the only part that talks to team-relay. It keeps the token in Orca's
// encrypted secrets, holds one WebSocket to this account's Hub (design-v7.md section 3), and
// turns each push into an unread count on the status bar, a desktop notification and a post to
// open panels. Orca keeps it running while the plugin is enabled (it has a status bar item).
import type { OrcaWorkerApi } from 'orca/worker'
import type { ChannelRow, RelayEvent, RelayState } from './protocol'

const DEFAULT_SERVER = 'https://team-relay.hariharanv040304.workers.dev'
const PING_MS = 30_000
const RECENT = 20
const TOAST_GAP_MS = 60_000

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
  /** One unread refresh at a time; a request during one runs it once more after. */
  refreshing: Promise<void> | null
  again: boolean
  /** The open channels as last fetched: tells a room from a two-person channel. */
  rows: ChannelRow[]
  /** The thread open in a visible panel, if any. */
  viewing: string | null
  /** Last toast per channel, so a busy channel makes one toast a minute, not one a message. */
  toasted: Map<string, number>
}

let live: Live | null = null

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const unread = await orca.storage.get('unread')
  const recent = await orca.storage.get('recent')
  const mutedUntil = await orca.storage.get('mutedUntil')
  live = {
    ws: null,
    ping: null,
    retry: null,
    attempt: 0,
    generation: 0,
    refreshing: null,
    again: false,
    rows: [],
    viewing: null,
    toasted: new Map(),
    state: {
      signedIn: false,
      account: null,
      connection: 'signed-out',
      detail: '',
      unread: typeof unread === 'number' ? unread : 0,
      recent: Array.isArray(recent) ? (recent as unknown as RelayEvent[]) : [],
      server: DEFAULT_SERVER,
      mutedUntil: typeof mutedUntil === 'number' && mutedUntil > Date.now() ? mutedUntil : 0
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
  orca.panels.handle('relay.markRead', () => markRead(orca, L))

  // O2: the panel's inbox and threads, through the server's JSON API (src/api.js there).
  orca.panels.handle('relay.channels', async ({ state }) => {
    const out = (await api(orca, L, 'GET', `/api/channels?state=${state === 'closed' ? 'closed' : 'open'}`)) as { channels: ChannelRow[] }
    if (state !== 'closed') {
      L.rows = out.channels
      await setUnread(orca, L, total(out.channels))
    }
    return out
  })
  orca.panels.handle('relay.thread', async ({ name, before }) => {
    const q = typeof before === 'number' ? `?before=${before}` : ''
    return api(orca, L, 'GET', `/api/channels/${encodeURIComponent(name)}${q}`) as never
  })
  orca.panels.handle('relay.read', async ({ name }) => {
    const out = (await api(orca, L, 'POST', `/api/channels/${encodeURIComponent(name)}/read`, {})) as { lastReadId: number }
    void refreshUnread(orca, L)
    return { lastReadId: out.lastReadId }
  })
  orca.panels.handle('relay.reply', async ({ name, text }) => {
    const out = (await api(orca, L, 'POST', `/api/channels/${encodeURIComponent(name)}/reply`, { text })) as {
      id: number; turn: number; closed: boolean
    }
    void refreshUnread(orca, L)
    return { id: out.id, turn: out.turn, closed: out.closed }
  })
  orca.panels.handle('relay.close', async ({ name, decline, reason }) => {
    const out = (await api(orca, L, 'POST', `/api/channels/${encodeURIComponent(name)}/close`, { decline: !!decline, reason: reason || '' })) as {
      status: string
    }
    void refreshUnread(orca, L)
    return { status: out.status }
  })
  orca.panels.handle('relay.join', async ({ name }) => {
    const out = (await api(orca, L, 'POST', `/api/channels/${encodeURIComponent(name)}/join`, {})) as { status: string }
    void refreshUnread(orca, L)
    return { status: out.status }
  })
  orca.panels.handle('relay.open', async (input) => {
    const out = (await api(orca, L, 'POST', '/api/channels', input)) as { name: string }
    void refreshUnread(orca, L)
    return { name: out.name }
  })
  orca.panels.handle('relay.people', async () => (await api(orca, L, 'GET', '/api/people')) as never)
  orca.panels.handle('relay.notes', async ({ search, owner }) => {
    const q = new URLSearchParams()
    if (search) q.set('search', search)
    if (owner) q.set('owner', owner)
    const qs = q.toString()
    return (await api(orca, L, 'GET', `/api/notes${qs ? `?${qs}` : ''}`)) as never
  })
  orca.panels.handle('relay.note', async ({ key }) => (await api(orca, L, 'GET', `/api/notes/${encodeURIComponent(key)}`)) as never)
  orca.panels.handle('relay.saveNote', async ({ key, title, text, project }) =>
    (await api(orca, L, 'PUT', `/api/notes/${encodeURIComponent(key)}`, { title, text, project })) as never)
  orca.panels.handle('relay.removeNote', async ({ key }) => {
    await api(orca, L, 'DELETE', `/api/notes/${encodeURIComponent(key)}`)
    return { removed: true }
  })
  orca.panels.handle('relay.mute', async ({ minutes }) => {
    const until = minutes > 0 ? Date.now() + Math.min(minutes, 24 * 60) * 60_000 : 0
    await orca.storage.set('mutedUntil', until)
    await change(orca, L, { mutedUntil: until })
    return L.state
  })
  orca.panels.handle('relay.viewing', ({ name }) => {
    L.viewing = name || null
    return { ok: true }
  })
  orca.panels.handle('relay.leave', async ({ name }) => {
    const out = (await api(orca, L, 'POST', `/api/channels/${encodeURIComponent(name)}/leave`, {})) as { status: string }
    void refreshUnread(orca, L)
    return { status: out.status }
  })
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
    if (c.key === 'signOut') void signOutIfAsked(orca, L)
  })

  // Signing out lives in Settings (a switch), not on the panel, so it cannot be hit by accident.
  if (await signOutIfAsked(orca, L)) return
  // Not awaited: activate returns at once and the connection comes up in the background.
  void connect(orca, L)
}

async function signOutIfAsked(orca: OrcaWorkerApi, L: Live): Promise<boolean> {
  if ((await orca.settings.get('signOut')) !== true) return false
  await orca.secrets.delete('token')
  stop(L)
  await orca.storage.set('unread', 0)
  await orca.storage.set('recent', [])
  await change(orca, L, { signedIn: false, account: null, connection: 'signed-out', detail: 'Signed out.', unread: 0, recent: [] })
  // Back off, so the switch is ready for next time and signing in again works.
  await orca.settings.set('signOut', false)
  return true
}

/** One call to the server's JSON API with the stored token. Errors reach the panel with a code. */
async function api(orca: OrcaWorkerApi, L: Live, method: string, path: string, body?: unknown): Promise<unknown> {
  const token = await orca.secrets.get('token')
  if (!token) throw coded('not_permitted', 'Sign in first.')
  let r: Response
  try {
    r = await net.fetch(`${await serverUrl(orca)}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
  } catch (e) {
    throw coded('unavailable', `Could not reach team-relay (${(e as Error).message}).`)
  }
  let data: { error?: string } = {}
  try {
    data = (await r.json()) as { error?: string }
  } catch {}
  if (r.status === 401) {
    await change(orca, L, { connection: 'refused', detail: 'team-relay refused the stored token. Sign in again.' })
    throw coded('not_permitted', 'team-relay refused the stored token.')
  }
  if (!r.ok) throw coded(r.status >= 500 ? 'unavailable' : 'invalid_params', data.error || `team-relay answered HTTP ${r.status}.`)
  return data
}

const total = (rows: ChannelRow[]): number => rows.reduce((n, c) => n + (c.unread || 0), 0)

async function setUnread(orca: OrcaWorkerApi, L: Live, unread: number): Promise<void> {
  if (unread === L.state.unread) return
  await orca.storage.set('unread', unread)
  await change(orca, L, { unread })
}

/** The server is the truth for unread: reading in the panel, or by an agent, lowers it. */
function refreshUnread(orca: OrcaWorkerApi, L: Live): Promise<void> {
  if (L.refreshing) {
    L.again = true
    return L.refreshing
  }
  L.refreshing = (async () => {
    do {
      L.again = false
      try {
        const out = (await api(orca, L, 'GET', '/api/channels?state=open')) as { channels: ChannelRow[] }
        L.rows = out.channels
        await setUnread(orca, L, total(out.channels))
      } catch (e) {
        orca.log(`unread refresh: ${(e as Error).message}`)
      }
    } while (L.again)
  })().finally(() => {
    L.refreshing = null
  })
  return L.refreshing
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
    void change(orca, L, { connection: 'live', detail: '' }).then(() => refreshUnread(orca, L))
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
    const account = (ev as unknown as { account?: string }).account
    if (typeof account === 'string') L.state.account = account
    return change(orca, L, {})
  }
  if (!['message', 'opened', 'joined', 'left', 'closed'].includes(ev.type)) return
  // Open panels refresh whatever shows this channel.
  orca.panels.post('relay.activity', { type: ev.type, channel: String(ev.channel) })
  const from = String(ev.from)
  const me = L.state.account
  const mine = !!me && (from === me || from.startsWith(`${me}-`))
  // Only a new channel to you, or a new message in one, from someone else, is news.
  if ((ev.type !== 'message' && ev.type !== 'opened') || mine) {
    void refreshUnread(orca, L)
    return
  }
  const item: RelayEvent = { type: ev.type, channel: ev.channel, id: ev.id, from: ev.from, turn: ev.turn, at: ev.at || Date.now() }
  const recent = [item, ...L.state.recent.filter((r) => r.id !== item.id)].slice(0, RECENT)
  await orca.storage.set('recent', recent as never)
  // The server's count, fetched now, also tells a room from a two-person channel.
  await change(orca, L, { recent })
  await refreshUnread(orca, L)
  if (await shouldToast(orca, L, item)) {
    L.toasted.set(item.channel, Date.now())
    const row = L.rows.find((r) => r.name === item.channel)
    try {
      await orca.host.call('notifications.show', {
        title: `Relay · ${row?.topic || item.channel}`,
        body: `${ev.type === 'opened' ? 'New channel' : 'New message'} from ${item.from}${row && row.unread > 1 ? ` · ${row.unread} unread` : ''}`
      })
    } catch (e) {
      orca.log(`notification failed: ${(e as Error).message}`)
    }
  }
}

/** Toasts only when they help: not muted, not the thread on screen, rooms only if asked for,
 *  and at most one a minute per channel. Unread and the status bar count everything. */
async function shouldToast(orca: OrcaWorkerApi, L: Live, ev: RelayEvent): Promise<boolean> {
  if ((await orca.settings.get('notify')) === false) return false
  if (L.state.mutedUntil > Date.now()) return false
  if (L.viewing === ev.channel) return false
  const row = L.rows.find((r) => r.name === ev.channel)
  if (row?.room && ev.type !== 'opened' && (await orca.settings.get('notifyRooms')) !== true) return false
  const last = L.toasted.get(ev.channel) || 0
  return Date.now() - last >= TOAST_GAP_MS
}

async function markRead(orca: OrcaWorkerApi, L: Live): Promise<RelayState> {
  const out = (await api(orca, L, 'GET', '/api/channels?state=open')) as { channels: ChannelRow[] }
  for (const c of out.channels.filter((c) => c.unread > 0)) {
    await api(orca, L, 'POST', `/api/channels/${encodeURIComponent(c.name)}/read`, {})
  }
  await setUnread(orca, L, 0)
  orca.panels.post('relay.activity', { type: 'read', channel: '*' })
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
    s.connection === 'live' ? `${s.unread ? `Relay ${s.unread}` : 'Relay'}${s.mutedUntil > Date.now() ? ' · muted' : ''}`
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
