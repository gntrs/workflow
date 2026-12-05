# briefs: how to ask, and how cook hands work out

one shape for both directions: the user asking an agent, and cook briefing a builder. a brief in this shape needs no follow up question.

## the shape

1. **what you want,** one line. the outcome, not the steps.
2. **preferences:** do, and do not. a look you like, a library you trust, a thing you never want.
3. **what you know:** the edge cases and bottlenecks you already see. what you do not know, the agent lists in its plan, with an id each, before it builds.
4. **research only when unsure,** or when the project needs it (a new api, a law, a market). never as a ritual.
5. **variations** when a person can pick: two or three for a taste call (ui, flow, the shape of the backend), the agent's pick named first. no person around: the plain one, behind a seam.
6. **the finish line as numbers:** tests and their count, a size with 0 overflow, a bug reproduced then gone. never "works well".

the user owns taste and direction. the agent owns execution: it decides everything else itself and says what it decided in the recap.

## decide or wait

the one rule. playbook, cook and the mistake ledger point here.

- **reversible work on the task** (a name, a layout inside a page, a library swap): decide, build, say so in the recap.
- **undoing or deleting something the user made or is asking about** waits, even when it could be put back: say what you would do and wait. reversible is not free there.
- **outward, irreversible or taste** (a push, a delete, a migration on real data, how the product feels): leave it open. build the plain version behind a seam, or skip it and do other work.

a builder brief adds, per the hard rules in the playbook: the files it owns and the ones it must not touch, the contract it builds against, its slice of the finish line, the user's words verbatim, the report file, and the absolute path of the run's asks file (below).

## when a lane needs another

builders are subagents. they cannot message each other, and each may sit in its own worktree, so a relative path would be a different file per builder. the loop:

1. the coordinator makes one asks file in its own tree, `<repo>/.claude/run/asks.md`, and puts its absolute path in every brief.
2. a builder that needs something from another lane (a field, a route, a shape) appends one line there: from, to, the ask. it keeps building what does not depend on the answer. never the user.
3. before it reports, the builder re-reads the file. an answer there: use it. no answer: the ask goes in its report as open.
4. the coordinator reads the file each time a builder reports or lands, answers in the file, and continues the builder that asked (SendMessage to that same agent, or your harness's way to resume one) with the answer, rather than starting a new one.
5. a change to the contract is the coordinator's alone. it tells every lane the change touches the same way.

## when the user is away

the user is away when they said so or a `/deep` run grant is in force. silence alone does not count: nothing wakes the agent to notice it. this is the one definition. cook and the budget check point here.

- a question that blocks one piece parks under `## the user, now` with a default, and the agent moves to the next piece that does not depend on it. it never sits and waits.
- what to decide and what to leave open: [decide or wait](#decide-or-wait). being away changes neither list.
- questions batch into one ping, ordered by what each one unblocks. never one ping per question.

## worked examples

abstract on purpose, so they carry to any project. the app: a cat feeder, with a phone screen (next feed, feed now, history), a small api (schedules, a feed log, a device that can be offline) and a database of three tables.

### a bug: "history shows yesterday's feeds as today"

- lane: build. one unknown, so one explorer reads the history query and the date handling. no builder split: one file area, the main thread fixes it.
- first a failing test that reproduces it (a feed at 23:30 in a timezone ahead of the server). then the fix at the root (store utc, convert at the edge), not a patch in the list view.
- finish line: the repro test fails before and passes after, the suite stays green.

### a feature over front and back: "add skip next feed"

the ask, in the six steps:

1. **what I want:** a "skip next feed" button on the phone screen. one tap skips the next scheduled feed, the ones after it stay.
2. **preferences:** do reuse the schedule table and the screen's button style. do not add a confirm dialog or a new library.
3. **what I know:** the device can be offline when I tap. skipping the last feed of the day moves to tomorrow's first. a double tap must not skip two.
4. **research:** none. the api and the screen are known.
5. **variations:** what the screen says after the tap is taste, so two: a line under the button ("skipped, next at 18:00") or the skipped time struck through in the list. your pick first.
6. **finish line:** the 6 tests below green, the screen at 390 and 1440 px with 0 overflow.

- lane: build. two pieces, so a contract first, in the plan: `POST /schedules/:id/skip` returns the next feed time; the screen shows "skipped, next at 18:00".
- two builders start in one message. the api builder owns the routes and the schedule table. the screen builder owns the screen and builds against a fake of the contract. the main thread owns the router, the shared types and the wiring.
- a builder that needs something from the other writes it to the asks file at the path in its brief, re-reads it before it reports, and names any unanswered ask as open ([the loop](#when-a-lane-needs-another)). the main thread answers and continues that builder. a change to the contract goes through the main thread, which tells both.
- each lane gets its cold read the moment it lands, while the other still runs.
- finish line: 6 tests (skip, skip twice, skip with the device offline, skip the last feed of the day, bad id, no schedule), the screen at 390 and 1440 px with 0 overflow.

### a research ask: "what is the best way to schedule feeds when the device sleeps"

- lane: build, no code. two explorers in one message: one reads how the device wakes and what the api already stores, one reads how other scheduled devices handle a missed window.
- the answer: two or three options with what each costs, the pick named first, and the edge cases each one leaves open. the ask ends at the answer.

### the same app, built from a one page brief

- lane: deep. a plan with an edge case register and a checkable finish line, a cold read of the plan before any builder starts.
- a contract for the whole app first: the three tables, the routes, the screen's data. then builders by surface (api, screen, device fake), started together, each on its own files.
- the main thread never builds a piece. it holds the plan, answers the lanes, wires and reviews.

## one coordinator, two models

whether a stronger coordinator needs less spelled out than a lighter one is a guess until it is measured. until then, every coordinator writes the full shape above, whichever model it runs on.
