// Relay's panel (O2): an inbox of your channels and the thread of the one you open, where you can
// read and answer by hand. It never talks to the network: it asks the worker (plugin.request)
// and hears its posts. Signing out is in Settings → Plugins → Relay, not here, so it cannot be
// pressed by accident. No build step: Orca compiles the TSX when it loads.
import {
  atom,
  Badge,
  Button,
  Callout,
  Collapsible,
  EmptyState,
  Heading,
  IconButton,
  Input,
  List,
  ListItem,
  Markdown,
  plugin,
  read,
  RelativeTime,
  Row,
  Separator,
  set,
  Stack,
  Text,
  Textarea,
  type PanelContext
} from 'orca'
import type { ChannelRow, RelayState, Thread } from './protocol'

const state = atom<RelayState | null>(null)
const token = atom('')
const error = atom<string | null>(null)
const busy = atom(false)

const open = atom<ChannelRow[] | null>(null)
const closed = atom<ChannelRow[] | null>(null)
const showClosed = atom(false)
const showOpen = atom(true)
/** The channel whose thread is showing, or null for the inbox. */
const selected = atom<string | null>(null)
const thread = atom<Thread | null>(null)
const draft = atom('')
/** A destructive action waiting for its second press. */
const confirming = atom<'close' | 'decline' | 'leave' | null>(null)

function fail(e: unknown): void {
  set(error, (e as Error)?.message || 'Something went wrong.')
}

async function run(fn: () => Promise<void>): Promise<void> {
  set(busy, true)
  set(error, null)
  try {
    await fn()
  } catch (e) {
    fail(e)
  } finally {
    set(busy, false)
  }
}

async function loadInbox(): Promise<void> {
  const out = await plugin.request('relay.channels', { state: 'open' })
  set(open, out.channels)
  if (read(showClosed)) set(closed, (await plugin.request('relay.channels', { state: 'closed' })).channels)
}

async function loadThread(name: string): Promise<void> {
  const t = await plugin.request('relay.thread', { name })
  if (read(selected) !== name) return
  set(thread, t)
  const last = t.messages[t.messages.length - 1]
  if (last && last.id > t.channel.lastReadId) await plugin.request('relay.read', { name })
}

function openThread(name: string): Promise<void> {
  set(selected, name)
  set(thread, null)
  set(draft, '')
  set(confirming, null)
  return run(() => loadThread(name))
}

function backToInbox(): Promise<void> {
  set(selected, null)
  set(thread, null)
  set(confirming, null)
  return run(loadInbox)
}

async function loadOlder(): Promise<void> {
  const t = read(thread)
  if (!t || !t.messages.length) return
  const older = await plugin.request('relay.thread', { name: t.channel.name, before: t.messages[0].id })
  set(thread, { ...t, messages: [...older.messages, ...t.messages], more: older.more })
}

function send(): Promise<void> {
  const name = read(selected)
  const text = read(draft).trim()
  if (!name || !text) return Promise.resolve()
  return run(async () => {
    await plugin.request('relay.reply', { name, text })
    set(draft, '')
    await loadThread(name)
  })
}

function finish(kind: 'close' | 'decline' | 'leave'): Promise<void> {
  const name = read(selected)
  if (!name) return Promise.resolve()
  return run(async () => {
    if (kind === 'leave') await plugin.request('relay.leave', { name })
    else await plugin.request('relay.close', { name, decline: kind === 'decline' })
    set(confirming, null)
    if (kind === 'leave') {
      set(selected, null)
      set(thread, null)
      await loadInbox()
    } else {
      await loadThread(name)
    }
  })
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('relay.changed', (s) => set(state, s)))
  ctx.subscriptions.push(
    plugin.on('relay.activity', (a) => {
      const name = read(selected)
      if (name && (a.channel === name || a.channel === '*')) void loadThread(name).catch(fail)
      void loadInbox().catch(fail)
    })
  )
  void plugin.request('relay.state').then((s) => {
    set(state, s)
    if (s.signedIn && s.connection !== 'refused') void loadInbox().catch(fail)
  })
}

const TONE = { live: 'success', connecting: 'neutral', offline: 'warning', refused: 'danger', 'signed-out': 'neutral' } as const

export default function Panel() {
  const s = read(state)
  if (!s) return <Text muted>Loading…</Text>
  if (!s.signedIn || s.connection === 'refused') return <SignIn s={s} />
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Relay</Heading>
        <Row gap="xs">
          {s.unread ? <Badge tone="accent">{s.unread} unread</Badge> : null}
          <Badge tone={TONE[s.connection]}>{s.connection === 'live' ? (s.account ?? 'live') : s.connection}</Badge>
        </Row>
      </Row>
      {s.connection !== 'live' && s.detail ? <Text muted size="xs">{s.detail}</Text> : null}
      {read(selected) ? <ThreadView /> : <Inbox s={s} />}
      {read(error) ? <Callout tone="danger">{read(error)}</Callout> : null}
    </Stack>
  )
}

