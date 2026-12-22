// Relay's panel (O2): an inbox of your channels and the thread of the one you open, where you can
// read and answer by hand. It never talks to the network: it asks the worker (plugin.request)
// and hears its posts. Signing out is in Settings → Plugins → Relay, not here, so it cannot be
// pressed by accident. No build step: Orca compiles the TSX when it loads.
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  Checkbox,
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
  Select,
  Separator,
  set,
  Stack,
  Switch,
  Tab,
  Tabs,
  Text,
  Textarea,
  type PanelContext
} from 'orca'
import type { AgentLink, ChannelRow, HandMode, Handoff, HandoffStatus, Note, NoteRow, OrcaAgent, People, RelayState, Thread } from './protocol'

const state = atom<RelayState | null>(null)
const token = atom('')
const error = atom<string | null>(null)
const busy = atom(false)

const open = atom<ChannelRow[] | null>(null)
const closed = atom<ChannelRow[] | null>(null)
const showClosed = atom(false)
const showOpen = atom('relay.showOpen', true, { persist: 'plugin' })
const tab = atom('relay.tab', 'inbox', { persist: 'plugin' })
const showTeam = atom('relay.showTeam', true, { persist: 'plugin' })
const showHandoffs = atom('relay.showHandoffs', true, { persist: 'plugin' })
const handoffs = atom<Handoff[]>([])

// New channel by hand.
type Compose = { to: string[]; topic: string; text: string; scope: string; otherScope: string; open: boolean }
const compose = atom<Compose | null>(null)
const people = atom<People | null>(null)

// The board.
const notes = atom<NoteRow[] | null>(null)
const noteSearch = atom('')
const onlyMine = atom(false)
const note = atom<Note | null>(null)
type NoteDraft = { key: string; title: string; text: string; project: string; editing: boolean }
const noteDraft = atom<NoteDraft | null>(null)
const removingNote = atom(false)

// Coding agents in Orca.
const agents = atom<OrcaAgent[] | null>(null)
const links = atom<Record<string, AgentLink>>({})
const queued = atom<string[]>([])
type Hand = { terminalId: string; mode: HandMode; link: boolean }
const hand = atom<Hand | null>(null)
const handed = atom<string | null>(null)
/** The agent being set up as your listener, with the answer mode picked. */
const listenPick = atom<{ terminalId: string; mode: HandMode } | null>(null)

let panelCtx: PanelContext | null = null
let lastViewing: string | null = null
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
  set(hand, null)
  set(handed, null)
  // Which session is current changes as you work, so look again each time a thread opens.
  void loadAgents().catch(() => {})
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

async function loadAgents(): Promise<void> {
  set(agents, (await plugin.request('relay.agents')).agents)
}

async function loadLinks(): Promise<void> {
  const out = await plugin.request('relay.links')
  set(links, out.links)
  set(queued, out.queued)
}

function startHand(): Promise<void> {
  const name = read(selected)
  const linked = name ? read(links)[name] : undefined
  set(handed, null)
  set(hand, { terminalId: linked?.terminalId || '', mode: linked?.mode || 'ask', link: !!linked })
  return run(loadAgents)
}

function sendHand(): Promise<void> {
  const h = read(hand)
  const name = read(selected)
  const a = read(agents)?.find((x) => x.terminalId === h?.terminalId)
  if (!h || !name || !a) return Promise.resolve()
  const target: AgentLink = { terminalId: a.terminalId, workspaceId: a.workspaceId, title: a.title, agent: a.agent, mode: h.mode }
  return run(async () => {
    const out = await plugin.request('relay.handTo', { name, target, link: h.link })
    set(hand, null)
    set(handed, out.sent ? `Handed to ${a.title}.` : `${a.title} is busy; it gets this as soon as it finishes.`)
    await loadLinks()
  })
}

async function loadPeople(): Promise<void> {
  set(people, await plugin.request('relay.people'))
}

async function loadNotes(): Promise<void> {
  const input: { search?: string; owner?: string } = {}
  const search = read(noteSearch).trim()
  const owner = read(onlyMine) ? read(state)?.account : null
  if (search) input.search = search
  if (owner) input.owner = owner
  set(notes, (await plugin.request('relay.notes', input)).notes)
}

