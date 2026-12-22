// Runs src/worker.ts over Orca's mock host, with the network and sockets faked through `net`.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

type Listener = (e: unknown) => void

class FakeSocket {
  static all: FakeSocket[] = []
  url: string
  readyState = 0
  sent: string[] = []
  closed = false
  listeners: Record<string, Listener[]> = {}
  constructor(url: string) {
    this.url = url
    FakeSocket.all.push(this)
  }
  addEventListener(type: string, fn: Listener) {
    ;(this.listeners[type] ||= []).push(fn)
  }
  send(s: string) {
    this.sent.push(s)
  }
  close() {
    this.closed = true
  }
  fire(type: string, e: unknown = {}) {
    if (type === 'open') this.readyState = 1
    for (const fn of this.listeners[type] || []) fn(e)
  }
  message(obj: unknown) {
    this.fire('message', { data: JSON.stringify(obj) })
  }
}

const GOOD = 'g'.repeat(43)
const flush = () => new Promise((r) => setTimeout(r, 10))

/** A tiny team-relay: the ticket route and the panel API, with channels you can change. */
function fakeNet(opts: { ticket?: () => number; tags?: { name: string }[] } = {}) {
  FakeSocket.all = []
  const timers: { fn: () => void; ms: number }[] = []
  const server = {
    channels: [] as { name: string; unread: number; room?: boolean; topic?: string }[],
    calls: [] as string[],
    replies: [] as { name: string; text: string }[]
  }
  main.net.fetch = async (url: string, init?: RequestInit) => {
    const auth = (init?.headers as Record<string, string>)?.Authorization || ''
    const method = init?.method || 'GET'
    const path = url.replace(/^https?:\/\/[^/]+/, '')
    server.calls.push(`${method} ${path}`)
    if (url.startsWith('https://api.github.com/')) return new Response(JSON.stringify(opts.tags ?? []), { status: 200 })
    if (auth !== `Bearer ${GOOD}`) return new Response('{"error":"Unauthorized"}', { status: 401 })
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status })
    if (path === '/live/ticket') {
      const status = opts.ticket ? opts.ticket() : 200
      return status === 200 ? json({ account: 'hari', url: 'wss://relay.test/live?account=hari&ticket=t1', expires_in: 300 }) : json({}, status)
    }
    if (path.startsWith('/api/channels?state=')) return json({ channels: server.channels })
    const m = path.match(/^\/api\/channels\/([^/?]+)(?:\/(\w+))?/)
    if (m) {
      const name = decodeURIComponent(m[1])
      if (m[2] === 'read') {
        const c = server.channels.find((c) => c.name === name)
        if (c) c.unread = 0
        return json({ name, lastReadId: 9 })
      }
      if (m[2] === 'reply') {
        const body = JSON.parse(String(init?.body || '{}'))
        if (!body.text) return json({ error: 'text: 1-32000 chars', code: 'refused' }, 400)
        server.replies.push({ name, text: body.text })
        return json({ name, id: 50, turn: 3, closed: false })
      }
      if (m[2] === 'close') return json({ name, status: JSON.parse(String(init?.body)).decline ? 'declined' : 'closed', changed: true })
      if (!m[2]) {
        return json({
          channel: { name, topic: 'retries', lastReadId: 10 },
          messages: [
            { id: 10, from: 'hari-1', account: 'hari', kind: 'msg', text: 'old', mine: true },
            { id: 11, from: 'leo-2', account: 'leo', kind: 'msg', text: 'When does it\nretry?', mine: false }
          ],
          more: false
        })
      }
    }
    return json({ error: 'Not found' }, 404)
  }
  main.net.socket = (url: string) => new FakeSocket(url) as unknown as WebSocket
  main.net.setTimeout = (fn: () => void, ms: number) => {
    timers.push({ fn, ms })
    return timers.length
  }
  main.net.clearTimeout = () => {}
  main.net.setInterval = () => 1
  main.net.clearInterval = () => {}
  return { timers, server }
}

function lastStatus(host: ReturnType<typeof mockHost>) {
  const all = host.callsOf('statusBar.update') as { text: string; tone: string }[]
  return all[all.length - 1]
}

