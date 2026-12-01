# Live Incident Response

A shared workspace for running an emergency, built on the Cockpit and its
simulator. A commander opens an incident and shares a link. Responders join in a
browser with only a name and see the same map, drones, video, people and messages.

[Demo](#demo-walkthrough) · [Features](#features) · [Architecture](#architecture) ·
[Freshness](#freshness) · [Settings](#settings) · [Security](#security) ·
[Limitations](#known-limitations) · [Testing](#testing)

## Demo walkthrough

About ten minutes. Start the app as in the [README](../README.md#2-run-it).

| | Commander | Guest |
|---|---|---|
| Address | http://localhost:4010/incidents | the invitation link, on http://localhost:4020 |

The two addresses have separate browser storage, so one browser with two windows
works. For a second guest use a private window.

1. **Sign in.** Enter a name and the operator key `flytbase-operator`.
2. **Create.** New incident, a title, **At Drone 1** for the position, untick Drone 4, **Open incident**.
3. **Invite.** People, **Create link**, **Copy**. It is shown once; only a hash is stored.
4. **Join.** Open the link in the second window, enter a name. Point out: no account, the token
   has left the address bar, and the catch-up panel explains what has happened.
5. **Presence.** The commander's People panel shows the guest as Connected.
6. **Talk.** Guest sends a message; the commander gets an unread badge. Reply with
   **Direct**, then **New group**. A third person sees neither.
7. **Fly.** In the [control panel](http://localhost:4000/dashboard) press **Take off** on Drone 1.
   Both maps move. Open Drone 1 under Drones for live video and every telemetry attribute.
8. **Map.** Add a hazard (critical), a note, a staging point, a zone with one tap (circle) and a
   zone with four taps (outline). They appear for the guest at once; the hazard raises an alert.
9. **Field report.** Guest: Reports, text and a photo, **Share observation**. Also **Share my location** under People.
10. **Change drones.** Commander: Drones, **Assign**, untick Drone 1. It disappears for the guest and
    the guest's video of it is cut.
11. **Break things.** Faults in the control panel, with a drone card open:

    | Fault | What the UI says |
    |---|---|
    | `sim-offline` | Disconnected, a banner, darkened drones, "Last known values, not current" |
    | `socket-drop` 100 % | Delayed, then Stale |
    | `video-freeze` | Delayed, "Picture frozen 4 s ago", Disconnected, then Live |
    | `socket-refuse` | "Connection lost"; a message says "Not delivered yet", later arrives once |

12. **Revoke.** People, **Revoke** on an invitation. Opening it again says why it is refused.
13. **Close.** **Close incident**. The guest is signed out with the reason. The commander lands on
    the read-only history. **Export report** downloads it as Markdown.
14. **Review.** Incidents, History, **Review**: a later, read-only look.

![Catch-up for a late joiner](screenshots/09-catch-up.jpg)

## Features

| Area | What works |
|---|---|
| Lifecycle | Create with type, severity, description, position and drones; close; read-only history |
| Access | Expiring, revocable invitations; guest sessions for one incident; removing people |
| People | Connected, reconnecting, disconnected, left; several tabs count once |
| Location | Opt-in sharing; denied and unavailable shown; last known position with its age |
| Map | The Cockpit's Cesium map with incident, people, drones, hazards, notes, zones, staging points, observations |
| Drones | Assigned drones only; every attribute shown, known or not; change them during the incident |
| Video | Live WHEP per drone, judged by decoded frames |
| Messages | Broadcast, direct, group; attach a position, drone or map item; confirmed delivery |
| Reports | Text, photo (JPEG, PNG, WebP) or video file (MP4, WebM) up to 25 MB |
| Catch-up | Open hazards, counts and recent events from stored data |
| History | Timeline with paging and filters, messages, media, map, Markdown report |
| Weak network | Reconnect, full resync, outbox that survives a refresh, no duplicates |
| Mobile | Map-first layout with panels as sheets |

Out of scope, on purpose: flight control, missions, user accounts, native apps, AI.

## Architecture

```
 Operator (this machine)                  Backend                         Simulator
 :4010 Cockpit, /incidents  ──────────►  :4000  operator port            (flight logic as is)
 :4000 control panel                     │  cockpit socket /socket.io ◄── /sim
                                         │  /api/control, /api/operator
                                         │  incident API + socket /incident-io
 Guests (any network)                    │
 browser  ───────────────────────────►   :4020  guest gateway            MediaMTX
                                            join + incident API            ▲
                                            incident socket /incident-io   │ WHEP handshake,
                                            web app files                  │ checked per person
                                         IncidentService ── SQLite + media ┘
```

| Where | What |
|---|---|
| `protocol/src/incident.ts` | Types, socket events and the freshness rules both sides use |
| `backend/src/gateway.ts` | The guest port |
| `backend/src/incidents/service.ts` | Lifecycle, access, people, snapshot |
| `backend/src/incidents/actions.ts` | Messages, groups, map items, observations |
| `backend/src/incidents/telemetry-bridge.ts` | Receive-stamped telemetry, link tracking |
| `backend/src/incidents/video-access.ts` | Per-person video, ended when access ends |
| `backend/src/incidents/socket.ts` | The incident socket |
| `frontend/src/incident/` | Pages, components, store, map layer |

Stack: the starter's React 18, Vite, Cesium, Zustand, Express, Socket.IO and MediaMTX, plus
`better-sqlite3`. No external services or paid APIs.

### Decisions worth knowing

- **Receive time, not just last value.** The cockpit's retained store replays values with no
  time, so a dead drone looks current to a late joiner. The bridge stamps every attribute and
  drops messages that arrive out of order.
- **Server time everywhere.** Browsers estimate the server clock, so a phone with a wrong clock
  cannot make old data look fresh. The UI recalculates twice a second.
- **Video is judged by decoded frames.** A connected peer can still show one frozen picture.
- **Confirmed sending.** Actions stay in an outbox until acknowledged. A retry reuses its id,
  which the server runs once.
- **SQLite.** History and hashed tokens must outlive a restart. It is one file in a Docker
  volume. `better-sqlite3` is pinned to 12.9.0: the later 12.x releases checked ship no Node 20 binaries.
- **A port, not only a check.** The cockpit needs an open socket and control API, so guests are
  kept off the port that has them.

## Freshness

| State | Meaning |
|---|---|
| Live | Arriving within the expected interval |
| Delayed | Later than expected |
| Stale | No sufficiently recent update |
| Disconnected | The source's link is known to be down |
| Unavailable | Never received, switched off, or removed from the fleet |

| Source | Live up to | Delayed up to | Variable |
|---|---|---|---|
| Position, attitude (2 Hz) | 1.5 s | 5 s | `FRESHNESS_FAST_MS` |
| Heartbeat, battery, flight status, dock (1 Hz) | 2.5 s | 6 s | `FRESHNESS_SLOW_MS` |
| Participant location | 20 s | 60 s | `FRESHNESS_LOCATION_MS` |
| Video frames | 1.5 s | 4 s | `FRESHNESS_VIDEO_MS` |

Format: `live,delayed` in milliseconds. Raise them if you raise `SIM_TICK_MS`. A drone's
overall state is the worse of heartbeat and position.

## Settings

Copy `.env.example` to `.env`. All optional on one machine.

| Variable | Default | Meaning |
|---|---|---|
| `OPERATOR_KEY` | `flytbase-operator` | Needed to create, list and open incidents |
| `GUEST_URL` | `http://localhost:4020` | Start of invitation links |
| `GUEST_BIND` | `0.0.0.0` | Interface of the guest port |
| `OPERATOR_BIND` | `127.0.0.1` | Interface of cockpit, control API, WHEP and RTSP. With npm: the control API only; Vite and the simulator stay on `127.0.0.1` |
| `CORS_ORIGIN` | the cockpit's addresses | Pages allowed to use the operator API and cockpit socket |
| `WEBRTC_HOSTS` | `127.0.0.1` | Addresses offered for video media |
| `PRESENCE_GRACE_MS` | `20000` | Time a dropped participant shows as reconnecting |
| `DATA_DIR` | `/data` in Docker, `backend/data` with npm | Database and shared files |

`docker compose down -v` deletes all incident data.

### Guests on other devices

Not tested on real devices; this is the intended setup. Location needs HTTPS, so:

1. Put an HTTPS proxy or tunnel in front of port 4020 only, with WebSocket support.
2. Set `GUEST_URL` to its public address and `OPERATOR_KEY` to a secret.
3. Set `WEBRTC_HOSTS` to an address of this machine that guests can reach, and allow port 8189 (UDP, TCP).
4. Use the production images: `docker compose -f docker-compose.yml up --build`.

## Security

### What the starter exposes, and what was done

| Surface | In the starter | Now |
|---|---|---|
| `/api/control/*` | Anyone on the network, and any website | This machine only; other websites get 403 |
| Default Socket.IO namespace | Same; subscribe to all drones, send commands | This machine only; other websites refused |
| `/sim` socket | Network, default secret | This machine and the Compose network only |
| WHEP, RTSP | Anyone, guessable names | This machine only; guests use the checked handshake |
| Guest browsers | would need port 4000 and 8889 | need 4020, plus 8189 for video media |

This holds in Docker and with `npm run dev`, where the backend, the simulator's control port (4100)
and Vite (5173) also listen on this machine only. The Cockpit and control panel are unchanged for
someone at the machine. In Docker, `OPERATOR_BIND=0.0.0.0` and `CORS_ORIGIN=*` restore the starter's openness.

### Access control

- Invitation and session tokens are 256 random bits; only SHA-256 hashes are stored.
- Invitations expire and can be revoked, optionally removing everyone who used them.
- Every request and socket event re-checks the session. The incident comes from the session;
  another incident's id gives 403, whether or not it exists.
- Guests see only the assigned drones and their docks, including video. The stream address is
  never sent to them, and playback is ended when access ends.
- Closing revokes invitations and guest sessions, disconnects guests and stops live data and video.
- Direct and group messages reach their members only, also in the timeline, history and report.
- Uploads are identified by content, limited to 25 MB each and 500 MB per incident, stored under
  server-made names, and served only with a session, `nosniff` and a closed content policy.
- Tokens travel in request bodies or headers. The gateway does not pass them to the file server
  and sends only the origin as referrer; nginx does not log `/join/`.
- Wrong operator keys and join attempts are rate limited; socket actions too.

### Remaining risks

- **No login on the operator port.** Anyone with access to this machine, or to a proxy that
  forwards 4000, 4010 or 8889, has full control. Forward 4020 only.
- **Default secrets** `OPERATOR_KEY` and `SIM_SHARED_SECRET` must be changed. The backend warns about the first.
- **One shared operator key**, so actions are attributed to the name an operator typed.
- **A link admits whoever has it** until it expires or is revoked. There is no use limit.
- **Session tokens are in `localStorage`**, so a script injected into the page could read them.
- **Commander and reviewer sessions** last seven days and cannot be listed or ended one by one.
- **Rate limits** are per address in memory. Docker and proxies make users share one, so ten wrong
  operator keys in a minute also delay real operators.
- **Dev images expose the Vite dev server** through the gateway. Use the production images beyond your machine.
- No HTTPS of its own, no encryption at rest, no malware scan of uploads.
- `npm audit --omit=dev` still lists React Router 6 (moderate, server rendering, which this app does not use);
  the fix is a breaking major version. Development-only tools have findings too.

## Known limitations

- Real phones and real GPS were not tested. See *Guests on other devices*.
- Uploaded video is a file. There is no live responder video.
- Zones can be drawn and cleared, not edited. Map taps under an open form are not received.
- The map needs internet. Cesium's bundled terrain token is rejected, so terrain is flat without `CESIUM_ION_TOKEN`.
- The Cockpit's own video label can say "live" for up to 4 s during a freeze. That is starter code and was left alone.
- No read receipts. Location timeline entries need a move of 50 m and 30 s.
- A file uploaded without its observation (connection lost in between) stays on disk unused.
- One backend process: presence and rate limits are in memory. After a backend restart, "reconnected"
  can appear without a matching "lost connection".
- Drone names in a closed incident show as ids if the simulator is off.

## Testing

```bash
npm install
npm test            # unit and integration tests
npm run typecheck
npm run build -w frontend
```

- `backend/tests/incidents.test.ts`: lifecycle, invitations, isolation, sessions, presence, messages,
  locations, map items, uploads, drone changes, video access, the gateway and origin checks, over real HTTP and sockets.
- `backend/tests/telemetry-bridge.test.ts`: freshness, ordering, malformed payloads.
- `frontend/src/incident/*.test.*`: outbox, clock, store, freshness, frame counting, drone cards.

A browser run with separate Chrome contexts (a commander, guests, a reviewer) against a fresh database
was also made in production Docker, dev Docker and npm mode. Location used Chrome's geolocation
emulation. That script is not part of this repository. See [requirements.md](requirements.md) for results.