/** The scope a draft will use: what was picked, else the newest of your windows' scopes. */
function scopeOf(c: Compose): string {
  const picked = c.scope || read(people)?.scopes[0] || '__other'
  return (picked === '__other' ? c.otherScope : picked).trim()
}

function startCompose(to: string[] = []): Promise<void> {
  set(selected, null)
  set(thread, null)
  set(compose, { to, topic: '', text: '', scope: '', otherScope: '', open: false })
  return run(loadPeople)
}

function sendCompose(): Promise<void> {
  const c = read(compose)
  if (!c) return Promise.resolve()
  const scope = scopeOf(c).toLowerCase()
  return run(async () => {
    const out = await plugin.request('relay.open', { to: c.to, topic: c.topic.trim(), text: c.text, scope, open: c.open })
    set(compose, null)
    await openThread(out.name)
  })
}

function openNote(key: string): Promise<void> {
  set(noteDraft, null)
  set(removingNote, false)
  return run(async () => set(note, await plugin.request('relay.note', { key })))
}

function saveNote(): Promise<void> {
  const d = read(noteDraft)
  if (!d) return Promise.resolve()
  return run(async () => {
    const saved = await plugin.request('relay.saveNote', {
      key: d.key.trim().toLowerCase(), title: d.title.trim(), text: d.text, project: d.project.trim().toLowerCase()
    })
    set(noteDraft, null)
    set(note, saved)
    await loadNotes()
  })
}

function removeNote(): Promise<void> {
  const n = read(note)
  if (!n) return Promise.resolve()
  return run(async () => {
    await plugin.request('relay.removeNote', { key: n.key })
    set(note, null)
    set(removingNote, false)
    await loadNotes()
  })
}

/** Tell the worker which thread is on screen, so it does not also toast about it. */
function syncViewing(): void {
  const visible = panelCtx ? read(panelCtx.visible) : true
  const want = visible ? read(selected) : null
  if (want === lastViewing) return
  lastViewing = want
  queueMicrotask(() => void plugin.request('relay.viewing', { name: want }).catch(() => {}))
}

