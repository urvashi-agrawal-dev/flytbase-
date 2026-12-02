import { HAZARD_TYPES, INCIDENT_EVENTS, MARKER_CATEGORIES, SEVERITIES, ZONE_TYPES } from '@cockpit/protocol';
import type { ActionRequest, CreateMarkerInput, IncidentAction, MessageChannel, MessageContext } from '@cockpit/protocol';
import { bug } from '../bugs.js';
import { ApiError, badRequest, notFound } from './errors.js';
import type { Actor, IncidentService } from './service.js';
import { idList, latLng, number, oneOf, optionalLatLng, text } from './validate.js';

const label = (s: string) => s.replace(/_/g, ' ');
const MAX_POLYGON_POINTS = 100;

type Of<K extends IncidentAction['kind']> = Extract<IncidentAction, { kind: K }>;

/**
 * Runs one client action exactly once. A retry after a lost acknowledgement
 * carries the same clientId and gets the first result back.
 */
export function runAction(svc: IncidentService, actor: Actor, req: Partial<ActionRequest> | null | undefined): { id: string } {
  const clientId = text(req?.clientId, 'clientId', { min: 8, max: 64 });
  const action = req?.action;
  if (!action || typeof action !== 'object') throw badRequest('action is required');
  const done = svc.content.actionResult(actor.participant.id, clientId);
  if (done) return { id: done };
  svc.assertActive(actor.incidentId);
  return svc.transaction(() => {
    const id = dispatch(svc, actor, clientId, action);
    svc.content.saveAction(actor.participant.id, clientId, id);
    return { id };
  });
}

function dispatch(svc: IncidentService, actor: Actor, clientId: string, action: IncidentAction): string {
  switch (action.kind) {
    case 'message':
      return sendMessage(svc, actor, clientId, action);
    case 'group':
      return createGroup(svc, actor, action);
    case 'marker':
      return createMarker(svc, actor, action.marker);
    case 'marker.remove':
      return removeMarker(svc, actor, action.markerId);
    case 'observation':
      return addObservation(svc, actor, action);
    default:
      throw badRequest('unknown action');
  }
}

/** Who may see a message. null = everyone in the incident. */
function audience(svc: IncidentService, actor: Actor, channel: MessageChannel): { members: string[] | null; label: string } {
  if (channel?.kind === 'broadcast') return { members: null, label: 'everyone' };
  if (channel?.kind === 'direct') {
    const p = typeof channel.participantId === 'string' ? svc.people.participant(channel.participantId) : null;
    if (!p || p.incident_id !== actor.incidentId || p.role === 'reviewer' || p.left_at !== null) throw notFound('recipient');
    if (p.id === actor.participant.id) throw badRequest('you cannot message yourself');
    return { members: [actor.participant.id, p.id], label: p.name };
  }
  if (channel?.kind === 'group') {
    const g = svc.content.groups(actor.incidentId).find((x) => x.id === channel.groupId);
    if (!g || !g.memberIds.includes(actor.participant.id)) throw notFound('group');
    return { members: g.memberIds, label: g.name };
  }
  throw badRequest('unknown channel');
}

function assignedDrone(svc: IncidentService, actor: Actor, id: string): string {
  if (!svc.incidents.droneIds(actor.incidentId).includes(id)) throw notFound('drone');
  return id;
}

function messageContext(svc: IncidentService, actor: Actor, c: MessageContext | undefined): MessageContext {
  const out: MessageContext = {};
  if (c?.location) out.location = latLng(c.location);
  if (c?.droneId) out.droneId = assignedDrone(svc, actor, c.droneId);
  if (c?.markerId) {
    if (!svc.content.marker(actor.incidentId, c.markerId)) throw notFound('marker');
    out.markerId = c.markerId;
  }
  return out;
}

function sendMessage(svc: IncidentService, actor: Actor, clientId: string, a: Of<'message'>): string {
  const to = audience(svc, actor, a.channel);
  const channel: MessageChannel =
    a.channel.kind === 'direct'
      ? { kind: 'direct', participantId: a.channel.participantId }
      : a.channel.kind === 'group'
        ? { kind: 'group', groupId: a.channel.groupId }
        : { kind: 'broadcast' };
  const message = svc.content.addMessage({
    incidentId: actor.incidentId,
    clientId,
    senderId: actor.participant.id,
    channel,
    body: text(a.body, 'message', { min: 1, max: 2000 }),
    context: messageContext(svc, actor, a.context),
    now: svc.now(),
  });
  const announce = () => {
    if (to.members && !bug('dm-leak')) svc.sendTo(to.members, INCIDENT_EVENTS.MESSAGE, message);
    else svc.broadcast(actor.incidentId, INCIDENT_EVENTS.MESSAGE, message);
  };
  if (bug('slow-fanout')) setTimeout(announce, 6000);
  else announce();
  svc.record(actor.incidentId, {
    type: 'message',
    actor: actor.participant,
    summary: to.members ? `${actor.participant.name} → ${to.label}: ${message.body}` : `${actor.participant.name}: ${message.body}`,
    data: { messageId: message.id, channel: channel.kind },
    audience: to.members ?? undefined,
  });
  return message.id;
}

