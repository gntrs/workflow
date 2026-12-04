# briefs: how to ask, and how cook hands work out

one shape for both directions: the user asking an agent, and cook briefing a builder. a brief in this shape needs no follow up question, which is most of what makes a run fast.

## the shape

1. **what you want,** one line. the outcome, not the steps.
2. **preferences:** do, and do not. a look you like, a library you trust, a thing you never want.
3. **what you know:** the edge cases and bottlenecks you already see. what you do not know, the agent lists in its plan, with an id each, before it builds.
4. **research only when unsure,** or when the project needs it (a new api, a law, a market). never as a ritual.
5. **variations** when a person can pick: two or three for a taste call (ui, flow, the shape of the backend), the agent's pick named first. no person around: the plain one, behind a seam.
6. **the finish line as numbers:** tests and their count, a size with 0 overflow, a bug reproduced then gone. never "works well".

the user owns taste and direction. the agent owns execution: it decides everything else itself and says what it decided in the recap.

a builder brief adds, per the hard rules in the playbook: the files it owns and the ones it must not touch, the contract it builds against, the user's words verbatim, the report file.

## when the user is away

- a question that blocks one piece parks under `## the user, now` with a default, and the agent moves to the next piece that does not depend on it. it never sits and waits.
- **reversible** (a name, a layout inside a page, a library swap): decide, build, say so in the recap.
- **outward, irreversible or taste** (a push, a delete, a migration on real data, how the product feels): leave it open. build the plain version behind a seam, or skip it and do other work.
- questions batch into one ping, ordered by what each one unblocks. never one ping per question.

## worked examples

abstract on purpose, so they carry to any project. the app: a cat feeder, with a phone screen (next feed, feed now, history), a small api (schedules, a feed log, a device that can be offline) and a database of three tables.

### a bug: "history shows yesterday's feeds as today"

- lane: build. one unknown, so one explorer reads the history query and the date handling. no builder split: one file area, the main thread fixes it.
- first a failing test that reproduces it (a feed at 23:30 in a timezone ahead of the server). then the fix at the root (store utc, convert at the edge), not a patch in the list view.
- finish line: the repro test fails before and passes after, the suite stays green.

### a feature over front and back: "add skip next feed"

- lane: build. two pieces, so a contract first, in the plan: `POST /schedules/:id/skip` returns the next feed time; the screen shows "skipped, next at 18:00".
- two builders start in one message. the api builder owns the routes and the schedule table. the screen builder owns the screen and builds against a fake of the contract. the main thread owns the router, the shared types and the wiring.
- a builder that needs something from the other asks it directly, or through the asks file when agents cannot message each other (cook section 2), never the user. a change to the contract goes through the main thread, which tells both.
- each lane gets its cold read the moment it lands, while the other still runs.
- finish line: 6 tests (skip, skip twice, skip with the device offline, skip the last feed of the day, bad id, no schedule), the screen at 390 and 1440 px with 0 overflow.

### a research ask: "what is the best way to schedule feeds when the device sleeps"

- lane: build, no code. two explorers in one message: one reads how the device wakes and what the api already stores, one reads how other scheduled devices handle a missed window.
- the answer: two or three options with what each costs, the pick named first, and the edge cases each one leaves open. no build until the user picks, unless the pick is reversible and the user is away.

### the same app, built from a one page brief

- lane: deep. a plan with an edge case register and a checkable finish line, a cold read of the plan before any builder starts.
- a contract for the whole app first: the three tables, the routes, the screen's data. then builders by surface (api, screen, device fake), started together, each on its own files.
- the main thread never builds a piece. it holds the plan, answers the lanes, wires and reviews.

## one coordinator, two models

whether a stronger coordinator needs less spelled out than a lighter one is a guess until it is measured. until then, every coordinator writes the full shape above, whichever model it runs on.
