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
const flush = () => new Promise((r) => setTimeout(r, 5))

function fakeNet(ticketStatus: () => number) {
  FakeSocket.all = []
  const timers: { fn: () => void; ms: number }[] = []
  main.net.fetch = async (url: string, init?: RequestInit) => {
    const auth = (init?.headers as Record<string, string>)?.Authorization || ''
    const status = auth === `Bearer ${GOOD}` ? ticketStatus() : 401
    const body = JSON.stringify({ account: 'hari', url: 'wss://relay.test/live?account=hari&ticket=t1', expires_in: 300 })
    return new Response(status === 200 ? body : 'no', { status })
  }
  main.net.socket = (url: string) => new FakeSocket(url) as unknown as WebSocket
  main.net.setTimeout = (fn: () => void, ms: number) => {
    timers.push({ fn, ms })
    return timers.length
  }
  main.net.clearTimeout = () => {}
  main.net.setInterval = () => 1
  main.net.clearInterval = () => {}
  return timers
}

function lastStatus(host: ReturnType<typeof mockHost>) {
  const all = host.callsOf('statusBar.update') as { text: string; tone: string }[]
  return all[all.length - 1]
}

test('with no token it asks to sign in', async () => {
  fakeNet(() => 200)
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  await flush()
  const s = await worker.request('relay.state')
  assert.equal(s.connection, 'signed-out')
  assert.equal(lastStatus(host).text, 'Relay · sign in')
  assert.equal(FakeSocket.all.length, 0)
  await worker.deactivate()
})

test('a refused or short token is not stored', async () => {
  fakeNet(() => 200)
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  await assert.rejects(worker.request('relay.signIn', { token: 'short' }), /does not look like/)
  await assert.rejects(worker.request('relay.signIn', { token: 'x'.repeat(43) }), /refused this token/)
  assert.deepEqual(host.data().secrets, {})
  await worker.deactivate()
})

test('sign in, go live, and count a teammate message', async () => {
  fakeNet(() => 200)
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
  ws.message({ type: 'message', channel: 'hari-1-docuflow-1', id: 12, from: 'leo-2', turn: 3, at: 5 })
  await flush()
  const s = await worker.request('relay.state')
  assert.equal(s.unread, 1)
  assert.equal(s.recent[0].channel, 'hari-1-docuflow-1')
  assert.equal(lastStatus(host).text, 'Relay 1')
  assert.equal(lastStatus(host).tone, 'accent')
  const toast = host.callsOf('notifications.show') as { title: string; body: string }[]
  assert.equal(toast.length, 1)
  assert.match(toast[0].body, /#12 from leo-2/)
  assert.equal(host.data().storage.unread, 1)
  assert.ok(worker.posts.some((p) => p.event === 'relay.changed'))

  // Our own windows' messages are not news.
  ws.message({ type: 'message', channel: 'hari-1-docuflow-1', id: 13, from: 'hari-2', turn: 4, at: 6 })
  await flush()
  assert.equal((await worker.request('relay.state')).unread, 1)

  // So is what this account typed in its own panel (author without a window number).
  ws.message({ type: 'message', channel: 'hari-1-docuflow-1', id: 14, from: 'hari', turn: 5, at: 7 })
  // Joins and closes are not counted.
  ws.message({ type: 'joined', channel: 'hari-1-docuflow-1', from: 'cara-1' })
  await flush()
  assert.equal((await worker.request('relay.state')).unread, 1)
  // A new channel to us is.
  ws.message({ type: 'opened', channel: 'leo-2-git-1', id: 20, from: 'leo-2', turn: 1, at: 8 })
  await flush()
  assert.equal((await worker.request('relay.state')).unread, 2)
  const toasts = host.callsOf('notifications.show') as { body: string }[]
  assert.match(toasts[toasts.length - 1].body, /^New channel #20/)

  const read = await worker.request('relay.markRead')
  assert.equal(read.unread, 0)
  assert.equal(lastStatus(host).text, 'Relay')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('the notify setting turns toasts off', async () => {
  fakeNet(() => 200)
  const host = mockHost({ secrets: { token: GOOD }, settings: { notify: false } })
  const worker = await mountWorker(main, { host })
  await flush()
  const ws = FakeSocket.all[0]
  ws.fire('open')
  ws.message({ type: 'message', channel: 'c-1', id: 1, from: 'leo-1', turn: 2, at: 1 })
  await flush()
  assert.equal((await worker.request('relay.state')).unread, 1)
  assert.equal(host.callsOf('notifications.show').length, 0)
  await worker.deactivate()
})

test('a dropped socket goes offline and schedules a reconnect', async () => {
  const timers = fakeNet(() => 200)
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
  fakeNet(() => 401)
  const host = mockHost({ secrets: { token: GOOD } })
  const worker = await mountWorker(main, { host })
  await flush()
  const s = await worker.request('relay.state')
  assert.equal(s.connection, 'refused')
  assert.equal(FakeSocket.all.length, 0)
  await worker.deactivate()
})