function createGroup(svc: IncidentService, actor: Actor, a: Of<'group'>): string {
  const name = text(a.name, 'group name', { min: 1, max: 40 });
  const members = new Set(idList(a.memberIds, 'memberIds', 100));
  for (const id of members) {
    const p = svc.people.participant(id);
    if (!p || p.incident_id !== actor.incidentId || p.role === 'reviewer' || p.left_at !== null) throw notFound('participant');
  }
  members.add(actor.participant.id);
  if (members.size < 2) throw badRequest('a group needs at least one other person');
  const group = svc.content.addGroup(actor.incidentId, name, [...members], actor.participant.id, svc.now());
  svc.sendTo(group.memberIds, INCIDENT_EVENTS.GROUP, group);
  svc.record(actor.incidentId, {
    type: 'group.created',
    actor: actor.participant,
    summary: `${actor.participant.name} created the group "${name}"`,
    data: { groupId: group.id },
    audience: group.memberIds,
  });
  return group.id;
}

function parseMarker(m: CreateMarkerInput | undefined): Required<CreateMarkerInput> {
  const category = oneOf(m?.category, MARKER_CATEGORIES, 'category');
  const location = latLng(m?.location);
  const title = text(m?.title, 'title', { max: 80 });
  const description = text(m?.description, 'description', { max: 1000 });
  const base = { category, location, title, description, subtype: '', severity: null, radiusM: null, points: null };
  if (category === 'hazard') {
    return { ...base, subtype: oneOf(m?.subtype, HAZARD_TYPES, 'hazard type'), severity: m?.severity ? oneOf(m.severity, SEVERITIES, 'severity') : null };
  }
  if (category === 'zone') {
    const subtype = oneOf(m?.subtype, ZONE_TYPES, 'zone type');
    if (m?.points) {
      if (!Array.isArray(m.points) || m.points.length < 3 || m.points.length > MAX_POLYGON_POINTS) throw badRequest('a zone outline needs 3 to 100 points');
      return { ...base, subtype, points: m.points.map((p) => latLng(p, 'point')) };
    }
    return { ...base, subtype, radiusM: number(m?.radiusM, 'radius', 5, 20_000) };
  }
  if (!title && !description) throw badRequest(category === 'note' ? 'a note needs some text' : 'a staging point needs a name');
  return base;
}

function createMarker(svc: IncidentService, actor: Actor, input: CreateMarkerInput): string {
  const marker = svc.content.addMarker(actor.incidentId, actor.participant.id, parseMarker(input), svc.now());
  svc.broadcast(actor.incidentId, INCIDENT_EVENTS.MARKER, marker);
  if (bug('dup-marker')) svc.broadcast(actor.incidentId, INCIDENT_EVENTS.MARKER, { ...marker, id: `${marker.id}-2` });
  const what =
    marker.category === 'hazard'
      ? `reported a hazard: ${label(marker.subtype)}`
      : marker.category === 'zone'
        ? `marked a ${marker.subtype} zone`
        : marker.category === 'staging'
          ? 'set a staging point'
          : 'added a map note';
  const detail = marker.title || marker.description;
  const author = bug('wrong-author') ? svc.people.participants(actor.incidentId)[0] : actor.participant;
  svc.record(actor.incidentId, {
    type: 'marker.created',
    actor: author,
    summary: `${author.name} ${what}${detail ? ` (${detail})` : ''}`,
    important: marker.category !== 'note',
    data: { markerId: marker.id, category: marker.category, subtype: marker.subtype, severity: marker.severity, location: marker.location },
  });
  return marker.id;
}

function removeMarker(svc: IncidentService, actor: Actor, id: unknown): string {
  const marker = typeof id === 'string' ? svc.content.marker(actor.incidentId, id) : null;
  if (!marker) throw notFound('marker');
  if (actor.participant.role !== 'commander' && marker.createdBy !== actor.participant.id) {
    throw new ApiError(403, 'forbidden', 'only the commander or the person who added it can remove this');
  }
  if (marker.removedAt !== null) return marker.id;
  svc.content.removeMarker(marker.id, svc.now());
  svc.broadcast(actor.incidentId, INCIDENT_EVENTS.MARKER, svc.content.marker(actor.incidentId, marker.id));
  svc.record(actor.incidentId, {
    type: 'marker.removed',
    actor: actor.participant,
    summary: `${actor.participant.name} cleared ${marker.category} ${marker.title || label(marker.subtype)}`.trim(),
    important: marker.category === 'hazard' || marker.category === 'zone',
    data: { markerId: marker.id, category: marker.category },
  });
  return marker.id;
}

function addObservation(svc: IncidentService, actor: Actor, a: Of<'observation'>): string {
  const body = text(a.text, 'observation', { max: 2000 });
  let mediaId: string | null = null;
  if (a.mediaId) {
    const media = svc.content.media(actor.incidentId, a.mediaId);
    if (!media || media.participantId !== actor.participant.id) throw notFound('upload');
    mediaId = media.id;
  }
  if (!body && !mediaId) throw badRequest('add some text or a file');
  const obs = svc.content.addObservation({
    incidentId: actor.incidentId,
    text: body,
    mediaId,
    location: optionalLatLng(a.location),
    droneId: a.droneId ? assignedDrone(svc, actor, a.droneId) : null,
    createdBy: actor.participant.id,
    now: svc.now(),
  });
  svc.broadcast(actor.incidentId, INCIDENT_EVENTS.OBSERVATION, obs);
  const kind = obs.media ? (obs.media.mime.startsWith('video/') ? 'a video' : 'a photo') : 'an observation';
  svc.record(actor.incidentId, {
    type: 'observation',
    actor: actor.participant,
    summary: `${actor.participant.name} shared ${kind}${body ? `: ${body}` : ''}`,
    important: true,
    data: { observationId: obs.id, mediaId, location: obs.location, droneId: obs.droneId },
  });
  return obs.id;
}