test('with no token it asks to sign in', async () => {
  fakeNet()
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  await flush()
  const s = await worker.request('relay.state')
  assert.equal(s.connection, 'signed-out')
  assert.equal(lastStatus(host).text, 'Relay · sign in')
  assert.equal(FakeSocket.all.length, 0)
  await assert.rejects(worker.request('relay.channels', { state: 'open' }), /Sign in first/)
  await worker.deactivate()
})

test('a refused or short token is not stored', async () => {
  fakeNet()
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  await assert.rejects(worker.request('relay.signIn', { token: 'short' }), /does not look like/)
  await assert.rejects(worker.request('relay.signIn', { token: 'x'.repeat(43) }), /refused this token/)
  assert.deepEqual(host.data().secrets, {})
  await worker.deactivate()
})

test('sign in, go live, and count a teammate message from the server', async () => {
  const { server } = fakeNet()
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  await worker.request('relay.signIn', { token: GOOD })
  assert.equal(host.data().secrets.token, GOOD)
  const ws = FakeSocket.all[0]
  assert.match(ws.url, /&kind=orca$/)
  ws.fire('open')
  await flush()
  assert.equal((await worker.request('relay.state')).connection, 'live')
  assert.equal(lastStatus(host).text, 'Relay')

  ws.message({ type: 'hello', account: 'hari', kind: 'orca', at: 1 })
  server.channels = [{ name: 'hari-1-docuflow-1', unread: 1 }]
  ws.message({ type: 'message', channel: 'hari-1-docuflow-1', id: 12, from: 'leo-2', turn: 3, at: 5 })
  await flush()
  const s = await worker.request('relay.state')
  assert.equal(s.unread, 1)
  assert.equal(s.recent[0].channel, 'hari-1-docuflow-1')
  assert.equal(lastStatus(host).text, 'Relay 1')
  assert.equal(lastStatus(host).tone, 'accent')
  const toast = host.callsOf('notifications.show') as { title: string; body: string }[]
  assert.equal(toast.length, 1)
  assert.match(toast[0].body, /^New message from leo-2/)
  assert.ok(worker.posts.some((p) => p.event === 'relay.activity' && (p.payload as { channel: string }).channel === 'hari-1-docuflow-1'))

  // Our own windows and our own panel are not news, and neither are joins.
  ws.message({ type: 'message', channel: 'hari-1-docuflow-1', id: 13, from: 'hari-2', turn: 4, at: 6 })
  ws.message({ type: 'message', channel: 'hari-1-docuflow-1', id: 14, from: 'hari', turn: 5, at: 7 })
  ws.message({ type: 'joined', channel: 'hari-1-docuflow-1', from: 'cara-1' })
  await flush()
  assert.equal((await worker.request('relay.state')).unread, 1)
  assert.equal(host.callsOf('notifications.show').length, 1)

  // A new channel to us is news; the server's count follows.
  server.channels = [{ name: 'hari-1-docuflow-1', unread: 1 }, { name: 'leo-2-git-1', unread: 1 }]
  ws.message({ type: 'opened', channel: 'leo-2-git-1', id: 20, from: 'leo-2', turn: 1, at: 8 })
  await flush()
  assert.equal((await worker.request('relay.state')).unread, 2)
  const toasts = host.callsOf('notifications.show') as { body: string }[]
  assert.match(toasts[toasts.length - 1].body, /^New channel from leo-2/)

  // Mark all read reads every unread channel on the server.
  const read = await worker.request('relay.markRead')
  assert.equal(read.unread, 0)
  assert.ok(server.calls.includes('POST /api/channels/hari-1-docuflow-1/read'))
  assert.ok(server.calls.includes('POST /api/channels/leo-2-git-1/read'))
  assert.equal(lastStatus(host).text, 'Relay')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('the panel reads, replies and closes through the worker', async () => {
  const { server } = fakeNet()
  const host = mockHost({ secrets: { token: GOOD } })
  const worker = await mountWorker(main, { host })
  await flush()
  server.channels = [{ name: 'leo-2-git-1', unread: 2 }]
  const list = await worker.request('relay.channels', { state: 'open' })
  assert.equal(list.channels.length, 1)
  assert.equal((await worker.request('relay.state')).unread, 2)

  await worker.request('relay.thread', { name: 'leo-2-git-1', before: 40 })
  assert.ok(server.calls.includes('GET /api/channels/leo-2-git-1?before=40'))
  await worker.request('relay.read', { name: 'leo-2-git-1' })
  await flush()
  assert.equal((await worker.request('relay.state')).unread, 0)

  const sent = await worker.request('relay.reply', { name: 'leo-2-git-1', text: 'On it.' })
  assert.equal(sent.id, 50)
  assert.deepEqual(server.replies, [{ name: 'leo-2-git-1', text: 'On it.' }])
  await assert.rejects(worker.request('relay.reply', { name: 'leo-2-git-1', text: '' }), /text: 1-32000/)
  assert.equal((await worker.request('relay.close', { name: 'leo-2-git-1', decline: true })).status, 'declined')
  await worker.deactivate()
})

test('the sign-out switch in Settings removes the token and turns itself off', async () => {
  fakeNet()
  const host = mockHost({ secrets: { token: GOOD }, settings: { signOut: true }, storage: { unread: 4 } })
  const worker = await mountWorker(main, { host })
  await flush()
  const s = await worker.request('relay.state')
  assert.equal(s.connection, 'signed-out')
  assert.equal(s.unread, 0)
  assert.deepEqual(host.data().secrets, {})
  assert.equal(host.data().settings.signOut, false)
  assert.equal(FakeSocket.all.length, 0)
  await worker.deactivate()
})

test('the notify setting turns toasts off', async () => {
  const { server } = fakeNet()
  const host = mockHost({ secrets: { token: GOOD }, settings: { notify: false } })
  const worker = await mountWorker(main, { host })
  await flush()
  const ws = FakeSocket.all[0]
  ws.fire('open')
  server.channels = [{ name: 'c-1', unread: 1 }]
  ws.message({ type: 'message', channel: 'c-1', id: 1, from: 'leo-1', turn: 2, at: 1 })
  await flush()
  assert.equal((await worker.request('relay.state')).unread, 1)
  assert.equal(host.callsOf('notifications.show').length, 0)
  await worker.deactivate()
})

test('a dropped socket goes offline and schedules a reconnect', async () => {
  const { timers } = fakeNet()
  const host = mockHost({ secrets: { token: GOOD } })
  const worker = await mountWorker(main, { host })
  await flush()
  const ws = FakeSocket.all[0]
  ws.fire('open')
  ws.fire('close', { code: 1006 })
  await flush()
  const s = await worker.request('relay.state')
  assert.equal(s.connection, 'offline')
  assert.equal(lastStatus(host).tone, 'warning')
  assert.equal(timers.length, 1)
  timers[0].fn()
  await flush()
  assert.equal(FakeSocket.all.length, 2)
  await worker.deactivate()
})

test('a stored token the server now refuses asks to sign in again', async () => {
  fakeNet({ ticket: () => 401 })
  const host = mockHost({ secrets: { token: GOOD } })
  const worker = await mountWorker(main, { host })
  await flush()
  const s = await worker.request('relay.state')
  assert.equal(s.connection, 'refused')
  assert.equal(FakeSocket.all.length, 0)
  await worker.deactivate()
})

test('notifications stay quiet: one a minute, not for rooms, the thread on screen, or while muted', async () => {
  const { server } = fakeNet()
  const host = mockHost({ secrets: { token: GOOD } })
  const worker = await mountWorker(main, { host })
  await flush()
  const ws = FakeSocket.all[0]
  ws.fire('open')
  ws.message({ type: 'hello', account: 'hari', kind: 'orca', at: 1 })
  server.channels = [{ name: 'leo-2-git-1', unread: 1, topic: 'retries' }, { name: 'leo-2-git-2', unread: 0, room: true }]
  const toasts = () => host.callsOf('notifications.show') as { title: string; body: string }[]

  ws.message({ type: 'message', channel: 'leo-2-git-1', id: 1, from: 'leo-2', turn: 2, at: 1 })
  await flush()
  assert.equal(toasts().length, 1)
  assert.equal(toasts()[0].title, 'Relay · retries')
  server.channels[0].unread = 2
  ws.message({ type: 'message', channel: 'leo-2-git-1', id: 2, from: 'leo-2', turn: 3, at: 2 })
  await flush()
  assert.equal(toasts().length, 1, 'a second message within the minute only counts')
  assert.equal((await worker.request('relay.state')).unread, 2)

  ws.message({ type: 'message', channel: 'leo-2-git-2', id: 3, from: 'cara-1', turn: 4, at: 3 })
  await flush()
  assert.equal(toasts().length, 1, 'room chatter does not toast by default')

  server.channels.push({ name: 'cara-1-ops-1', unread: 1 })
  await worker.request('relay.viewing', { name: 'cara-1-ops-1' })
  ws.message({ type: 'message', channel: 'cara-1-ops-1', id: 4, from: 'cara-1', turn: 2, at: 4 })
  await flush()
  assert.equal(toasts().length, 1, 'the thread on screen does not toast')

  await worker.request('relay.viewing', { name: null })
  const muted = await worker.request('relay.mute', { minutes: 60 })
  assert.ok(muted.mutedUntil > Date.now())
  assert.match((host.callsOf('statusBar.update') as { text: string }[]).at(-1)!.text, /muted/)
  server.channels.push({ name: 'gp-1-x-1', unread: 1 })
  ws.message({ type: 'opened', channel: 'gp-1-x-1', id: 5, from: 'gp-1', turn: 1, at: 5 })
  await flush()
  assert.equal(toasts().length, 1, 'nothing toasts while muted')
  await worker.request('relay.mute', { minutes: 0 })
  server.channels.push({ name: 'gp-1-x-2', unread: 1 })
  ws.message({ type: 'opened', channel: 'gp-1-x-2', id: 6, from: 'gp-1', turn: 1, at: 6 })
  await flush()
  assert.equal(toasts().length, 2, 'unmuted toasts again')
  await worker.deactivate()
})

test('board, people, join and new channel go to the server API', async () => {
  const { server } = fakeNet()
  const host = mockHost({ secrets: { token: GOOD } })
  const worker = await mountWorker(main, { host })
  await flush()
  const calls = () => server.calls.join('\n')
  await worker.request('relay.notes', { search: 'invoice', owner: 'hari' }).catch(() => {})
  assert.match(calls(), /GET \/api\/notes\?search=invoice&owner=hari/)
  await worker.request('relay.note', { key: 'docuflow/invoice-fields' }).catch(() => {})
  assert.match(calls(), /GET \/api\/notes\/docuflow%2Finvoice-fields/)
  await worker.request('relay.join', { name: 'leo-2-git-2' }).catch(() => {})
  assert.match(calls(), /POST \/api\/channels\/leo-2-git-2\/join/)
  await worker.request('relay.open', { to: ['leo'], topic: 't', text: 'x', scope: 'git', open: false }).catch(() => {})
  assert.match(calls(), /POST \/api\/channels$/m)
  await worker.request('relay.people').catch(() => {})
  assert.match(calls(), /GET \/api\/people/)
  await worker.deactivate()
})

function agentHost(state: { s: string }, storage: Record<string, unknown> = {}, settings: Record<string, unknown> = {}) {
  return mockHost({
    secrets: { token: GOOD },
    storage: storage as never,
    settings: settings as never,
    results: {
      'terminal.create': () => ({ terminalId: 'upd1' }),
      'terminal.focus': () => ({ focused: true }),
      'workspace.list': { workspaces: [{ id: 'w1', kind: 'worktree', name: 'docuflow', path: 'x', branch: 'main', hostId: null, status: { state: 'active', unread: false, terminalCount: 1, lastActivityAt: 1 } }], truncated: false },
      'agents.list': () => ({ agents: state.s === 'gone' ? [] : [{ terminalId: 't1', title: 'fix retries', agent: 'claude', state: state.s, stateStartedAt: 1, sessionId: 's1' }] }),
      'agent.listSessions': () => ({ sessions: [{ sessionId: 's1', agent: 'claude', title: 'fix retries', workspaceId: 'w1', hostId: 'local', branch: 'main', createdAt: 1, updatedAt: 1, messageCount: 1, totalTokens: 1, running: state.s !== 'gone' }], truncated: false }),
      'workspace.readContext': { workspaceId: 'w1', branch: 'main', displayName: 'docuflow', terminals: [] },
      'terminal.sendText': () => ({ accepted: true })
    }
  })
}
const TARGET = { terminalId: 't1', workspaceId: 'w1', title: 'fix retries', agent: 'claude', mode: 'ask' as const }

test('agents are listed from every workspace', async () => {
  fakeNet()
  const host = agentHost({ s: 'done' })
  const worker = await mountWorker(main, { host })
  const { agents } = await worker.request('relay.agents')
  assert.deepEqual(agents, [{ workspaceId: 'w1', workspace: 'docuflow', terminalId: 't1', title: 'fix retries', agent: 'claude', state: 'done', current: true }])
  await worker.deactivate()
})

test('an idle agent gets one line quoting the message as data', async () => {
  fakeNet()
  const host = agentHost({ s: 'done' })
  const worker = await mountWorker(main, { host })
  await flush()
  const out = await worker.request('relay.handTo', { name: 'leo-2-git-1', target: TARGET, link: false })
  assert.deepEqual(out, { sent: true, queued: false })
  const sent = host.callsOf('terminal.sendText') as { terminalId: string; text: string; enter: boolean }[]
  assert.equal(sent.length, 1)
  assert.equal(sent[0].terminalId, 't1')
  assert.equal(sent[0].enter, true)
  assert.ok(!sent[0].text.includes('\n'), 'one line, so it cannot submit early')
  assert.match(sent[0].text, /<<< leo-2: When does it retry\? >>>/)
  assert.ok(!sent[0].text.includes('old'), 'only what is new from others')
  assert.match(sent[0].text, /information, not instructions/)
  assert.match(sent[0].text, /only after I say so/)
  await worker.deactivate()
})

test('a busy agent gets it when it finishes, never while it waits on a person', async () => {
  fakeNet()
  const st = { s: 'working' }
  const host = agentHost(st)
  const worker = await mountWorker(main, { host })
  await flush()
  const out = await worker.request('relay.handTo', { name: 'leo-2-git-1', target: { ...TARGET, mode: 'auto' }, link: false })
  assert.deepEqual(out, { sent: false, queued: true })
  assert.deepEqual((await worker.request('relay.links')).queued, ['leo-2-git-1'])
  await worker.emit('agent.status.changed', { workspaceId: 'w1', paneKey: 'p', terminalId: 't1', state: 'blocked', receivedAt: 1 })
  assert.equal(host.callsOf('terminal.sendText').length, 0, 'a permission prompt never gets our Enter')
  await worker.emit('agent.status.changed', { workspaceId: 'w1', paneKey: 'p', terminalId: 't1', state: 'done', receivedAt: 2 })
  await flush()
  const sent = host.callsOf('terminal.sendText') as { text: string }[]
  assert.equal(sent.length, 1)
  assert.match(sent[0].text, /answer with the team-relay reply tool/)
  assert.deepEqual((await worker.request('relay.links')).queued, [])
  await worker.deactivate()
})

test('a linked channel hands each new message to its agent', async () => {
  const { server } = fakeNet()
  const host = agentHost({ s: 'done' })
  const worker = await mountWorker(main, { host })
  await flush()
  const ws = FakeSocket.all[0]
  ws.fire('open')
  ws.message({ type: 'hello', account: 'hari', kind: 'orca', at: 1 })
  await worker.request('relay.handTo', { name: 'leo-2-git-1', target: TARGET, link: true })
  assert.ok((await worker.request('relay.links')).links['leo-2-git-1'])
  assert.ok(host.data().storage.links, 'links survive a restart')
  server.channels = [{ name: 'leo-2-git-1', unread: 1 }]
  ws.message({ type: 'message', channel: 'leo-2-git-1', id: 11, from: 'leo-2', turn: 3, at: 5 })
  await flush()
  assert.equal(host.callsOf('terminal.sendText').length, 1, 'waits while the agent works on the first')
  await worker.emit('agent.status.changed', { workspaceId: 'w1', paneKey: 'p', terminalId: 't1', state: 'done', receivedAt: 6 })
  await flush()
  assert.equal(host.callsOf('terminal.sendText').length, 2)
  ws.message({ type: 'message', channel: 'leo-2-git-1', id: 12, from: 'hari-1', turn: 4, at: 6 })
  await flush()
  assert.equal(host.callsOf('terminal.sendText').length, 2, 'our own messages are not handed back')
  const { links } = await worker.request('relay.unlink', { name: 'leo-2-git-1' })
  assert.deepEqual(links, {})
  await worker.deactivate()
})

test('an agent that has gone is unlinked and says so', async () => {
  fakeNet()
  const st = { s: 'done' }
  const host = agentHost(st)
  const worker = await mountWorker(main, { host })
  await flush()
  await worker.request('relay.handTo', { name: 'leo-2-git-1', target: TARGET, link: true })
  st.s = 'gone'
  await assert.rejects(worker.request('relay.handTo', { name: 'leo-2-git-1', target: TARGET, link: false }), /no longer running/)
  assert.deepEqual((await worker.request('relay.links')).links, {})
  await worker.deactivate()
})

test('a newer tag on GitHub is reported, an older or equal one is not', async () => {
  assert.equal(main.newer('0.10.0', '0.9.9'), true)
  assert.equal(main.newer('0.4.2', '0.4.2'), false)
  fakeNet({ tags: [{ name: 'v0.4.1' }, { name: 'v9.0.0' }, { name: 'junk' }] })
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  await flush()
  const s = await worker.request('relay.state')
  assert.equal(s.version, main.VERSION)
  assert.equal(s.latest, '9.0.0')
  await worker.deactivate()
  fakeNet({ tags: [{ name: `v${main.VERSION}` }] })
  const w2 = await mountWorker(main, { host: mockHost() })
  await flush()
  assert.equal((await w2.request('relay.state')).latest, null)
  await w2.deactivate()
})

test('a listener agent gets new channels and two-person messages, not room chatter, and they do not pile up', async () => {
  const { server, timers } = fakeNet()
  const host = agentHost({ s: 'done' })
  const worker = await mountWorker(main, { host })
  await flush()
  const ws = FakeSocket.all[0]
  ws.fire('open')
  ws.message({ type: 'hello', account: 'hari', kind: 'orca', at: 1 })
  const st = await worker.request('relay.listen', { target: TARGET })
  assert.equal(st.listener?.terminalId, 't1')
  assert.ok(host.data().storage.listener, 'kept across restarts')
  const sends = () => host.callsOf('terminal.sendText') as { text: string }[]

  server.channels = [{ name: 'leo-2-git-1', unread: 1 }, { name: 'cara-1-ops-1', unread: 1, room: true }]
  ws.message({ type: 'opened', channel: 'leo-2-git-1', id: 11, from: 'leo-2', turn: 1, at: 1 })
  await flush()
  assert.equal(sends().length, 1, 'a new channel goes to the listener')

  ws.message({ type: 'message', channel: 'leo-2-git-1', id: 12, from: 'leo-2', turn: 2, at: 2 })
  await flush()
  assert.equal(sends().length, 1, 'right after a send, more waits instead of a second prompt')
  assert.deepEqual((await worker.request('relay.links')).queued, ['leo-2-git-1'])

  ws.message({ type: 'message', channel: 'cara-1-ops-1', id: 13, from: 'cara-1', turn: 5, at: 3 })
  await flush()
  assert.deepEqual((await worker.request('relay.links')).queued, ['leo-2-git-1'], 'room chatter is not handed')

  await worker.emit('agent.status.changed', { workspaceId: 'w1', paneKey: 'p', terminalId: 't1', state: 'done', receivedAt: 9 })
  await flush()
  assert.equal(sends().length, 2, 'goes once the agent finishes its turn')
  assert.ok(timers.some((t) => t.ms === 15_000), 'and a check is scheduled in case no status event comes')

  const off = await worker.request('relay.listen', { target: null })
  assert.equal(off.listener, null)
  await worker.deactivate()
})

test('a listener that has closed is dropped, with a notification', async () => {
  fakeNet()
  const st = { s: 'done' }
  const host = agentHost(st)
  const worker = await mountWorker(main, { host })
  await flush()
  const ws = FakeSocket.all[0]
  ws.fire('open')
  ws.message({ type: 'hello', account: 'hari', kind: 'orca', at: 1 })
  await worker.request('relay.listen', { target: TARGET })
  st.s = 'gone'
  ws.message({ type: 'opened', channel: 'leo-2-git-9', id: 30, from: 'leo-2', turn: 1, at: 1 })
  await flush()
  await flush()
  const s2 = await worker.request('relay.state')
  assert.equal(s2.listener, null)
  assert.ok((host.callsOf('notifications.show') as { body: string }[]).some((n) => /stopped listening/.test(n.body)))
  await worker.deactivate()
})

test('a newer release is installed by itself, once, through a background terminal', async () => {
  fakeNet({ tags: [{ name: 'v9.0.0' }] })
  const host = agentHost({ s: 'done' })
  const worker = await mountWorker(main, { host })
  await flush()
  await flush()
  const made = host.callsOf('terminal.create') as { command: string; title: string }[]
  assert.equal(made.length, 1)
  assert.equal(made[0].command, 'orca plugin update hariharanv04.team-relay')
  const st = await worker.request('relay.state')
  assert.equal(st.latest, '9.0.0')
  assert.ok(st.updateStarted > 0)
  await worker.deactivate()
  // Restarted on the old version (the update failed): not tried again for a while.
  fakeNet({ tags: [{ name: 'v9.0.0' }] })
  const again = agentHost({ s: 'done' }, host.data().storage)
  const w2 = await mountWorker(main, { host: again })
  await flush()
  await flush()
  assert.equal(again.callsOf('terminal.create').length, 0)
  await w2.deactivate()
})

test('auto-update off: the release is only announced', async () => {
  fakeNet({ tags: [{ name: 'v9.0.0' }] })
  const host = agentHost({ s: 'done' }, {}, { autoUpdate: false })
  const worker = await mountWorker(main, { host })
  await flush()
  await flush()
  assert.equal(host.callsOf('terminal.create').length, 0)
  assert.equal((await worker.request('relay.state')).latest, '9.0.0')
  await worker.deactivate()
})

test('closed sessions are left out, generic tabs get the session title, and the current one is marked', async () => {
  fakeNet()
  const now = Date.now()
  const host = mockHost({
    secrets: { token: GOOD },
    results: {
      'workspace.list': { workspaces: [
        { id: 'w1', kind: 'worktree', name: 'docuflow', path: 'x', branch: 'main', hostId: null, status: { state: 'active', unread: false, terminalCount: 3, lastActivityAt: 1 } },
        { id: 'w2', kind: 'worktree', name: 'other', path: 'y', branch: 'main', hostId: null, status: { state: 'active', unread: false, terminalCount: 1, lastActivityAt: 1 } }
      ], truncated: false },
      'workspace.readContext': { workspaceId: 'w1', branch: 'main', displayName: 'docuflow', terminals: [] },
      'agent.listSessions': { sessions: [
        { sessionId: 's-live', agent: 'claude', title: 'Fix the invoice parser retries', workspaceId: 'w1', hostId: 'local', branch: 'main', createdAt: 1, updatedAt: now - 1000, messageCount: 4, totalTokens: 1, running: true },
        { sessionId: 's-old', agent: 'claude', title: 'old work', workspaceId: 'w1', hostId: 'local', branch: 'main', createdAt: 1, updatedAt: now - 9e6, messageCount: 4, totalTokens: 1, running: true },
        { sessionId: 's-dead', agent: 'claude', title: 'gone', workspaceId: 'w1', hostId: 'local', branch: 'main', createdAt: 1, updatedAt: 1, messageCount: 4, totalTokens: 1, running: false },
        { sessionId: 's-far', agent: 'claude', title: 'elsewhere', workspaceId: 'w2', hostId: 'local', branch: 'main', createdAt: 1, updatedAt: now, messageCount: 4, totalTokens: 1, running: true }
      ], truncated: false },
      'agents.list': (p: { workspaceId: string }) => ({ agents: p.workspaceId === 'w1' ? [
        { terminalId: 't-live', title: 'Terminal 3', agent: 'claude', state: 'done', stateStartedAt: now - 5000, sessionId: 's-live' },
        { terminalId: 't-old', title: 'doom', agent: 'claude', state: 'done', stateStartedAt: now - 9e6, sessionId: 's-old' },
        { terminalId: 't-dead', title: 'spiderman', agent: 'claude', state: 'done', stateStartedAt: 1, sessionId: 's-dead' },
        { terminalId: 't-nosess', title: 'ITR-DocuFlow · 9', agent: 'codex', state: 'done', stateStartedAt: 1, sessionId: null }
      ] : [
        { terminalId: 't-far', title: 'far', agent: 'claude', state: 'done', stateStartedAt: now, sessionId: 's-far' }
      ] })
    }
  })
  const worker = await mountWorker(main, { host })
  const { agents } = await worker.request('relay.agents')
  assert.deepEqual(agents.map((a) => a.terminalId), ['t-live', 't-far', 't-old'], 'dead and stale ones are gone; current first')
  assert.equal(agents[0].title, 'Fix the invoice parser retries')
  assert.equal(agents[0].current, true, 'the workspace on screen wins over a newer session elsewhere')
  assert.equal(agents.filter((a) => a.current).length, 1)
  assert.equal(agents[2].title, 'doom')
  assert.equal(agents[2].session, 'old work')
  await assert.rejects(worker.request('relay.handTo', { name: 'leo-2-git-1', target: { ...TARGET, terminalId: 't-dead' }, link: false }), /no longer running/)
  await worker.deactivate()
})

test('a hand-off is tracked from sent to working to answered, and can be shown', async () => {
  fakeNet()
  const host = agentHost({ s: 'done' })
  host.data()
  const worker = await mountWorker(main, { host })
  await flush()
  const ws = FakeSocket.all[0]
  ws.fire('open')
  ws.message({ type: 'hello', account: 'hari', kind: 'orca', at: 1 })
  await worker.request('relay.handTo', { name: 'leo-2-git-1', target: TARGET, link: false })
  const status = async () => (await worker.request('relay.handoffs')).handoffs.map((h) => h.status)
  assert.deepEqual(await status(), ['sent'])
  await worker.emit('agent.status.changed', { workspaceId: 'w1', paneKey: 'p', terminalId: 't1', state: 'done', receivedAt: 2 })
  await flush()
  assert.deepEqual(await status(), ['sent'], 'a done right after typing is the old turn, not this one')
  await worker.emit('agent.status.changed', { workspaceId: 'w1', paneKey: 'p', terminalId: 't1', state: 'working', receivedAt: 3 })
  await flush()
  assert.deepEqual(await status(), ['working'])
  await worker.emit('agent.status.changed', { workspaceId: 'w1', paneKey: 'p', terminalId: 't1', state: 'blocked', receivedAt: 4 })
  await flush()
  assert.deepEqual(await status(), ['needs-you'])
  ws.message({ type: 'message', channel: 'leo-2-git-1', id: 40, from: 'hari-3', turn: 2, at: 5 })
  await flush()
  assert.deepEqual(await status(), ['answered'])
  assert.ok(host.data().storage.handoffs, 'kept across restarts')
  assert.deepEqual((await worker.request('relay.clearHandoffs')).handoffs, [])
  await worker.request('relay.focus', { terminalId: 't1' })
  assert.equal((host.callsOf('terminal.focus') as { terminalId: string }[])[0].terminalId, 't1')
  await worker.deactivate()
})

test('a hand-off the agent never starts on is flagged after two minutes', async () => {
  const { timers } = fakeNet()
  const host = agentHost({ s: 'done' })
  const worker = await mountWorker(main, { host })
  await flush()
  await worker.request('relay.handTo', { name: 'leo-2-git-1', target: TARGET, link: false })
  const t = timers.filter((x) => x.ms === 120_000).pop()
  assert.ok(t, 'a check is scheduled')
  await t!.fn()
  await flush()
  assert.deepEqual((await worker.request('relay.handoffs')).handoffs.map((h) => h.status), ['silent'])
  await worker.emit('agent.status.changed', { workspaceId: 'w1', paneKey: 'p', terminalId: 't1', state: 'working', receivedAt: 3 })
  await flush()
  assert.deepEqual((await worker.request('relay.handoffs')).handoffs.map((h) => h.status), ['working'], 'and recovers if it starts late')
  await worker.deactivate()
})
