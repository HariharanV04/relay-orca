// Mounts src/panel.tsx with Orca's real runtime and a stand-in worker (mockHost requests).
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { ChannelRow, RelayState, Thread } from './protocol'

const live: RelayState = {
  signedIn: true, account: 'hari', connection: 'live', detail: '', unread: 1, recent: [],
  server: 'https://relay.test', mutedUntil: 0, version: '0.6.0', latest: null, updateStarted: 0, listener: null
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
      'relay.viewing': () => ({ ok: true }),
      'relay.links': { links: {}, queued: [] },
      'relay.agents': { agents: [{ workspaceId: 'w1', workspace: 'docuflow', terminalId: 't1', title: 'fix retries', agent: 'claude', state: 'working' }] },
      'relay.updateNow': () => {
        calls.push({ name: 'relay.updateNow', input: null })
        return { ...live, latest: '9.0.0', updateStarted: Date.now() }
      },
      'relay.focus': (input: unknown) => {
        calls.push({ name: 'relay.focus', input })
        return { focused: true }
      },
      'relay.listen': (input: { target: unknown }) => {
        calls.push({ name: 'relay.listen', input })
        return { ...live, listener: input.target as never }
      },
      'relay.handTo': (input: unknown) => {
        calls.push({ name: 'relay.handTo', input })
        return { sent: false, queued: true }
      },
      'relay.people': {
        me: 'hari',
        windows: [{ address: 'leo-2', account: 'leo', slot: 2, mine: false, project: 'git', label: 'retries', presence: 'listening' }],
        accounts: [{ name: 'hari', live: true, me: true }, { name: 'leo', live: true, me: false }, { name: 'cara', live: false, me: false }],
        rooms: [{ name: 'cara-1-ops-1', topic: 'ops room', project: 'ops', owner: 'cara', people: 3 }],
        scopes: ['docuflow']
      },
      'relay.open': (input: unknown) => {
        calls.push({ name: 'relay.open', input })
        return { name: 'hari-0-docuflow-1' }
      },
      'relay.join': (input: unknown) => {
        calls.push({ name: 'relay.join', input })
        return { status: 'joined' }
      },
      'relay.notes': (input: unknown) => {
        calls.push({ name: 'relay.notes', input })
        return { notes: [{ key: 'git/retries', title: 'How retries work', owner: 'leo', project: 'git', preview: 'x', size: 1, revision: 1, updatedAt: 1797836015744, mine: false }] }
      },
      'relay.note': { key: 'git/retries', title: 'How retries work', owner: 'leo', project: 'git', text: 'Only on **timeouts**.', revision: 1, createdAt: 1, updatedAt: 1797836015744, mine: false },
      'relay.saveNote': (input: { key: string; title: string; text: string; project: string }) => {
        calls.push({ name: 'relay.saveNote', input })
        return { ...input, owner: 'hari', revision: 1, createdAt: 1, updatedAt: 1797836015744, mine: true }
      },
      'relay.mute': (input: { minutes: number }) => {
        calls.push({ name: 'relay.mute', input })
        return { ...live, mutedUntil: input.minutes ? Date.now() + 3_600_000 : 0 }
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

test('a new channel is started by hand from the inbox', async () => {
  const { h, calls } = host()
  const p = await mount(panel, { host: h })
  await p.settled()
  await p.press({ text: 'New channel' })
  await p.settled()
  await p.toggle({ label: 'leo' })
  await p.type({ label: 'Topic' }, 'invoice fields')
  await p.type({ label: 'Message' }, 'Which fields are required?')
  assert.ok(p.find({ text: /hari-0-docuflow-N/ }), 'shows the name it will get')
  await p.press({ text: 'Send' })
  await p.settled()
  assert.deepEqual(calls.find((c) => c.name === 'relay.open')?.input,
    { to: ['leo'], topic: 'invoice fields', text: 'Which fields are required?', scope: 'docuflow', open: false })
  assert.ok(calls.some((c) => c.name === 'relay.thread'), 'opens the new channel')
  assert.deepEqual(p.errors, [])
  await p.unmount()
})

test('the board lists, opens and posts notes', async () => {
  const { h, calls } = host()
  const p = await mount(panel, { host: h })
  await p.settled()
  await p.select({ label: 'Relay sections' }, 'board')
  await p.settled()
  await p.press({ label: 'How retries work' })
  await p.settled()
  assert.ok(p.find({ text: /Only on/ }), 'note text shows')
  assert.ok(p.find({ text: /Only leo can change/ }), 'someone else\'s note is read-only')
  await p.press({ text: '← Board' })
  await p.press({ text: 'New note' })
  await p.type({ label: 'Key' }, 'docuflow/fields')
  await p.type({ label: 'Title' }, 'Required fields')
  await p.type({ label: 'Note' }, 'Vendor and date.')
  await p.press({ text: 'Save' })
  await p.settled()
  assert.deepEqual(calls.find((c) => c.name === 'relay.saveNote')?.input,
    { key: 'docuflow/fields', title: 'Required fields', text: 'Vendor and date.', project: '' })
  assert.ok(p.find({ text: /Remove/ }), 'your own note can be removed')
  assert.deepEqual(p.errors, [])
  await p.unmount()
})

test('people shows who is around and joins rooms', async () => {
  const { h, calls } = host()
  const p = await mount(panel, { host: h })
  await p.settled()
  await p.select({ label: 'Relay sections' }, 'people')
  await p.settled()
  assert.ok(p.find({ label: 'leo-2' }), 'live window listed')
  await p.press({ text: 'Join' })
  await p.settled()
  assert.deepEqual(calls.find((c) => c.name === 'relay.join')?.input, { name: 'cara-1-ops-1' })
  assert.deepEqual(p.errors, [])
  await p.unmount()
})

test('mute is one press and says so', async () => {
  const { h, calls } = host()
  const p = await mount(panel, { host: h })
  await p.settled()
  await p.press({ text: 'Mute 1 h' })
  await p.settled()
  assert.deepEqual(calls.find((c) => c.name === 'relay.mute')?.input, { minutes: 60 })
  assert.ok(p.find({ text: /Notifications muted/ }))
  assert.ok(p.find({ text: 'Unmute' }))
  await p.unmount()
})

test('a thread can be handed to a coding agent', async () => {
  const { h, calls } = host()
  const p = await mount(panel, { host: h })
  await p.settled()
  await p.press({ label: 'fix agent retries' })
  await p.settled()
  await p.press({ text: /Hand to an agent/ })
  await p.settled()
  await p.select({ label: 'Agent' }, 't1')
  assert.ok(p.find({ text: /is working; it gets this as soon as it finishes/ }), 'says a busy agent gets it later')
  await p.toggle({ label: 'Keep handing new messages in this channel to it' })
  await p.press({ text: 'Hand it over' })
  await p.settled()
  assert.deepEqual(calls.find((c) => c.name === 'relay.handTo')?.input, {
    name: 'leo-2-git-1',
    target: { terminalId: 't1', workspaceId: 'w1', title: 'fix retries', agent: 'claude', mode: 'ask' },
    link: true
  })
  assert.ok(p.find({ text: /busy; it gets this as soon as it finishes/ }))
  assert.deepEqual(p.errors, [])
  await p.unmount()
})

// Orca refuses a whole layout for one bad node, so every tab is drawn empty and full and
// nothing may be refused (Orca draws all tabs at once, not only the selected one).
for (const tabName of ['inbox', 'board', 'people']) {
  test(`the ${tabName} tab draws with nothing in it`, async () => {
    const { h } = host({
      'relay.channels': { channels: [] },
      'relay.people': { me: 'hari', windows: [], accounts: [{ name: 'hari', live: true, me: true }], rooms: [], scopes: [] },
      'relay.notes': { notes: [] },
      'relay.agents': { agents: [] }
    })
    const p = await mount(panel, { host: h, persisted: { plugin: { 'relay.tab': tabName } } })
    await p.settled()
    assert.deepEqual(p.errors, [])
    assert.deepEqual(p.warnings, [])
    await p.unmount()
  })
}

test('every tab draws with things in it', async () => {
  const { h } = host()
  for (const tabName of ['inbox', 'board', 'people']) {
    const p = await mount(panel, { host: h, persisted: { plugin: { 'relay.tab': tabName } } })
    await p.settled()
    assert.deepEqual(p.errors, [], tabName)
    assert.deepEqual(p.warnings, [], tabName)
    await p.unmount()
  }
})

test('a newer release is announced with an Update now button and the command', async () => {
  const { h, calls } = host({ 'relay.state': { ...live, latest: '9.0.0' } })
  const p = await mount(panel, { host: h })
  await p.settled()
  assert.ok(p.find({ text: /Relay 9.0.0 is available/ }))
  assert.ok(p.find({ text: /orca plugin update hariharanv04.team-relay/ }))
  await p.press({ text: 'Update now' })
  await p.settled()
  assert.ok(calls.some((c) => c.name === 'relay.updateNow'))
  assert.deepEqual(p.errors, [])
  await p.unmount()
})

test('an agent can be made your listener from People, and stopped from the inbox', async () => {
  const { h, calls } = host()
  const p = await mount(panel, { host: h, persisted: { plugin: { 'relay.tab': 'people' } } })
  await p.settled()
  await p.press({ text: 'Listen' })
  assert.ok(p.find({ text: /only being added to one does/ }), 'explains what it gets')
  await p.select({ label: 'How it answers' }, 'auto')
  await p.press({ text: 'Start listening' })
  await p.settled()
  assert.deepEqual(calls.find((c) => c.name === 'relay.listen')?.input, {
    target: { terminalId: 't1', workspaceId: 'w1', title: 'fix retries', agent: 'claude', mode: 'auto' }
  })
  assert.ok(p.find({ label: 'fix retries · listening' }))
  await p.select({ label: 'Relay sections' }, 'inbox')
  assert.ok(p.find({ text: /Listening with fix retries \(answers on its own\)/ }))
  assert.deepEqual(p.errors, [])
  await p.unmount()
})

test('while an update runs, the panel says so instead of offering it', async () => {
  const { h } = host({ 'relay.state': { ...live, latest: '9.0.0', updateStarted: Date.now() } })
  const p = await mount(panel, { host: h })
  await p.settled()
  assert.ok(p.find({ text: /Updating Relay to 9.0.0/ }))
  assert.equal(p.find({ text: 'Update now' }), null)
  assert.deepEqual(p.errors, [])
  await p.unmount()
})

test('an open thread offers one press to send it to the current session', async () => {
  const { h, calls } = host({ 'relay.agents': { agents: [
    { workspaceId: 'w1', workspace: 'docuflow', terminalId: 't9', title: 'Fix the invoice parser', agent: 'claude', state: 'done', current: true },
    { workspaceId: 'w1', workspace: 'docuflow', terminalId: 't1', title: 'fix retries', agent: 'claude', state: 'done' }
  ] } })
  const p = await mount(panel, { host: h })
  await p.settled()
  await p.press({ text: /leo-2-git-1/ })
  await p.settled()
  await p.press({ text: 'Send to Fix the invoice parser' })
  await p.settled()
  const sent = calls.find((c) => c.name === 'relay.handTo')?.input as { target: { terminalId: string; mode: string }; link: boolean }
  assert.equal(sent.target.terminalId, 't9')
  assert.equal(sent.target.mode, 'ask')
  assert.equal(sent.link, false)
  assert.ok(p.find({ text: 'Another agent…' }))
  assert.deepEqual(p.errors, [])
  await p.unmount()
})

test('hand-offs are listed with their status and open their thread', async () => {
  const now = Date.now()
  const { h, calls } = host({ 'relay.handoffs': { handoffs: [
    { channel: 'leo-2-git-1', terminalId: 't1', workspaceId: 'w1', title: 'fix retries', agent: 'claude', mode: 'ask', at: now, updated: now, status: 'working' },
    { channel: 'cara-1-ops-1', terminalId: 't2', workspaceId: 'w1', title: 'ops', agent: 'claude', mode: 'ask', at: now, updated: now, status: 'answered' }
  ] } })
  const p = await mount(panel, { host: h })
  await p.settled()
  assert.deepEqual(p.errors, [])
  assert.ok(p.find({ label: 'Handed to agents (2)' }) || p.find({ text: 'Handed to agents (2)' }))
  assert.ok(p.find({ text: /1 still going/ }))
  assert.ok(p.find({ label: 'leo-2-git-1 → fix retries' }))
  assert.ok(p.find({ text: /working on it/ }))
  assert.ok(p.find({ text: 'Clear finished' }))
  await p.press({ text: 'Open' })
  await p.settled()
  assert.ok(p.find({ text: /fix retries: working on it/ }), 'the thread says who has it')
  await p.press({ text: 'Show session' })
  await p.settled()
  assert.ok(calls.some((c) => c.name === 'relay.focus'))
  assert.deepEqual(p.errors, [])
  await p.unmount()
})
