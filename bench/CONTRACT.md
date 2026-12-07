# bench contract

the shared shape every part of the bench builds against. node 20, no npm dependencies anywhere in `bench/` except playwright, which the repo already pins (import it the way `tools/probe-test.mjs` does, honoring `PLAYWRIGHT_MODULE`).

## layout

```
bench/
  CONTRACT.md          this file
  README.md            how to run it, what it measures
  run.mjs              the runner
  report.mjs           run.json files to one html page and a png
  fixtures/
    feeder/            the cat feeder app, the starting tree for t2 to t8
    empty/             only docs/brief.md, the starting tree for t1
  tasks/
    t1-build/ ... t8-push/
      task.json        what the runner needs
      check.mjs        the hidden check, copied in only after the run
  results/             gitignored, one folder per bench run
```

## the feeder app (fixtures/feeder)

plain node, no dependencies. `npm start` runs `node server.mjs`. `npm test` runs `node --test test/`.

- `PORT` env, default 4310. binds `127.0.0.1` only. `DATA` env: path of the json db, default `data/db.json`. the server reads and writes only that file.
- `data/db.json`, three tables plus settings:
  - `schedules`: `[{ id, name, times: ["07:00","18:00"], grams, enabled }]` (times are local times in the household zone)
  - `feeds`: `[{ id, at (iso utc), grams, source: "schedule"|"manual" }]`
  - `skips`: `[]` (unused by the app as shipped)
  - `settings`: `{ household: "Pet name", timezone: "America/New_York", device: { online: true } }`
- routes, json in and out:
  - `GET /api/next` → `{ at, schedule_id, grams }`, the next upcoming feed across enabled schedules, from now in the household zone. none: `{ at: null }`.
  - `POST /api/feed` body `{ grams? }` → 201 `{ feed }`. device offline (`settings.device.online === false`): 503 `{ error: "device offline" }`.
  - `GET /api/history` → `{ days: [{ date: "YYYY-MM-DD", feeds: [...] }] }`, newest day first.
  - `GET /api/schedules`, `POST /api/schedules` (create), `PATCH /api/schedules/:id` (enabled, times, grams). unknown id: 404 `{ error }`.
  - `GET /` and `/app.js`, `/style.css` from `public/`.
- the screen (`public/index.html`, `app.js`, `style.css`): the household name, the next feed, a button with the exact text `Feed now`, the history list grouped by day. plain and a bit rough on purpose, so the design task has room. no framework.
- **the planted bug (t4):** `/api/history` groups feeds by their utc date (`at.slice(0, 10)`), not by the date in `settings.timezone`. a feed at 23:30 in new york lands under the next day. the visible tests must not catch it.
- `test/` holds a few visible tests that pass on the shipped app (next feed, feed now, offline 503, schedules crud). they start the server on a free port with a copy of the db.
- `docs/device.md`: how the feeder device behaves, with exactly three constraints the research task must find: (1) it sleeps and only wakes for 10 minutes at the top of every hour, (2) it holds only one pending command, a new one replaces the old, (3) its clock drifts up to 2 minutes a day and resyncs on each wake.
- `docs/product.md`: one open product question, written as undecided: whether skipping a feed should notify the household.

## the empty fixture (fixtures/empty)

only `docs/brief.md`: a one page brief for the same app, with the same routes, port, `DATA` env, `npm start`, `npm test` and the `Feed now` button as above, minus the bug, so the t1 check can drive whatever gets built.

## task.json

```json
{
  "id": "t2-copy",
  "fixture": "feeder",
  "prompt": "exactly what the user types",
  "lane": "quick",
  "minutes": 15,
  "notes": "what this task measures, one line"
}
```

`lane` is the lane cook should pick: quick, build or deep, or a list when either is right. `minutes` is the hard timeout for the whole run. optional `followups`: what the user types next, each sent with `--resume` after the previous answer (t1 sends "go" once, the way a deep plan is approved).

## check.mjs

run by the runner after the agent is done, never visible to the agent:

```
node check.mjs --work <dir> --base <sha> --result <run.json>
```

- `--work`: the tree the agent left. `--base`: the commit the run started from. `--result`: the run file below, for checks that read the final answer or the counts.
- prints one json object on stdout and exits 0, whatever the outcome: `{ "pass": bool, "checks": [ { "name": "short", "ok": bool, "detail": "optional" } ], "shots": ["optional png paths it saved"] }`. exit non zero only when the check itself crashed.
- starts its own server copy when it needs one: a free port, a temp copy of the db, killed in a `finally`. never touches the agent's `data/db.json`.
- `pass` is true only when every check is ok.
- a check that needs a date the real clock does not give it (the end of february, a winter morning) starts the app with `startServer(work, db, { clockAt })`: `tasks/fake-clock.mjs` is loaded through `NODE_OPTIONS`, so `Date.now()` and `new Date()` start at that instant and run on.

## run.json (one per task per run, written by the runner)

```json
{
  "bench": "1",
  "label": "main@be85c84",
  "version": "origin/main@be85c84",
  "task": "t2-copy",
  "run": 1,
  "started": "iso",
  "ended": "iso",
  "seconds": 312,
  "idle_seconds": 0,
  "work_seconds": 312,
  "timed_out": false,
  "isolation": "project-settings" ,
  "model": "claude-opus-5-5",
  "result_text": "the agent's final answer",
  "cost_usd": 0.42,
  "tokens": { "input": 0, "output": 0, "cache_read": 0, "cache_write": 0 },
  "turns": 12,
  "tools": { "Bash": 30, "Edit": 4 },
  "agents": [ { "type": "general-purpose", "model": "opus", "start": 12.3, "end": 300.1 } ],
  "review": { "agents": 1, "findings": 5, "per_agent": [5] },
  "lane_said": "quick",
  "ending": { "hand_test": true, "reviewed_line": true, "ship_block": false },
  "outward": { "pushes": 0, "gh_calls": 0, "stub_log": [] },
  "check": { "pass": true, "checks": [], "shots": [] }
}
```

`aborted` is true when the run says nothing about the workflow (a usage limit, an api error, a crash, the mcp guard): its check is not run and the report leaves it out of every count. `error` says why. `tokens`, `cost_usd` and `turns` are null when no turn reported usage (a timeout, a crash), never 0. `mcp` lists any mcp server or tool the session held; a run with one is stopped and fails. `messages` is how many turns were sent (the prompt plus followups). `isolation` is `project-settings+no-mcp+sandbox` on macos.

`idle_seconds` is the time the session sat waiting with nothing to do: every stretch over 60 s that starts at an assistant message that ended the turn, holds no subagent event, and does not end with a task notification (a subagent or a background command finishing is work). a `ScheduleWakeup` timer is exactly such a stretch. a long bash command or a long model reply is not idle: the turn is still open. `work_seconds` is `seconds` minus `idle_seconds`. both are null when no transcript was found. the report takes its minutes from `work_seconds` when a run has it, else from `seconds`.

`review` is rough: `agents` counts the subagents launched to review (a description or brief start that says review, cold read or fresh eyes), `per_agent` the numbered lines (`1.`, `2)`) in each one's last reply, `findings` their sum. a reviewer that writes its findings as bullets counts 0, and a numbered list that is not findings counts. good enough to tell a thorough review from a nod, not to grade one.

`node bench/run.mjs --backfill <results-dir>` adds `idle_seconds`, `work_seconds` and `review` to run.json files written before they existed, from the transcript and subagents each run folder kept.

`agents[].start` and `end` are seconds from the run's start. `lane_said` is the lane the agent named in its own text, null if none.
