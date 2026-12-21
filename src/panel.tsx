// Relay's panel (O0). It never talks to the network: it asks the worker with plugin.request and
// hears its posts. No build step: Orca strips the types and compiles the JSX when it loads.
import {
  atom,
  Badge,
  Button,
  Callout,
  EmptyState,
  Heading,
  Input,
  List,
  ListItem,
  plugin,
  read,
  RelativeTime,
  Row,
  set,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import type { RelayState } from './protocol'

const state = atom<RelayState | null>(null)
const token = atom('')
const error = atom<string | null>(null)
const busy = atom(false)

async function ask<K extends 'relay.signIn' | 'relay.signOut' | 'relay.markRead' | 'relay.reconnect'>(
  name: K,
  input?: { token: string }
): Promise<void> {
  set(busy, true)
  set(error, null)
  try {
    const next = (await (input ? plugin.request(name as 'relay.signIn', input) : plugin.request(name as 'relay.markRead'))) as RelayState
    set(state, next)
    if (name === 'relay.signIn') set(token, '')
  } catch (e) {
    set(error, (e as Error).message || 'Something went wrong.')
  } finally {
    set(busy, false)
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('relay.changed', (s) => set(state, s)))
  void plugin.request('relay.state').then((s) => set(state, s))
}

const TONE = { live: 'success', connecting: 'neutral', offline: 'warning', refused: 'danger', 'signed-out': 'neutral' } as const

export default function Panel() {
  const s = read(state)
  const err = read(error)
  const working = read(busy)
  if (!s) return <Text muted>Loading…</Text>

  if (!s.signedIn || s.connection === 'refused') {
    return (
      <Stack gap="md">
        <Heading>Relay</Heading>
        <Text muted size="sm">
          Paste your team-relay token. Orca keeps it in its encrypted secrets; it is never shown again.
        </Text>
        {s.connection === 'refused' ? <Callout tone="danger" title="Token refused">{s.detail}</Callout> : null}
        <Input
          label="team-relay token"
          type="password"
          value={read(token)}
          onChange={(v) => set(token, v)}
          onSubmit={(v) => ask('relay.signIn', { token: v })}
        />
        <Button disabled={working || read(token).trim().length < 32} onPress={() => ask('relay.signIn', { token: read(token) })}>
          Sign in
        </Button>
        {err ? <Callout tone="danger">{err}</Callout> : null}
        <Text muted size="xs">Server: {s.server}</Text>
      </Stack>
    )
  }

  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Relay</Heading>
        <Badge tone={TONE[s.connection]}>{s.connection}</Badge>
      </Row>
      <Row justify="between">
        <Text size="sm">{s.account ? `Signed in as ${s.account}` : 'Signed in'}</Text>
        <Badge tone={s.unread ? 'accent' : 'neutral'}>{s.unread} unread</Badge>
      </Row>
      {s.detail ? <Text muted size="xs">{s.detail}</Text> : null}
      {s.recent.length ? (
        <List label="Recent messages">
          {s.recent.map((r) => (
            <ListItem key={`${r.channel}#${r.id}`} icon="bell" title={`${r.channel} · #${r.id}`} description={`from ${r.from} · turn ${r.turn}`}>
              <RelativeTime at={r.at} muted />
            </ListItem>
          ))}
        </List>
      ) : (
        <EmptyState icon="bell" title="Nothing yet" description="New messages in your channels show up here the moment they are sent." />
      )}
      <Row gap="xs" wrap>
        <Button variant="outline" disabled={working || !s.unread} onPress={() => ask('relay.markRead')}>
          Mark all read
        </Button>
        {s.connection !== 'live' ? (
          <Button variant="outline" disabled={working} onPress={() => ask('relay.reconnect')}>
            Reconnect
          </Button>
        ) : null}
        <Button variant="ghost" tone="danger" disabled={working} onPress={() => ask('relay.signOut')}>
          Sign out
        </Button>
      </Row>
      {err ? <Callout tone="danger">{err}</Callout> : null}
      <Text muted size="xs">
        O0 spike: shows that something arrived. Reading and answering come in O2.
      </Text>
    </Stack>
  )
}
