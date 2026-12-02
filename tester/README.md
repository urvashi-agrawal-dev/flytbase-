# Incident tester

Tests the running product from its users' point of view and reports whatever is wrong, with evidence.
It is not told what to look for.

```bash
cd tester && npm install        # once; uses your installed Chrome
npm run test:product            # 4 to 6 minutes
```

It prints each check and writes `out/<time>/report.html` with, for every problem: what was expected, what
was observed, how we know, the actions that led up to it, and a picture of every person's screen. When
something is wrong it also saves a screen recording per person (`trace-*.zip`, open at trace.playwright.dev).

Exit code 0 healthy, 1 problems, 2 inconclusive (the stack was not ready, or this machine could not be trusted).

| Option | Meaning |
|---|---|
| `--seed N` | Repeat a run's random exploration exactly |
| `--explore N` | Random steps (default 10) |
| `--soak N` | Keep everyone connected for N minutes and watch for growth |
| `--headed` | Watch it happen |

It opens its own incidents, so use a throwaway stack rather than one with real history:

```bash
ENABLE_BUGS=true docker compose -p flyt-test -f docker-compose.yml up --build -d
docker compose -p flyt-test down -v     # afterwards
```

On Windows PowerShell set the variable first: `$env:ENABLE_BUGS='true'`.

## How it decides what is correct

A screen is compared with something the product does not control:

| Truth | Used for |
|---|---|
| The simulator's own state | Position, altitude, battery, heading, status |
| The tester's ledger of who did what, when | Messages, map items, people, the closed record |
| Other people's screens | Everyone has the same picture |
| Faults the tester caused | What must not look live, and what must recover |
| Thumbnails of each drone's clip | Whose footage is on screen |
| Pixels of the picture itself | Whether it is moving, whatever the label says |
| The position given to a phone | Where a person must be on the map |

**Map.** A canvas has nothing to read. The tester taps points, reads the coordinates the product shows for
them, and fits the projection. Then it taps where the *simulator* says a drone is and looks at what opens.

**Meaning, not markup.** Screens are read by role, label and visible words, then turned into facts
("Drone 1, Stale, 96 %").

**Not crying wolf.** A check re-reads until it passes or its settling time ends, then once more. Things that
must never happen have to persist. Before blaming the product it asks each browser whether it can reach the
server at all. If the stack is not ready the verdict is inconclusive, not failed.

**The unexpected.** A seeded random walk mixes messages, notes, reloads, network blinks and clearing by
several people, then asks whether everyone still has the same picture.

## Coverage

| Level | Category | Checked |
|---|---|---|
| 1 | Visual and responsive UI | Every panel on a 390 px phone; Send visible and tappable. No pixel comparison |
| 1 | Functional UI, end-to-end | Joining by double-click, presence, messages, photo, alerts, late joining, closing |
| 2 | Map and geospatial | Drones, a person, a hazard and a staging point are where they should be |
| 2 | Video and media | Right drone's footage, frozen picture, recovery |
| 2 | Telemetry, API and data | Values against the simulator, outage, recovery, low battery |
| 3 | Real-time and multi-user | Once each, in time, for everyone; presence; exploration |
| 3 | Network, state | Slow network, offline writing, reconnect, refresh |
| 3 | Security | Private messages, assigned drones, closing, dead link |
| 3 | Audit and history | Authors, order, outages, read-only |
| 3 | Accessibility | Names and roles (axe-core, ten rules) |
| 3 | Performance, long-running | Message delay is checked. Join time is only measured. Growth only with `--soak` |

Requirements covered: FR-1.1 to 1.5, 2.1 to 2.3, 3.2, 4.1 to 4.3, 5.1 to 5.3, §8.1 to 8.5.
**Not covered:** FR-3.3 with a new field on the running stack, how the incident's own location changes (FR-2.4),
tablets and real phones, bandwidth priority (§8.3), colour contrast, other incidents' isolation (covered by
`backend/tests`), and usability beyond warnings being visible.

## Proving it: injected bugs

`../bugs` switches realistic bugs on and off. Nothing in `tester/` can see it; a self-test enforces that.

```bash
node bugs/bug.mjs list
node bugs/bug.mjs on dm-leak        # or several
node bugs/bug.mjs off
node bugs/bug.mjs seal              # a random one, not shown to anyone
node bugs/bug.mjs reveal
node bugs/matrix.mjs --clean 5      # every bug and five clean runs, in random order
npm run selftest                    # in tester/
```

Reload open pages after switching. Bugs need `ENABLE_BUGS=true`; otherwise the switch answers 404.

A bug counts as caught only if a finding describes that bug. Results are in [RESULTS.md](RESULTS.md).