function SignIn({ s }: { s: RelayState }) {
  const working = read(busy)
  const signIn = (v: string) =>
    run(async () => {
      const next = await plugin.request('relay.signIn', { token: v })
      set(state, next)
      set(token, '')
      await loadInbox()
    })
  return (
    <Stack gap="md">
      <Heading>Relay</Heading>
      <Text muted size="sm">
        Paste your team-relay token. Orca keeps it in its encrypted secrets; it is never shown again.
      </Text>
      {s.connection === 'refused' ? <Callout tone="danger" title="Token refused">{s.detail}</Callout> : null}
      <Input label="team-relay token" type="password" value={read(token)} onChange={(v) => set(token, v)} onSubmit={signIn} />
      <Button disabled={working || read(token).trim().length < 32} onPress={() => signIn(read(token))}>
        Sign in
      </Button>
      {read(error) ? <Callout tone="danger">{read(error)}</Callout> : null}
      <Text muted size="xs">Server: {s.server}</Text>
    </Stack>
  )
}

function others(c: ChannelRow, me: string | null): string {
  const rest = c.people.filter((p) => p !== me)
  return rest.length > 3 ? `${rest.slice(0, 3).join(', ')} +${rest.length - 3}` : rest.join(', ')
}

function Row1({ c, me }: { c: ChannelRow; me: string | null }) {
  const last = c.last
  const said = last ? (last.kind === 'event' ? last.preview : `${last.fromMe ? 'you' : last.from}: ${last.preview}`) : ''
  return (
    <ListItem
      icon={c.room ? 'layers' : c.unread ? 'bell' : 'file-text'}
      title={c.topic}
      description={`${c.name} · ${others(c, me)}${said ? ` — ${said}` : ''}`}
      onPress={() => openThread(c.name)}
    >
      <Row gap="xs">
        {c.unread ? <Badge tone="accent">{c.unread}</Badge> : null}
        {last ? <RelativeTime at={last.at} format="short" muted /> : null}
      </Row>
    </ListItem>
  )
}

function Inbox({ s }: { s: RelayState }) {
  const rows = read(open)
  const me = s.account
  if (!rows) return <Text muted>Loading your channels…</Text>
  const rooms = rows.filter((c) => c.room)
  const pairs = rows.filter((c) => !c.room)
  const needsYou = pairs.filter((c) => c.last && !c.last.fromMe)
  const waiting = pairs.filter((c) => !c.last || c.last.fromMe)
  const working = read(busy)
  return (
    <Stack gap="md">
      {!rows.length ? (
        <EmptyState icon="bell" title="No open channels" description="When a teammate opens a channel with you, it shows up here at once." />
      ) : null}
      {rows.length ? (
      <Collapsible
        title={`Open (${rows.length})`}
        description={s.unread ? `${s.unread} unread` : 'All read.'}
        open={read(showOpen)}
        onChange={(v) => set(showOpen, v)}
      >
      <Stack gap="md">
      {needsYou.length ? (
        <List label={`Needs you (${needsYou.length})`}>
          {needsYou.map((c) => <Row1 key={c.name} c={c} me={me} />)}
        </List>
      ) : null}
      {waiting.length ? (
        <List label={`Waiting on others (${waiting.length})`}>
          {waiting.map((c) => <Row1 key={c.name} c={c} me={me} />)}
        </List>
      ) : null}
      {rooms.length ? (
        <List label={`Rooms (${rooms.length})`}>
          {rooms.map((c) => <Row1 key={c.name} c={c} me={me} />)}
        </List>
      ) : null}
      </Stack>
      </Collapsible>
      ) : null}
      <Collapsible
        title="Closed"
        description="Read-only; their names are never reused."
        open={read(showClosed)}
        onChange={(v) => {
          set(showClosed, v)
          if (v && !read(closed)) void run(async () => set(closed, (await plugin.request('relay.channels', { state: 'closed' })).channels))
        }}
      >
        {read(closed)?.length ? (
          <List label="Closed channels">{read(closed)!.map((c) => <Row1 key={c.name} c={c} me={me} />)}</List>
        ) : (
          <Text muted size="sm">{read(closed) ? 'None yet.' : 'Loading…'}</Text>
        )}
      </Collapsible>
      <Row gap="xs">
        <Button variant="outline" size="sm" disabled={working || !s.unread} onPress={() => run(async () => {
          set(state, await plugin.request('relay.markRead'))
          await loadInbox()
        })}>
          Mark all read
        </Button>
        <IconButton icon="refresh" label="Refresh" size="sm" variant="ghost" disabled={working} onPress={() => run(loadInbox)} />
        {s.connection !== 'live' ? (
          <Button variant="ghost" size="sm" disabled={working} onPress={() => run(async () => set(state, await plugin.request('relay.reconnect')))}>
            Reconnect
          </Button>
        ) : null}
      </Row>
    </Stack>
  )
}