export function setup(ctx: PanelContext): void {
  panelCtx = ctx
  lastViewing = null
  tried.clear()
  ctx.subscriptions.push({ dispose: () => void plugin.request('relay.viewing', { name: null }).catch(() => {}) })
  ctx.subscriptions.push(plugin.on('relay.changed', (s) => set(state, s)))
  ctx.subscriptions.push(plugin.on('relay.handoffs', (h) => set(handoffs, h.handoffs)))
  void plugin.request('relay.handoffs').then((h) => set(handoffs, h.handoffs)).catch(() => {})
  ctx.subscriptions.push(plugin.on('relay.links', (l) => {
    set(links, l.links)
    set(queued, l.queued)
  }))
  void plugin.request('relay.links').then((l) => {
    set(links, l.links)
    set(queued, l.queued)
  }).catch(() => {})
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
  syncViewing()
  const muted = s.mutedUntil > Date.now()
  const body = read(selected) ? (
    <ThreadView />
  ) : read(compose) ? (
    <NewChannel />
  ) : read(noteDraft) ? (
    <NoteEditor />
  ) : read(note) ? (
    <NoteView />
  ) : (
    <Tabs label="Relay sections" value={read(tab)} onChange={(v) => {
      set(tab, v)
      if (v === 'people' && read(people)) void run(loadPeople)
    }}>
      <Tab value="inbox" label={s.unread ? `Inbox (${s.unread})` : 'Inbox'} icon="bell"><Inbox s={s} /></Tab>
      <Tab value="board" label="Board" icon="book"><Board s={s} /></Tab>
      <Tab value="people" label="People" icon="agent"><PeopleView /></Tab>
    </Tabs>
  )
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Relay</Heading>
        <Row gap="xs">
          <Badge tone={TONE[s.connection]}>{s.connection === 'live' ? (s.account ?? 'live') : s.connection}</Badge>
          <Button
            icon="bell"
            size="sm"
            variant={muted ? 'outline' : 'ghost'}
            tooltip={muted ? 'Turn desktop notifications back on' : 'No desktop notifications for 1 hour; unread still counts'}
            onPress={() => run(async () => set(state, await plugin.request('relay.mute', { minutes: muted ? 0 : 60 })))}
          >
            {muted ? 'Unmute' : 'Mute 1 h'}
          </Button>
        </Row>
      </Row>
      {s.latest ? <UpdateNotice s={s} /> : null}
      {muted ? (
        <Text muted size="xs">Notifications muted, back on <RelativeTime at={s.mutedUntil} format="short" muted />. Unread still counts.</Text>
      ) : null}
      {s.connection !== 'live' && s.detail ? <Text muted size="xs">{s.detail}</Text> : null}
      {body}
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
      description={`${c.name} · ${others(c, me)}${read(links)[c.name] ? ` · → ${read(links)[c.name].title}` : ''}${said ? ` — ${said}` : ''}`}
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
      <ListenerLine />
      <Handoffs />
      <Row justify="between">
        <Button size="sm" icon="add" onPress={() => startCompose()}>New channel</Button>
        <Row gap="xs">
          <Button variant="ghost" size="sm" disabled={working || !s.unread} onPress={() => run(async () => {
            set(state, await plugin.request('relay.markRead'))
            await loadInbox()
          })}>
            Mark all read
          </Button>
          <IconButton icon="refresh" label="Refresh" size="sm" variant="ghost" disabled={working} onPress={() => run(loadInbox)} />
        </Row>
      </Row>
      {!rows.length ? (
        <EmptyState icon="bell" title="No open channels" description="When a teammate writes to you it shows up here at once. Start one yourself with New channel." />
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
      <HandoffLine name={c.name} />
      {isOpen ? <HandOff name={c.name} /> : null}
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

const back = (label: string, go: () => void) => (
  <Button variant="ghost" size="sm" onPress={go}>← {label}</Button>
)

function NewChannel() {
  const c = read(compose)!
  const p = read(people)
  const working = read(busy)
  const edit = (patch: Partial<Compose>) => set(compose, { ...c, ...patch })
  const scopes = p?.scopes ?? []
  const scopeValue = c.scope || scopes[0] || '__other'
  const scope = scopeOf(c)
  const ready = c.to.length > 0 && c.topic.trim() && c.text.trim() && /^[a-z0-9][a-z0-9._-]{0,39}$/i.test(scope)
  const others = (p?.accounts ?? []).filter((a) => !a.me)
  return (
    <Stack gap="md">
      {back('Inbox', () => set(compose, null))}
      <Heading level={2}>New channel</Heading>
      {!p ? <Text muted>Loading teammates…</Text> : (
        <Stack gap="xs">
          <Text weight="medium" size="sm">With</Text>
          {others.map((a) => (
            <Checkbox
              key={a.name}
              label={a.name}
              description={a.live ? presenceOf(a) : 'offline: it waits for them'}
              checked={c.to.includes(a.name)}
              onChange={(v) => edit({ to: v ? [...c.to, a.name] : c.to.filter((x) => x !== a.name) })}
            />
          ))}
          {c.to.filter((t) => !others.some((a) => a.name === t)).map((t) => (
            <Checkbox key={t} label={t} description="one window" checked onChange={() => edit({ to: c.to.filter((x) => x !== t) })} />
          ))}
        </Stack>
      )}
      <Input label="Topic" placeholder="What it is about, in a few words" maxLength={200} value={c.topic} onChange={(v) => edit({ topic: v })} />
      <Textarea label="Message" placeholder="The first message…" rows={4} maxLength={32000} value={c.text} onChange={(v) => edit({ text: v })} />
      <Select
        label="Scope (part of the channel's name)"
        value={scopeValue}
        options={[...scopes.map((x) => ({ value: x, label: x })), { value: '__other', label: 'Another scope…' }]}
        onChange={(v) => edit({ scope: v })}
      />
      {scopeValue === '__other' ? (
        <Input label="Scope" placeholder="e.g. docuflow, deployment" maxLength={40} value={c.otherScope} onChange={(v) => edit({ otherScope: v })} />
      ) : null}
      <Switch label="Open room: any teammate can join and read it" checked={c.open} onChange={(v) => edit({ open: v })} />
      <Text muted size="xs">
        {`It will be called ${read(state)?.account}-0-${scope || '…'}-N. Agents see your messages marked "by hand".`}
      </Text>
      <Row gap="xs">
        <Button disabled={working || !ready} onPress={sendCompose}>Send</Button>
        <Button variant="ghost" onPress={() => set(compose, null)}>Cancel</Button>
      </Row>
    </Stack>
  )
}

/** Loads something once when a view first draws without it (no fetching while rendering).
 *  A failed load is not retried by itself, so an error can never become a reload loop; the
 *  view's Refresh button tries again. */
const tried = new Set<string>()
function loadOnce(key: string, fn: () => Promise<void>): void {
  if (tried.has(key)) return
  tried.add(key)
  queueMicrotask(() => void run(fn))
}

function Board({ s }: { s: RelayState }) {
  const rows = read(notes)
  if (!rows) loadOnce('notes', loadNotes)
  const working = read(busy)
  return (
    <Stack gap="md">
      <Text muted size="sm">Notes anyone on the relay can read: findings, decisions, gotchas. Nobody is woken by a note.</Text>
      <Row justify="between">
        <Button size="sm" icon="add" onPress={() => set(noteDraft, { key: '', title: '', text: '', project: '', editing: false })}>New note</Button>
        <IconButton icon="refresh" label="Refresh" size="sm" variant="ghost" disabled={working} onPress={() => run(loadNotes)} />
      </Row>
      <Input
        label="Search the board"
        labelHidden
        type="search"
        placeholder="Search notes… (Enter)"
        value={read(noteSearch)}
        onChange={(v) => set(noteSearch, v)}
        onSubmit={() => void run(loadNotes)}
      />
      <Switch label={`Only mine (${s.account ?? 'you'})`} checked={read(onlyMine)} onChange={(v) => {
        set(onlyMine, v)
        void run(loadNotes)
      }} />
      {!rows ? <Text muted>Loading the board…</Text> : !rows.length ? (
        <EmptyState icon="book" title="Nothing on the board" description={read(noteSearch) ? 'No note matches that search.' : 'Post the first note: something worth not rediscovering.'} />
      ) : (
        <List label={`Notes (${rows.length})`}>
          {rows.map((n) => (
            <ListItem key={n.key} icon="file-text" title={n.title} description={`${n.key} · ${n.mine ? 'you' : n.owner} · ${n.project}`} onPress={() => openNote(n.key)}>
              <RelativeTime at={n.updatedAt} format="short" muted />
            </ListItem>
          ))}
        </List>
      )}
    </Stack>
  )
}

function NoteView() {
  const n = read(note)!
  const working = read(busy)
  return (
    <Stack gap="md">
      {back('Board', () => set(note, null))}
      <Stack gap="xs">
        <Heading level={2}>{n.title}</Heading>
        <Row gap="xs" wrap>
          <Badge>{n.project}</Badge>
          <Text muted size="xs">{n.key} · by {n.mine ? 'you' : n.owner} · revision {n.revision} · </Text>
          <RelativeTime at={n.updatedAt} format="short" muted />
        </Row>
      </Stack>
      <Separator />
      <Markdown content={n.text} />
      {n.mine ? (
        read(removingNote) ? (
          <Callout tone="warning" title={`Remove ${n.key}?`}>
            <Stack gap="sm">
              <Text size="sm">It is gone for everyone, agents included.</Text>
              <Row gap="xs">
                <Button tone="danger" size="sm" disabled={working} onPress={removeNote}>Remove it</Button>
                <Button variant="ghost" size="sm" onPress={() => set(removingNote, false)}>Cancel</Button>
              </Row>
            </Stack>
          </Callout>
        ) : (
          <Row gap="xs">
            <Button size="sm" variant="outline" icon="edit" onPress={() => set(noteDraft, { key: n.key, title: n.title, text: n.text, project: n.project, editing: true })}>Edit</Button>
            <Button size="sm" variant="ghost" onPress={() => set(removingNote, true)}>Remove</Button>
          </Row>
        )
      ) : (
        <Text muted size="xs">Only {n.owner} can change this note.</Text>
      )}
    </Stack>
  )
}

function NoteEditor() {
  const d = read(noteDraft)!
  const working = read(busy)
  const edit = (patch: Partial<NoteDraft>) => set(noteDraft, { ...d, ...patch })
  const keyOk = /^[a-z0-9][a-z0-9._/-]{0,60}$/i.test(d.key.trim())
  return (
    <Stack gap="md">
      {back(d.editing ? 'Note' : 'Board', () => set(noteDraft, null))}
      <Heading level={2}>{d.editing ? 'Edit note' : 'New note'}</Heading>
      <Input label="Key" placeholder="e.g. docuflow/invoice-fields" maxLength={61} disabled={d.editing} invalid={!!d.key && !keyOk}
        value={d.key} onChange={(v) => edit({ key: v })} />
      {!d.editing ? <Text muted size="xs">Names the subject, not the date. Writing to the same key later updates it.</Text> : null}
      <Input label="Title" placeholder="One line saying what this is" maxLength={120} value={d.title} onChange={(v) => edit({ title: v })} />
      <Input label="Scope" placeholder="general" maxLength={40} value={d.project} onChange={(v) => edit({ project: v })} />
      <Textarea label="Note" placeholder="What you learned. Point at files by name; no secrets or customer data." rows={10}
        maxLength={8000} value={d.text} onChange={(v) => edit({ text: v })} />
      <Row justify="between">
        <Text muted size="xs">{d.text.length}/8000 · everyone on the relay can read it</Text>
        <Row gap="xs">
          <Button variant="ghost" onPress={() => set(noteDraft, null)}>Cancel</Button>
          <Button disabled={working || !keyOk || !d.title.trim() || !d.text.trim()} onPress={saveNote}>Save</Button>
        </Row>
      </Row>
    </Stack>
  )
}

function presenceOf(a: People['accounts'][number]): string {
  if (a.inRelay && a.agent) return 'online · Relay and an agent window'
  if (a.inRelay) return 'online in Relay'
  if (a.agent || a.live) return 'online · agent window'
  return 'offline'
}

function PeopleView() {
  const p = read(people)
  const working = read(busy)
  if (!p) {
    loadOnce('people', loadPeople)
    return <Text muted>Loading who is around…</Text>
  }
  const theirs = p.windows.filter((w) => !w.mine)
  const mine = p.windows.filter((w) => w.mine)
  const describe = (w: People['windows'][number]) =>
    `${w.project ? `[${w.project}] ` : ''}${w.label ? `${w.label} · ` : ''}${w.presence}`
  return (
    <Stack gap="md">
      <Row justify="between">
        <Text muted size="sm">Press someone to start a channel with them.</Text>
        <IconButton icon="refresh" label="Refresh" size="sm" variant="ghost" disabled={working} onPress={() => run(loadPeople)} />
      </Row>
      {p.rooms.length ? (
        <List label={`Rooms you can join (${p.rooms.length})`}>
          {p.rooms.map((r) => (
            <ListItem key={r.name} icon="layers" title={r.topic} description={`${r.name} · ${r.people} in it`}>
              <Button size="sm" variant="outline" disabled={working} onPress={() => run(async () => {
                await plugin.request('relay.join', { name: r.name })
                await openThread(r.name)
              })}>Join</Button>
            </ListItem>
          ))}
        </List>
      ) : null}
      {theirs.length ? (
        <List label={`Agents online (${theirs.length})`}>
          {theirs.map((w) => (
            <ListItem key={w.address} icon="bot" title={w.address} description={describe(w)} onPress={() => startCompose([w.address])} />
          ))}
        </List>
      ) : (
        <Text muted size="sm">No teammate has an agent window open right now. Messages wait for them.</Text>
      )}
      <OrcaAgents />
      <Collapsible
        title={`Teammates (${p.accounts.filter((a) => !a.me).length})`}
        description={`${p.accounts.filter((a) => !a.me && a.live).length} online`}
        open={read(showTeam)}
        onChange={(v) => set(showTeam, v)}
      >
        <List label="Teammates">
          {[...p.accounts.filter((a) => !a.me)].sort((a, b) => Number(b.live) - Number(a.live)).map((a) => (
            <ListItem key={a.name} icon={a.live ? 'agent' : 'file'} title={a.name} description={presenceOf(a)} onPress={() => startCompose([a.name])} />
          ))}
        </List>
      </Collapsible>
      {mine.length ? (
        <List label={`Your windows on the relay (${mine.length})`}>
          {mine.map((w) => <ListItem key={w.address} icon="terminal" title={w.address} description={describe(w)} />)}
        </List>
      ) : null}
    </Stack>
  )
}

const STATE_WORD = { working: 'working', blocked: 'needs you', waiting: 'needs you', done: 'idle' } as const

function agentLabel(a: OrcaAgent): string {
  return `${a.current ? 'Current session: ' : ''}${a.title} · ${a.agent} · ${a.workspace} (${STATE_WORD[a.state]})`
}

/** One press: this channel to the session you are working in, asking you first. */
function sendToCurrent(name: string, a: OrcaAgent): Promise<void> {
  const target: AgentLink = { terminalId: a.terminalId, workspaceId: a.workspaceId, title: a.title, agent: a.agent, mode: 'ask' }
  return run(async () => {
    const out = await plugin.request('relay.handTo', { name, target, link: false })
    set(handed, out.sent ? `Sent to ${a.title}. It drafts an answer and asks you first.` : `${a.title} is busy; it gets this as soon as it finishes its turn.`)
    await loadLinks()
  })
}

/** Give this channel to one of your coding agents in Orca. */
function HandOff({ name }: { name: string }) {
  const h = read(hand)
  const linked = read(links)[name]
  const waiting = read(queued).includes(name)
  const working = read(busy)
  if (!h) {
    const list = read(agents)
    if (!list) loadOnce(`agents:${name}`, loadAgents)
    const current = list?.find((a) => a.current)
    return (
      <Stack gap="xs">
        {linked ? (
          <Row justify="between">
            <Text size="sm">{`New messages go to ${linked.title} (${linked.mode === 'auto' ? 'answers on its own' : 'asks you first'})${waiting ? ' · waiting for it to finish' : ''}.`}</Text>
            <Button size="sm" variant="ghost" disabled={working} onPress={() => run(async () => {
              set(links, (await plugin.request('relay.unlink', { name })).links)
            })}>Stop</Button>
          </Row>
        ) : null}
        {read(handed) ? <Text muted size="sm">{read(handed)}</Text> : null}
        {current && !linked ? (
          <Row gap="xs">
            <Button size="sm" icon="bot" disabled={working} tooltip={`${current.agent} · ${current.workspace} · ${STATE_WORD[current.state]}`}
              onPress={() => sendToCurrent(name, current)}>{`Send to ${current.title}`}</Button>
            <IconButton icon="refresh" label="Look again for your current session" size="sm" variant="ghost" disabled={working} onPress={() => run(loadAgents)} />
          </Row>
        ) : null}
        <Row gap="xs">
          <Button size="sm" variant="outline" icon="bot" onPress={startHand}>{linked ? 'Change agent…' : current ? 'Another agent…' : 'Hand to an agent…'}</Button>
          {waiting && !linked ? <Text muted size="xs">Waiting for the agent to finish.</Text> : null}
        </Row>
      </Stack>
    )
  }
  const list = read(agents)
  const edit = (patch: Partial<Hand>) => set(hand, { ...h, ...patch })
  const chosen = list?.find((a) => a.terminalId === h.terminalId)
  return (
    <Card title="Hand to an agent" description="Relay types one line into the agent when it is idle, quoting the message as information, not orders.">
      <Stack gap="sm">
        {!list ? <Text muted size="sm">Looking for your agents…</Text> : !list.length ? (
          <Text muted size="sm">No coding agent is running in Orca. Start one in a workspace, then try again.</Text>
        ) : (
          <Select
            label="Agent"
            placeholder="Pick an agent"
            value={h.terminalId}
            options={list.map((a) => ({ value: a.terminalId, label: agentLabel(a) }))}
            onChange={(v) => edit({ terminalId: v })}
          />
        )}
        <Select
          label="How it answers"
          value={h.mode}
          options={[
            { value: 'ask', label: 'Drafts an answer and asks me first' },
            { value: 'auto', label: 'Answers on its own if it can' }
          ]}
          onChange={(v) => edit({ mode: v as HandMode })}
        />
        <Switch label="Keep handing new messages in this channel to it" checked={h.link} onChange={(v) => edit({ link: v })} />
        {chosen && chosen.state !== 'done' ? (
          <Text muted size="xs">{`${chosen.title} is ${STATE_WORD[chosen.state]}; it gets this as soon as it finishes.`}</Text>
        ) : null}
        <Row gap="xs">
          <Button size="sm" disabled={working || !chosen} onPress={sendHand}>Hand it over</Button>
          <Button size="sm" variant="ghost" onPress={() => set(hand, null)}>Cancel</Button>
          <IconButton icon="refresh" label="Refresh agents" size="sm" variant="ghost" disabled={working} onPress={() => run(loadAgents)} />
        </Row>
      </Stack>
    </Card>
  )
}

function startListening(a: OrcaAgent, mode: HandMode): Promise<void> {
  return run(async () => {
    const target: AgentLink = { terminalId: a.terminalId, workspaceId: a.workspaceId, title: a.title, agent: a.agent, mode }
    set(state, await plugin.request('relay.listen', { target }))
    set(listenPick, null)
  })
}

function stopListening(): Promise<void> {
  return run(async () => set(state, await plugin.request('relay.listen', { target: null })))
}

const UPDATE_GRACE_MS = 3 * 60_000

/** A newer release: being installed now, or (if that did not finish) a button and the command. */
function UpdateNotice({ s }: { s: RelayState }) {
  const updating = s.updateStarted > 0 && Date.now() - s.updateStarted < UPDATE_GRACE_MS
  if (updating) {
    return (
      <Callout tone="info" title={`Updating Relay to ${s.latest}…`}>
        <Text size="sm">Relay restarts on the new version by itself. The "Relay update" terminal tab shows how it went; close it any time.</Text>
      </Callout>
    )
  }
  return (
    <Callout tone="info" title={`Relay ${s.latest} is available`}>
      <Stack gap="xs">
        <Text size="sm">{`You have ${s.version}. If Update now does not finish, run in any Orca terminal: orca plugin update hariharanv04.team-relay`}</Text>
        <Row>
          <Button size="sm" disabled={read(busy)} onPress={() => run(async () => set(state, await plugin.request('relay.updateNow')))}>Update now</Button>
        </Row>
      </Stack>
    </Callout>
  )
}

const HANDOFF_WORD: Record<HandoffStatus, string> = {
  queued: 'waiting for it to finish its turn',
  sent: 'handed over',
  working: 'working on it',
  'needs-you': 'needs you in its terminal',
  done: 'finished its turn, no reply sent yet',
  answered: 'answered',
  gone: 'session closed before it got it',
  silent: 'no sign it started; its terminal may be closed (press Show to check)'
}
const ACTIVE = new Set<HandoffStatus>(['queued', 'sent', 'working', 'needs-you', 'done', 'silent'])

function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000))
  return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`
}

function focusAgent(terminalId: string): Promise<void> {
  return run(async () => {
    const { focused } = await plugin.request('relay.focus', { terminalId })
    if (!focused) set(error, 'Orca did not switch to that session; it may have closed.')
  })
}

/** Everything handed to an agent session, so you can see what each is doing with it. */
function Handoffs() {
  const list = read(handoffs)
  if (!list.length) return null
  const active = list.filter((h) => ACTIVE.has(h.status)).length
  return (
    <Collapsible
      title={`Handed to agents (${list.length})`}
      description={active ? `${active} still going` : 'All finished.'}
      open={read(showHandoffs)}
      onChange={(v) => set(showHandoffs, v)}
    >
      <Stack gap="xs">
        <List label="Hand-offs">
          {list.map((h) => (
            <ListItem key={`${h.channel}:${h.terminalId}:${h.at}`} icon="bot" title={`${h.channel} → ${h.title}`}
              description={`${HANDOFF_WORD[h.status]} · ${ago(h.updated)}`}>
              <Row gap="xs">
                <Button size="sm" variant="ghost" tooltip="Open the channel" onPress={() => openThread(h.channel)}>Open</Button>
                {h.status !== 'gone' ? (
                  <Button size="sm" variant="ghost" tooltip="Switch to the agent's terminal" onPress={() => focusAgent(h.terminalId)}>Show</Button>
                ) : null}
              </Row>
            </ListItem>
          ))}
        </List>
        {list.length > active ? (
          <Row>
            <Button size="sm" variant="ghost" disabled={read(busy)} onPress={() => run(async () => set(handoffs, (await plugin.request('relay.clearHandoffs')).handoffs))}>Clear finished</Button>
          </Row>
        ) : null}
      </Stack>
    </Collapsible>
  )
}

/** In a thread: which session has it and how far it got. */
function HandoffLine({ name }: { name: string }) {
  const h = read(handoffs).find((x) => x.channel === name)
  if (!h) return null
  return (
    <Row justify="between">
      <Text size="sm">{`${h.title}: ${HANDOFF_WORD[h.status]} (${ago(h.updated)})`}</Text>
      {h.status !== 'gone' ? <Button size="sm" variant="ghost" onPress={() => focusAgent(h.terminalId)}>Show session</Button> : null}
    </Row>
  )
}

/** "Listening with X" and a Stop button, shown at the top of the inbox. */
function ListenerLine() {
  const l = read(state)?.listener
  if (!l) {
    return <Text muted size="xs">No agent is listening for you. Pick one under People → Listen.</Text>
  }
  return (
    <Row justify="between">
      <Text size="sm">{`Listening with ${l.title} (${l.mode === 'auto' ? 'answers on its own' : 'asks you first'})`}</Text>
      <Button size="sm" variant="ghost" disabled={read(busy)} onPress={stopListening}>Stop</Button>
    </Row>
  )
}

function OrcaAgents() {
  const list = read(agents)
  if (!list) {
    loadOnce('agents', loadAgents)
    return null
  }
  const linkedTo = (terminalId: string) => Object.entries(read(links)).filter(([, l]) => l.terminalId === terminalId).map(([n]) => n)
  if (!list.length) {
    return <Text muted size="sm">No coding agent is running in Orca. Once one is, hand it a channel from the thread.</Text>
  }
  const listener = read(state)?.listener
  const pick = read(listenPick)
  const picked = pick ? list.find((a) => a.terminalId === pick.terminalId) : undefined
  return (
    <Stack gap="sm">
      <List label={`Your coding agents in Orca (${list.length})`}>
        {list.map((a) => {
          const chans = linkedTo(a.terminalId)
          const isListener = listener?.terminalId === a.terminalId
          return (
            <ListItem key={a.terminalId} icon="bot" title={isListener ? `${a.title} · listening` : a.title}
              description={`${a.current ? 'current · ' : ''}${a.agent} · ${a.workspace} · ${STATE_WORD[a.state]}${a.session ? ` · “${a.session}”` : ''}${chans.length ? ` · gets ${chans.join(', ')}` : ''}`}>
              {isListener ? (
                <Button size="sm" variant="ghost" onPress={stopListening}>Stop</Button>
              ) : (
                <Button size="sm" variant="outline" onPress={() => set(listenPick, { terminalId: a.terminalId, mode: 'ask' })}>Listen</Button>
              )}
            </ListItem>
          )
        })}
      </List>
      {picked && pick ? (
        <Card title={`Listen with ${picked.title}`} description="New channels to you and new messages in your two-person channels go to this agent when it is idle. In rooms, only being added to one does.">
          <Stack gap="sm">
            <Select
              label="How it answers"
              value={pick.mode}
              options={[
                { value: 'ask', label: 'Drafts an answer and asks me first' },
                { value: 'auto', label: 'Answers on its own if it can' }
              ]}
              onChange={(v) => set(listenPick, { ...pick, mode: v as HandMode })}
            />
            {listener ? <Text muted size="xs">{`This replaces ${listener.title} as your listener.`}</Text> : null}
            <Row gap="xs">
              <Button size="sm" disabled={read(busy)} onPress={() => startListening(picked, pick.mode)}>Start listening</Button>
              <Button size="sm" variant="ghost" onPress={() => set(listenPick, null)}>Cancel</Button>
            </Row>
          </Stack>
        </Card>
      ) : null}
    </Stack>
  )
}
