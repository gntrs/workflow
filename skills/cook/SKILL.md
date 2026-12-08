---
name: cook
description: The one entry point for any task, sizes it quick, build or deep, picks models and subagents, ends with hand tests and /preship. Invoke on "cook", "/cook <task>", "do it", "build this", "fix this", "push it", "open it locally", "give me the sql".
---

# cook

one door for every task. `~/.claude/RULES.md` wins over anything pstack says. the why and longer forms: [references/lanes.md](references/lanes.md).

## 0. before anything

1. load `playbook`. front end work also loads `design`. anything a person reads loads `write`.
2. `git remote -v` and the repo's gitignored `.claude/CLAUDE.md`. none: `/initiate` step 1 before any note, offer the rest in the recap, never before the work.
3. extra steps in `~/.claude/RULES.local.md` or the repo's `.claude/CLAUDE.md`: run each at its point. a `before /ship:` line counts as `before /preship:`.
4. read the repo tbd (the brain's `~/vault/projects/<repo>/<repo>-tbd.md`, else `.claude/tbd.md`). an open `## cooking` entry is the task.
5. the cap, whenever a subagent or worktree is on the table ([commands](references/lanes.md#the-cap)). it counts every subagent in flight, is 4 at 16 gb ram and up, and only goes down: under 16 gb, 2. 8 gb or less, 1. a local docker vm running, one off. a ram watcher alert or free memory near zero, 0. other sessions already building count against it. under 8 gb free disk: no new worktree, list the stale ones and ask which go.
6. budget, build and deep only, when `~/.claude/usage/limits.json` exists: `node ~/.claude/tools/limits.mjs --floor <n>` at the start, before a fan out, as each lane lands, on each wake. never per agent call. `<n>` comes from `## budget` in `RULES.local.md`; empty, leave `--floor` out. do the move it prints, whole: it carries the ask, its default and when not to ask. the user away: `playbook` `references/briefs.md`.

## 1. size it

default down. escalate only when it fights back.

| lane | looks like | effort | subagents | runs |
|---|---|---|---|---|
| quick | copy, one file, a config flip, a status | low or medium | none | the main thread |
| build | one feature or bug in a known area | high | up to 3 in flight, inside the cap | section 2 |
| deep | brownfield, unfamiliar, "still broken" twice, a failed swarm, the user steps away | xhigh or max | up to 4 in flight, inside the cap | `/deep` |

a hackathon or prototype: `/bbq`. a lane moves up mid run, never down on its own: say `lane: build to deep` and the sign, write what is done to `## cooking`, hand over to `/deep` at the plan.

every seat runs the strong model. this table and the cap are the one source of truth for cook's agents. pstack's `models.md` covers its own roles only.

| role | effort |
|---|---|
| explorer, how, recall | medium |
| feature, bug fix, builder | high, the floor. never downgrade a builder silently |
| architect, interrogate, lane review | xhigh |
| final review, the second family beside it when set | xhigh |
| deep lane planner, the second family beside it when set | max |
| status, sorting | low |

- the names live under `## models` in `RULES.local.md`. empty: the best model the plan has. the second family never runs alone. never a small fast model by default.
- set `model` on every agent call. a call without one is a bug.

say the lane in one line: `lane: build, strong model high, 1 explorer, 1 reviewer`. on build and deep, the next line is a ready `/goal` for the user to paste if the session stops short, never something to wait for ([more](references/lanes.md#the-goal-line)):

```
/goal <repo> <topic>: <the measured finish line>. /preship block printed. stop there.
```

the finish line is numbers the user can check, never "works well", and goes into `## cooking`. it ends at `/preship`, never at a push or merge.

## 2. the build lane, fast

1. **one message, everything independent.** read only explorers, one per unknown, start together.
2. **a plan of ten lines in chat:** what changes, the files each builder owns, the contract between them, the finish line as numbers. its cold read starts with the builders on the pieces it is sure of. an unsure piece waits for the read.
3. **builders split by files.** two or more independent pieces: one builder each, started together, briefed per `playbook` `references/briefs.md`. the main thread owns the shared files and the wiring, not the pieces. one piece: the main thread builds it.
4. **effort where it pays.** xhigh and max only on the plan and final review.
5. **short reports,** under 200 words. longer goes to a file.
6. **lanes ask each other, never the user,** through the coordinator's asks file, by the loop in `playbook` `references/briefs.md`.
7. **review as it lands** (section 3). **verify fast between rounds,** the full tier before `/preship` (section 5).

pstack, when installed, only by name for the one tool a job calls for (`tdd`, `architect`, `interrogate`). its full playbooks stay out of this lane and the deep lane's builders ([why](references/lanes.md#pstack-by-name)). before any pstack playbook that pushes, merges, opens a pr or writes a plan, read the overlay in RULES.md.

## 3. it reviews itself, at three points

on build and deep each point runs unasked and its findings are fixed or argued unasked, under the `reviewed:` line. asking whether to review or apply is a failure. quick lane: only the third, only when it touches money, auth, deleting data or anything that leaves the machine.

every reviewer is a fresh subagent per `/review`, given the user's words verbatim.

1. **the plan,** one cold read. deep lane: before any builder starts.
2. **each lane, the moment it lands:** its diff against its brief, its tests, its slice of the finish line, while the others run. findings go back to that builder.
3. **the whole, before the user looks,** in the background: write the hand tests and notes while it runs, then fix or argue each finding. never apply one blind ([why](references/lanes.md#the-review-points-why)).

## 4. lanes in flight

- **deep:** `/deep`. the main thread coordinates and does not build.
- **a new separate ask mid build** gets its own lane at once: its own branch or worktree, its own builder inside the cap, its own `/preship`.
- **never sit waiting on the user.** a blocking question parks under `## the user, now` with your default, the work moves on, the questions go out together. no wakeup timer on your own subagent. what to decide or leave open: `playbook` `references/briefs.md`.
- **the user owns taste, the agent owns execution.** a taste call with the user there: two or three variations, your pick first.
- **the whiteboard,** when `## how you decide` in `RULES.local.md` says `whiteboard: yes`: what would reach the user anyway (taste, direction, a product choice with options) and every inspiration they name goes on a board per `design` `references/whiteboard.md`. send the link, build everything that does not hang on it. without it: options in chat.
- **one worktree or branch per session,** claimed in `## cooking`. another session holds this tree: start your own worktree, say so.

## 5. verify in two tiers

- **fast, under 5 minutes, before every preview or hand off:** the build, the main flow once for real, 3 sizes for ui.
- **full, before `/preship`:** the whole suite, the full sweep, every browser the project supports. both commands live in `.claude/CLAUDE.md`.

## 6. keep state through a compact

one `## cooking` entry atop the tbd: the task in the user's words, lane, the claim (session, branch, folder), done, next. update it each step, read it first after /compact or /clear.

## 7. the ending, every lane

1. **branch.** `feat/`, `fix/` or `chore/` plus a kebab topic, off main, no ask.
2. **real run, full tier.** seen working in the app. say what was run and what was only read. motion that goes out gets a video ([how](references/lanes.md#the-ending)).
3. **hand test plan.** numbered: what to click or run, what to see, what means broken. check which app owns a localhost port before naming it.
4. **size sweep and brand check** if front end: `probe-test.mjs` at every target size, 1920 and 2560 included, `brand-check.mjs` when there is a `brand.md` ([details](references/lanes.md#the-ending)).
5. **notes.** log entry newest first, tbd updated, `## cooking` closed, traps into `.claude/CLAUDE.md`. the brain if installed, else `.claude/`.
6. **/preship.** first line: `reviewed: yes, cold, fix these, all taken` or `reviewed: no`. every parked question again, then the numbered chain a yes would run. print it and stop.
7. **on the user's yes:** `/preship` runs exactly that chain, once, and stops at the first failure or the first step not in it.

never commit, push, open a pr, merge or deploy without the user's yes that specific time. never arm auto merge, never merge on red checks, never force.

short asks ("push it" is `/preship` then wait, "all done?" is `/status`, the rest): [references/lanes.md](references/lanes.md#short-asks).
