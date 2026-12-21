// Mounts src/panel.tsx with Orca's real runtime and a stand-in worker (mockHost requests).
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { ChannelRow, RelayState, Thread } from './protocol'

const live: RelayState = {
  signedIn: true, account: 'hari', connection: 'live', detail: '', unread: 1, recent: [],
  server: 'https://relay.test'
}

function row(name: string, topic: string, over: Partial<ChannelRow> = {}): ChannelRow {
  return {
    name, topic, status: 'open', turn: 2, maxMessages: 40, open: false, owner: 'leo', project: 'git',
    people: ['hari', 'leo'], room: false, routedTo: null, unread: 0, createdAt: 1, updatedAt: 2,
    last: { id: 5, from: 'leo-2', fromMe: false, kind: 'msg', source: 'agent', preview: 'When does it retry?', at: 1797836015744 },
    ...over
  }
}

const CHANNELS = [
  row('leo-2-git-1', 'fix agent retries', { unread: 1 }),
  row('hari-1-docuflow-3', 'invoice fields', { owner: 'hari', last: { id: 8, from: 'hari-1', fromMe: true, kind: 'msg', source: 'agent', preview: 'Sent the list.', at: 1797836015744 } }),
  row('leo-2-git-2', 'leads room', { room: true, people: ['hari', 'leo', 'cara'] })
]

const THREAD: Thread = {
  channel: { name: 'leo-2-git-1', topic: 'fix agent retries', status: 'open', turn: 2, maxMessages: 40, open: false,
    owner: 'leo', project: 'git', people: ['leo', 'hari'], room: false, lastReadId: 4 },
  messages: [
    { id: 4, from: 'hari-1', account: 'hari', slot: 1, kind: 'msg', source: 'agent', text: 'Asked earlier.', at: 1797835015744, mine: true },
    { id: 5, from: 'leo-2', account: 'leo', slot: 2, kind: 'msg', source: 'agent', text: 'When does it **retry**?', at: 1797836015744, mine: false }
  ],
  more: false
}

function host(extra: Record<string, unknown> = {}) {
  const calls: { name: string; input: unknown }[] = []
  const h = mockHost({
    requests: {
      'relay.state': live,
      'relay.channels': (input: { state: string }) => {
        calls.push({ name: 'relay.channels', input })
        return { channels: input.state === 'closed' ? [] : CHANNELS }
      },
      'relay.thread': (input: { name: string }) => {
        calls.push({ name: 'relay.thread', input })
        return THREAD
      },
      'relay.read': (input: { name: string }) => {
        calls.push({ name: 'relay.read', input })
        return { lastReadId: 5 }
      },
      'relay.reply': (input: { name: string; text: string }) => {
        calls.push({ name: 'relay.reply', input })
        return { id: 6, turn: 3, closed: false }
      },
      'relay.close': (input: { name: string; decline?: boolean }) => {
        calls.push({ name: 'relay.close', input })
        return { status: 'closed' }
      },
      ...extra
    }
  })
  return { h, calls }
}

test('the inbox groups channels and has no sign-out button', async () => {
  const { h } = host()
  const p = await mount(panel, { host: h })
  await p.settled()
  assert.ok(p.find({ text: /Needs you \(1\)/ }) || p.find({ label: /Needs you \(1\)/ }), 'needs-you group')
  assert.ok(p.find({ label: /Waiting on others \(1\)/ }) || p.find({ text: /Waiting on others \(1\)/ }), 'waiting group')
  assert.ok(p.find({ label: /Rooms \(1\)/ }) || p.find({ text: /Rooms \(1\)/ }), 'rooms group')
  assert.equal(p.find({ text: /sign out/i }), null)
  // The open channels fold away like the closed ones.
  await p.toggle({ label: 'Open (3)' })
  assert.equal(p.find({ label: 'fix agent retries' }), null)
  await p.toggle({ label: 'Open (3)' })
  assert.ok(p.find({ label: 'fix agent retries' }))
  assert.deepEqual(p.errors, [])
  await p.unmount()
})

test('opening a thread shows it, marks it read, and sends a reply by hand', async () => {
  const { h, calls } = host()
  const p = await mount(panel, { host: h })
  await p.settled()
  await p.press({ label: 'fix agent retries' })
  await p.settled()
  assert.ok(p.find({ text: /When does it/ }), 'message text shows')
  assert.ok(calls.some((c) => c.name === 'relay.read'), 'thread marked read')
  await p.type({ label: 'Reply' }, 'Only on timeouts.')
  await p.press({ text: 'Send' })
  await p.settled()
  const sent = calls.find((c) => c.name === 'relay.reply')
  assert.deepEqual(sent?.input, { name: 'leo-2-git-1', text: 'Only on timeouts.' })
  assert.deepEqual(p.errors, [])
  await p.unmount()
})

test('closing a channel takes two presses', async () => {
  const { h, calls } = host()
  const p = await mount(panel, { host: h })
  await p.settled()
  await p.press({ label: 'fix agent retries' })
  await p.settled()
  await p.press({ text: 'Close channel' })
  assert.equal(calls.filter((c) => c.name === 'relay.close').length, 0, 'not closed on the first press')
  assert.ok(p.find({ text: /retired for good/ }), 'explains what closing does')
  await p.press({ text: 'Cancel' })
  assert.equal(calls.filter((c) => c.name === 'relay.close').length, 0)
  await p.press({ text: 'Close channel' })
  await p.press({ text: 'Close it' })
  await p.settled()
  assert.deepEqual(calls.find((c) => c.name === 'relay.close')?.input, { name: 'leo-2-git-1', decline: false })
  await p.unmount()
})

test('signed out shows the sign-in card', async () => {
  const { h } = host({ 'relay.state': { ...live, signedIn: false, connection: 'signed-out', account: null } })
  const p = await mount(panel, { host: h })
  await p.settled()
  assert.ok(p.find({ label: 'team-relay token' }))
  assert.equal(p.find({ text: /Needs you/ }), null)
  await p.unmount()
})