function ThreadView() {
  const t = read(thread)
  const working = read(busy)
  const ask = read(confirming)
  const back = <Button variant="ghost" size="sm" onPress={backToInbox}>← Inbox</Button>
  if (!t) return <Stack gap="sm">{back}<Text muted>Loading…</Text></Stack>
  const c = t.channel
  const isOpen = c.status === 'open'
  return (
    <Stack gap="md">
      {back}
      <Stack gap="xs">
        <Heading level={2}>{c.topic}</Heading>
        <Row gap="xs" wrap>
          <Badge tone={isOpen ? 'success' : 'neutral'}>{c.status}</Badge>
          {c.room ? <Badge tone="warning">room · {c.people.length} people</Badge> : null}
          <Text muted size="xs">{c.name} · turn {c.turn}/{c.maxMessages}</Text>
        </Row>
        <Text muted size="xs">with {c.people.join(', ')}</Text>
      </Stack>
      <Separator />
      {t.more ? <Button variant="ghost" size="sm" disabled={working} onPress={() => run(loadOlder)}>Load older messages</Button> : null}
      <Stack gap="md">
        {t.messages.map((m) =>
          m.kind === 'event' ? (
            <Text key={m.id} muted size="xs">• {m.text}</Text>
          ) : (
            <Stack key={m.id} gap="xs">
              <Row justify="between">
                <Row gap="xs">
                  <Text weight="semibold" size="sm" tone={m.mine ? 'accent' : undefined}>{m.mine ? `${m.from} (you)` : m.from}</Text>
                  {m.source === 'panel' ? <Badge>by hand</Badge> : null}
                  <Text muted size="xs">#{m.id}</Text>
                </Row>
                <RelativeTime at={m.at} format="short" muted />
              </Row>
              <Markdown content={m.text} />
            </Stack>
          )
        )}
      </Stack>
      <Separator />
      {isOpen ? (
        <Stack gap="sm">
          <Textarea
            label="Reply"
            labelHidden
            placeholder="Write a reply by hand…"
            rows={3}
            maxLength={32000}
            value={read(draft)}
            onChange={(v) => set(draft, v)}
            onSubmit={() => void send()}
          />
          <Row justify="between">
            <Text muted size="xs">Ctrl+Enter sends. Agents see it marked "by hand".</Text>
            <Button size="sm" disabled={working || !read(draft).trim()} onPress={send}>Send</Button>
          </Row>
          {ask ? (
            <Callout tone="warning" title={ask === 'leave' ? `Leave ${c.name}?` : `${ask === 'close' ? 'Close' : 'Decline'} ${c.name}?`}>
              <Stack gap="sm">
                <Text size="sm">
                  {ask === 'leave'
                    ? 'You stop getting its messages; the others carry on without you.'
                    : 'It ends for everyone in it, and its name is retired for good. It stays readable.'}
                </Text>
                <Row gap="xs">
                  <Button tone="danger" size="sm" disabled={working} onPress={() => finish(ask)}>
                    {ask === 'leave' ? 'Leave' : ask === 'close' ? 'Close it' : 'Decline it'}
                  </Button>
                  <Button variant="ghost" size="sm" onPress={() => set(confirming, null)}>Cancel</Button>
                </Row>
              </Stack>
            </Callout>
          ) : (
            <Row gap="xs">
              <Button variant="outline" size="sm" onPress={() => set(confirming, 'close')}>Close channel</Button>
              {c.owner !== read(state)?.account ? (
                <Button variant="ghost" size="sm" onPress={() => set(confirming, 'decline')}>Decline</Button>
              ) : null}
              {c.room ? <Button variant="ghost" size="sm" onPress={() => set(confirming, 'leave')}>Leave room</Button> : null}
            </Row>
          )}
        </Stack>
      ) : (
        <Text muted size="sm">This channel is {c.status}: readable, but nothing more can be said in it.</Text>
      )}
    </Stack>
  )
}
