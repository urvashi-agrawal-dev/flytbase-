# Live Incident Response

A shared workspace for running an emergency, built on the Cockpit and its
simulator. A commander opens an incident and shares a link. Responders join in a
browser with only a name and see the same map, drones, video, people and messages.

## Try it in five minutes

1. `docker compose watch`, then open http://localhost:4010/incidents.
2. Enter your name and the operator key (`flytbase-operator` unless you set `OPERATOR_KEY`).
3. **New incident**: give it a title, press **At Drone 1** for a position, then **Open incident**.
4. **People → Create link**, and copy the link.
5. Open it as a second person. Two tabs of one browser share a session, so use a
   private window, another browser, or replace `localhost` with `127.0.0.1` in the link.
6. Enter a name and join. Presence, messages, hazards and locations now sync both ways.
7. Press **Take off** on Drone 1 in the control panel (http://localhost:4000/dashboard).
8. **Close incident** as the commander. The guest is signed out and the commander lands on the read-only history.

### See the failure handling

Use **Faults** in the control panel while a drone card is open.

| Fault | What you should see |
|---|---|
| `sim-offline` | Drones become Disconnected, a banner appears, map models turn grey |
| `socket-delay` 2500 ms | Delayed |
| `socket-drop` 100 % | Delayed, then Stale |
| `video-freeze` | Delayed, then "Picture frozen", then Disconnected, then Live again |
| `socket-refuse` | Banner; a message you send says "Not delivered yet", then is sent once |
| `docker compose restart backend` | Everyone reconnects; nothing is lost |

## Architecture

```
 Guest / commander browser                 Backend                              Simulator
┌──────────────────────────┐  REST + bearer ┌──────────────────────────────┐ /sim ┌─────────┐
│ /join, /incidents pages  │───────────────►│ incidents/ (routes, service) │◄─────│ as is   │
│ IncidentClient + Outbox  │◄── /incident ─►│ TelemetryBridge, Presence    │      └─────────┘
│ CesiumMap + extension    │   socket.io    │ SQLite + media folder        │
└──────────────────────────┘                └──────────────────────────────┘
```

| Where | What |
|---|---|
| `protocol/src/incident.ts` | Types, socket events and the freshness rules both sides use |
| `backend/src/incidents/service.ts` | Lifecycle, access, people, snapshot |
| `backend/src/incidents/actions.ts` | Messages, groups, map items, observations |
| `backend/src/incidents/telemetry-bridge.ts` | Receive-stamped telemetry, link tracking |
| `backend/src/incidents/socket.ts` | The `/incident` namespace |
| `frontend/src/incident/` | Pages, components, store, map layer |

The simulator and the cockpit socket protocol are unchanged. The Cockpit gains one link.

### Decisions worth knowing

- **Own namespace.** The default namespace lets any client subscribe to any topic and
  send flight commands. Guests use `/incident`, where rooms come from the session token
  and no event accepts an incident id or a topic.
- **Receive time, not just last value.** The retained store replays values with no time,
  so a dead drone looks current to a late joiner. The bridge stamps every attribute.
- **Server time everywhere.** Browsers estimate the server clock, so a phone with a wrong
  clock cannot make old data look fresh. The UI recalculates twice a second.
- **Video is judged by decoded frames.** A connected peer can still show one frozen picture.
- **Confirmed sending.** Actions stay in an outbox until acknowledged and survive a refresh.
  A retry reuses its id, which the server runs once.
- **SQLite.** History and hashed tokens must outlive a restart. It is one file in a Docker
  volume. `better-sqlite3` is pinned to 12.9.0: later 12.x releases ship no Node 20 binaries.

## Freshness

| State | Meaning |
|---|---|
| Live | Arriving within the expected interval |
| Delayed | Later than expected |
| Stale | No sufficiently recent update |
| Disconnected | The source's link is known to be down |
| Unavailable | Never received, or removed from the fleet |

| Source | Live up to | Delayed up to | Variable |
|---|---|---|---|
| Position, attitude (2 Hz) | 1.5 s | 5 s | `FRESHNESS_FAST_MS` |
| Heartbeat, battery, flight status, dock (1 Hz) | 2.5 s | 6 s | `FRESHNESS_SLOW_MS` |
| Participant location | 20 s | 60 s | `FRESHNESS_LOCATION_MS` |
| Video frames | 1.5 s | 4 s | `FRESHNESS_VIDEO_MS` |

Format: `live,delayed` in milliseconds. Raise them if you raise `SIM_TICK_MS`. A drone's
overall state is the worse of heartbeat and position.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `OPERATOR_KEY` | `flytbase-operator` | Needed to create, list and open incidents |
| `PRESENCE_GRACE_MS` | `20000` | Time a dropped participant shows as reconnecting |
| `DATA_DIR` | `/data` in Docker, `backend/data` with npm | Database and shared files |

`docker compose down -v` deletes all incident data.

## Security

- Invitation and session tokens are 256 random bits; only SHA-256 hashes are stored.
- Invitations expire and can be revoked, optionally removing everyone who used them.
- Every request and socket event re-checks the session. Closing an incident revokes
  invitations and guest sessions and disconnects guests.
- The incident comes from the session; another incident's id gives 403.
- Guests see only the assigned drones and their docks.
- Direct and group messages are visible only to their members, including in the timeline,
  history and report. Reviewers of a closed incident do not see them.
- Uploads are checked by content (JPEG, PNG, WebP, MP4, WebM), limited to 25 MB each and
  500 MB per incident, and served only with a session.
- Tokens travel in request bodies, and nginx does not log `/join/`.

**Before exposing this to the internet**

- Set `OPERATOR_KEY` and `SIM_SHARED_SECRET`, restrict `CORS_ORIGIN`, and use HTTPS.
- The starter's `/api/control/*`, default socket namespace and WHEP streams have **no
  authentication**, and this project leaves them so because the Cockpit depends on it.
  Anyone who can reach ports 4000 or 8889 can command drones or watch any stream. Incident
  isolation covers the incident API and socket only. Block those paths at a proxy.
- Session tokens are kept in `localStorage`, so treat a shared device accordingly.
- Rate limits are per address, in memory. Behind a NAT or proxy, users share a limit.

## Known limitations

- **Phones:** location needs HTTPS or `localhost`, and MediaMTX advertises `127.0.0.1`. For a
  real phone, serve over HTTPS and set `API_URL`, `WHEP_URL` and `webrtcAdditionalHosts`.
- Uploaded video is stored and played back as a file. There is no live responder video.
- Zones are circles or tapped outlines and cannot be edited, only cleared and redrawn.
- The map sets one start position; it needs internet for tiles.
- Opening a message or map item does not track who has read it.
- Location timeline entries are limited to moves of 50 m, at most every 30 s.
- A file uploaded without its observation (connection lost in between) stays on disk unused.
- One backend process only: presence and rate limits are in memory.
- `Reconnected` can appear without a matching `lost connection` after a backend restart.

## Tests

```bash
npm install
npm test
npm run typecheck
```

`backend/tests/incidents.test.ts` covers lifecycle, invitations, isolation, presence, messages,
locations, map items and media over real HTTP and sockets. `telemetry-bridge.test.ts` covers
freshness. `frontend/src/incident/` tests cover the outbox, clock, store, freshness, frame
counting and drone cards with missing or malformed telemetry.
