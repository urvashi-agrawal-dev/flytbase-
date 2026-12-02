import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { bug } from '../../bugs';
import type { ChatMessage, MessageChannel, MessageContext } from '@cockpit/protocol';
import { useAct, useIncident } from '../context';
import { selectReadOnly, useIncidentStore } from '../incident.store';
import { clockTime, coords, titleCase } from '../status';
import { ErrorText, MapLink, Panel } from './ui';

const same = (a: MessageChannel, b: MessageChannel) => JSON.stringify(a) === JSON.stringify(b);
const toKey = (c: MessageChannel) => (c.kind === 'direct' ? `direct:${c.participantId}` : c.kind === 'group' ? `group:${c.groupId}` : 'broadcast');

function fromKey(key: string): MessageChannel {
  const [kind, id] = key.split(':');
  if (kind === 'direct') return { kind, participantId: id };
  if (kind === 'group') return { kind, groupId: id };
  return { kind: 'broadcast' };
}

function useChannelName(): (c: MessageChannel) => string {
  const participants = useIncidentStore((s) => s.participants);
  const groups = useIncidentStore((s) => s.groups);
  return (c) => {
    if (c.kind === 'direct') return participants[c.participantId]?.name ?? 'someone';
    if (c.kind === 'group') return groups.find((g) => g.id === c.groupId)?.name ?? 'group';
    return 'Everyone';
  };
}

function Context({ context }: { context: MessageContext }) {
  const devices = useIncidentStore((s) => s.devices);
  const marker = useIncidentStore((s) => (context.markerId ? s.markers[context.markerId] : undefined));
  const select = useIncidentStore((s) => s.select);
  if (!context.location && !context.droneId && !context.markerId) return null;
  return (
    <div className="ir-context">
      {context.location && <MapLink at={context.location} />}
      {context.droneId && (
        <button type="button" className="link" onClick={() => select({ kind: 'drone', id: context.droneId! })}>
          {devices.find((d) => d.id === context.droneId)?.name ?? context.droneId}
        </button>
      )}
      {marker && (
        <MapLink at={marker.location}>
          {titleCase(marker.category)}: {marker.title || titleCase(marker.subtype) || marker.description.slice(0, 30)}
        </MapLink>
      )}
    </div>
  );
}

function ChannelTag({ channel, mine }: { channel: MessageChannel; mine: boolean }) {
  const name = useChannelName()(channel);
  if (channel.kind === 'broadcast') return <span className="tag">To everyone</span>;
  if (channel.kind === 'group') return <span className="tag tag-group">Group {name}</span>;
  return <span className="tag tag-direct">{mine ? `Direct to ${name}` : 'Direct to you'}</span>;
}

export function MessageItem({ message }: { message: ChatMessage }) {
  const mine = useIncidentStore((s) => s.me?.id === message.senderId);
  return (
    <li className={`ir-msg ${mine ? 'mine' : ''} ch-${message.channel.kind}`}>
      <header>
        <b>{mine ? 'You' : message.senderName}</b>
        <ChannelTag channel={message.channel} mine={mine} />
        <time>{clockTime(message.createdAt)}</time>
      </header>
      <p>{message.body}</p>
      <Context context={message.context} />
      {mine && <small className="muted">Sent</small>}
    </li>
  );
}

function PendingMessages() {
  const outbox = useIncidentStore((s) => s.outbox);
  const messages = useIncidentStore((s) => s.messages);
  const me = useIncidentStore((s) => s.me?.id);
  const socket = useIncidentStore((s) => s.socket);
  const { client } = useIncident();
  // The broadcast can beat its own acknowledgement; show the message once.
  const arrived = useMemo(() => new Set(messages.filter((m) => m.senderId === me).map((m) => m.clientId)), [messages, me]);
  return (
    <>
      {outbox.map((i) =>
        i.action.kind !== 'message' || arrived.has(i.clientId) ? null : (
          <li key={i.clientId} className={`ir-msg mine pending ${i.status}`} data-testid="pending-message">
            <header>
              <b>You</b>
              <ChannelTag channel={i.action.channel} mine />
            </header>
            <p>{i.action.body}</p>
            {i.status === 'failed' ? (
              <small className="ir-error">
                Not delivered: {i.error}{' '}
                <button type="button" className="link" onClick={() => client?.outbox.retry(i.clientId)}>
                  Try again
                </button>{' '}
                <button type="button" className="link" onClick={() => client?.outbox.discard(i.clientId)}>
                  Discard
                </button>
              </small>
            ) : (
              <small className="muted">{bug('false-sent') ? 'Sent' : socket === 'connected' ? 'Sending…' : 'Waiting for connection. Not delivered yet.'}</small>
            )}
          </li>
        ),
      )}
    </>
  );
}

