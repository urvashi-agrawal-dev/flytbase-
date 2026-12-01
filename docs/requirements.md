# Requirement review

Each requirement against what was built and how it was checked.

**A** automated test in this repository · **B** scripted run in real Chrome against a fresh database ·
**M** looked at by hand

| # | Requirement | State | Checked |
|---|---|---|---|
| 3 | Create an incident with all fields; validation | Done | A B |
| 3 | Dashboard: duration, people, drones, alerts, last activity | Done | B M |
| 3 | Close: read-only, history kept, guests out | Done | A B |
| 4 | Secure link, join with a name only | Done | A B |
| 4 | Invalid and revoked links refused | Done | A B |
| 4 | Expired links and sessions refused | Done | A |
| 4 | No access to other incidents, rooms, drones, files, video | Done | A B (own incident's video and drones) |
| 5 | Presence states, several tabs, refresh, reconnect | Done | A B (tabs: A only) |
| 6 | Location granted, denied, unavailable, delayed, stale | Done | A B (emulated GPS; stale with shortened limits) |
| 7 | Shared map with all categories; tap for details | Done | B M |
| 8 | Simulator telemetry, unknown and missing attributes | Done | A B (unknown and missing: A only) |
| 8 | Live video, honest unavailable and frozen states | Done | A B |
| 9 | Five freshness states, configurable, time-driven | Done | A B |
| 10 | Broadcast, direct, group; history; unread | Done | A B |
| 10 | Message context: position, drone, map item | Done | A |
| 11 | Text, photo and video-file observations; validation | Done | A B |
| 12 | Hazards, notes, circles, outlines, staging; sync and clear | Done | A B |
| 12 | Editing a zone | Not done: clear and redraw | |
| 13 | Late-joiner catch-up from stored events | Done | A B |
| 14 | Timeline of all listed events, paging | Done | A B (paging to older events: A for the API) |
| 14 | History page, read-only, report export | Done | A B |
| 15 | Command-center layout, desktop and mobile | Done | B M (375 and 390 px emulation) |
| 16 | Reconnect, resync, nothing lost or sent twice | Done | A B |
| 16 | Backend restart keeps incidents | Done | M |
| 17 | Scope limits | Kept | |
| 18 P2 | Groups, zones, staging, media, report | Done except zone editing | A B |
| 19 | Tests, type check | Done; the repository has no lint command | |
| 20 | README, setup, security, limits, screenshots | Done | |
| | Use on a real phone or another computer | **Not tested** | |
| | Cockpit and control panel still work | Done | A B |

## Found and fixed while preparing the submission

- Guests could request video of any drone by changing the name in its address.
- Flight control, the cockpit socket and video were open to the network and to other websites.
- A busy drone link could push open hazards out of the catch-up panel.
- Guest map tiles were refused by OpenStreetMap because no referrer was sent.
- The guest page loaded the wrong settings in dev mode.
- People on a closed incident's map were labelled stale instead of last known.
- With `npm run dev`, the control API, the simulator's control port and Vite listened on every network interface.
- Drone models could block the page for about three seconds (environment lighting readback), and the
  stale look rebuilt their shaders at the moment a link dropped.

## Last results

| Check | Result |
|---|---|
| Unit and integration tests | 102 passed: backend 56, simulator 13, frontend 31, protocol 2 |
| Type check, frontend build, production images | passed |
| Browser run, production images, fresh database | 92 of 92 |
| Browser run, development images, fresh database | 92 of 92, then 91 of 92 (see below) |
| Browser run, npm mode, fresh database | 92 of 92 |
| Reachable from the LAN address | Docker and npm: guest port 4020 only, of the web, control, RTSP and WHEP ports tested |

In the 91 run the machine was slow (first map tile after 36 s). After a video freeze the feed recovered to Live
and then read Delayed once, where the check expected Live. The feed was never Live during the freeze.

In earlier runs one check ("lost guest becomes disconnected") failed twice. The commander's page was
waiting up to 16 s for the network while server, page and CPU were idle. It did not recur once the guest forced
offline ran in its own Chrome process, so it is attributed to Chrome's offline emulation, not proven.