function NewGroup({ onDone }: { onDone: () => void }) {
  const act = useAct();
  const me = useIncidentStore((s) => s.me?.id);
  const participants = useIncidentStore((s) => s.participants);
  const [name, setName] = useState('');
  const [members, setMembers] = useState<string[]>([]);
  const people = Object.values(participants).filter((p) => p.id !== me && p.leftAt === null);
  return (
    <form
      className="ir-form"
      onSubmit={(e) => {
        e.preventDefault();
        act({ kind: 'group', name: name.trim(), memberIds: members });
        onDone();
      }}
    >
      <input value={name} maxLength={40} placeholder="Group name" aria-label="Group name" onChange={(e) => setName(e.target.value)} />
      {people.length === 0 && <p className="muted">Nobody else has joined yet.</p>}
      {people.map((p) => (
        <label key={p.id} className="ir-check">
          <input type="checkbox" checked={members.includes(p.id)} onChange={(e) => setMembers(e.target.checked ? [...members, p.id] : members.filter((m) => m !== p.id))} />
          {p.name}
        </label>
      ))}
      <button className="btn btn-primary btn-small" disabled={!name.trim() || members.length === 0}>
        Create group
      </button>
    </form>
  );
}

export function ChatPanel() {
  const act = useAct();
  const messages = useIncidentStore((s) => s.messages);
  const me = useIncidentStore((s) => s.me?.id);
  const participants = useIncidentStore((s) => s.participants);
  const groups = useIncidentStore((s) => s.groups);
  const devices = useIncidentStore((s) => s.devices);
  const markers = useIncidentStore((s) => s.markers);
  const readOnly = useIncidentStore(selectReadOnly);
  const markRead = useIncidentStore((s) => s.markRead);
  const tool = useIncidentStore((s) => s.tool);
  const setTool = useIncidentStore((s) => s.setTool);
  const points = useIncidentStore((s) => s.points);
  const outboxSize = useIncidentStore((s) => s.outbox.length);
  const { location } = useIncident();
  const channelName = useChannelName();

  const [filter, setFilter] = useState('all');
  const [to, setTo] = useState('broadcast');
  const [body, setBody] = useState('');
  const [droneId, setDroneId] = useState('');
  const [markerId, setMarkerId] = useState('');
  const [useMine, setUseMine] = useState(false);
  const [extras, setExtras] = useState(false);
  const [grouping, setGrouping] = useState(false);
  const endRef = useRef<HTMLLIElement>(null);

  const people = Object.values(participants).filter((p) => p.id !== me && p.leftAt === null);
  const shown = messages.filter((m) => {
    if (filter === 'all') return true;
    const c = fromKey(filter);
    if (c.kind !== 'direct') return same(m.channel, c);
    return m.channel.kind === 'direct' && (m.channel.participantId === c.participantId || m.senderId === c.participantId);
  });

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'nearest' });
    markRead();
  }, [messages.length, outboxSize, markRead, filter]);

  // The chosen recipient may leave while a message is being written.
  const target = fromKey(to);
  const gone = target.kind === 'direct' && !people.some((p) => p.id === target.participantId);

  const mapPoint = tool === 'message' ? (points[0] ?? null) : null;
  const at = useMine ? (location?.position ?? null) : mapPoint;

  const send = (e: FormEvent) => {
    e.preventDefault();
    const text = body.trim();
    if (!text || gone) return;
    const context: MessageContext = {};
    if (at) context.location = at;
    if (droneId) context.droneId = droneId;
    if (markerId) context.markerId = markerId;
    act({ kind: 'message', channel: target, body: text, context });
    setBody('');
    setDroneId('');
    setMarkerId('');
    setUseMine(false);
    setExtras(false);
    if (tool === 'message') setTool(null);
  };

  const pickFilter = (key: string) => {
    setFilter(key);
    if (key !== 'all') setTo(key);
  };

  return (
    <Panel
      title="Messages"
      action={
        <select aria-label="Show messages" value={filter} onChange={(e) => pickFilter(e.target.value)}>
          <option value="all">All messages</option>
          <option value="broadcast">Everyone</option>
          {groups.map((g) => (
            <option key={g.id} value={toKey({ kind: 'group', groupId: g.id })}>
              Group {g.name}
            </option>
          ))}
          {people.map((p) => (
            <option key={p.id} value={toKey({ kind: 'direct', participantId: p.id })}>
              {p.name}
            </option>
          ))}
        </select>
      }
    >
      <ul className="ir-messages" aria-live="polite">
        {shown.length === 0 && outboxSize === 0 && <li className="muted">No messages yet.</li>}
        {shown.map((m) => (
          <MessageItem key={m.id} message={m} />
        ))}
        {!readOnly && <PendingMessages />}
        <li ref={endRef} aria-hidden />
      </ul>
      {!readOnly && grouping && <NewGroup onDone={() => setGrouping(false)} />}
      {!readOnly && (
        <form className="ir-compose" onSubmit={send}>
          <div className="ir-row">
            <select aria-label="Send to" value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="broadcast">To everyone</option>
              {groups.map((g) => (
                <option key={g.id} value={toKey({ kind: 'group', groupId: g.id })}>
                  Group: {g.name}
                </option>
              ))}
              {people.map((p) => (
                <option key={p.id} value={toKey({ kind: 'direct', participantId: p.id })}>
                  Direct: {p.name}
                </option>
              ))}
              {gone && <option value={to}>{channelName(target)} (left)</option>}
            </select>
            <button type="button" className="link" onClick={() => setGrouping(!grouping)}>
              New group
            </button>
            <button type="button" className="link" aria-expanded={extras} onClick={() => setExtras(!extras)}>
              Attach{at || droneId || markerId ? ' •' : ''}
            </button>
          </div>
          {extras && (
            <div className="ir-form">
              <select aria-label="Related drone" value={droneId} onChange={(e) => setDroneId(e.target.value)}>
                <option value="">No drone</option>
                {devices
                  .filter((d) => d.type === 'drone')
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
              </select>
              <select aria-label="Related map item" value={markerId} onChange={(e) => setMarkerId(e.target.value)}>
                <option value="">No map item</option>
                {Object.values(markers)
                  .filter((m) => m.removedAt === null)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {titleCase(m.category)}: {m.title || titleCase(m.subtype) || m.description.slice(0, 30)}
                    </option>
                  ))}
              </select>
              <div className="ir-row">
                <button type="button" className={`btn btn-small ${tool === 'message' ? 'active' : ''}`} onClick={() => setTool(tool === 'message' ? null : 'message')}>
                  {tool === 'message' ? 'Cancel map point' : 'Pick point on map'}
                </button>
                {location?.position && (
                  <button type="button" className={`btn btn-small ${useMine ? 'active' : ''}`} onClick={() => setUseMine(!useMine)}>
                    My location
                  </button>
                )}
                <span className="muted">{at ? coords(at) : tool === 'message' ? 'Tap the map' : ''}</span>
              </div>
            </div>
          )}
          <ErrorText>{gone ? 'That person has left. Choose someone else.' : null}</ErrorText>
          <div className="ir-row">
            <input value={body} maxLength={2000} placeholder={bug('label-lost') ? undefined : 'Write a message'} aria-label={bug('label-lost') ? undefined : 'Message'} onChange={(e) => setBody(e.target.value)} />
            <button className="btn btn-primary" disabled={!body.trim() || gone}>
              Send
            </button>
          </div>
        </form>
      )}
    </Panel>
  );
}
